import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { setup, postgresAvailable } from '../testing/harness';
import { addReadyUser, siteFetcher, type Site } from '../testing/ready';
import { orderIdFromAddress, replySig, unsubscribeSig } from '../orders/outreach';
import { signInbound } from './outreach';
import { signWebhook } from './sending';

describe.skipIf(!postgresAvailable())('outreach + replies (Postgres)', () => {
  async function world(config: Record<string, string> = {}) {
    const site: Site = { tokens: {} };
    const h = await setup('postgres', { fetcher: siteFetcher(site), config: { OPERATOR_EMAILS: 'ops@example.com', SENDING_ENABLED: 'true', ...config } });
    const r = await addReadyUser(h, site, `cust-${randomUUID().slice(0, 6)}@example.com`);
    const ops = await h.signup('ops@example.com').catch(() => null);
    return { h, r, ops };
  }
  const place = async (w: Awaited<ReturnType<typeof world>>, idx = 0) => {
    const res = await w.r.user.post('/api/orders', { analysisId: w.r.analysisId, targetIds: [w.r.contactIds[idx]], kind: 'paid', targetUrl: 'https://mysite.com/landing' });
    expect(res.statusCode).toBe(201);
    return (res.json() as { orders: { id: string }[] }).orders[0]!.id;
  };
  const sentMail = (w: Awaited<ReturnType<typeof world>>) => w.h.mail.sent;

  it('placing an order sends lightweight Email #1 with real senderName, reply-to, opt-out, and no portal link', async () => {
    const w = await world();
    const before = sentMail(w).length;
    const id = await place(w);
    await w.h.sendIdle();
    const mails = sentMail(w).slice(before);
    expect(mails).toHaveLength(1);
    const m = mails[0]!;
    expect(m.replyTo).toBe(`order+${id}@${w.h.config.SENDING_DOMAIN}`);
    expect(m.subject).toMatch(/^Quick question about contributing to /);
    expect(m.text).toContain('mysite.com');
    expect(m.text).toContain('https://mysite.com/landing');
    expect(m.text).toContain('Asha Rao');
    expect(m.text).toMatch(/opt out/i);
    expect(m.text).not.toContain(`/p/${id}/`);
    expect(m.html).toContain('Asha Rao');
    expect(m.html).not.toContain('<table');
    expect(m.html).not.toContain(`/p/${id}/`);
    expect(m.headers['List-Unsubscribe']).toContain(`/api/outreach/unsubscribe/${id}/`);
    expect(m.headers['List-Unsubscribe-Post']).toBeUndefined();
    expect((await w.r.user.get(`/api/orders/${id}`)).json()).toMatchObject({ order: { status: 'contacted' } });
  });

  it('kill switch: nothing is sent, the order waits as matched', async () => {
    const w = await world({ SENDING_ENABLED: 'false' });
    const before = sentMail(w).length;
    const id = await place(w);
    expect(sentMail(w).length).toBe(before);
    expect((await w.r.user.get(`/api/orders/${id}`)).json()).toMatchObject({ order: { status: 'matched' } });
  });

  it('the same publisher is not emailed twice inside the cooldown', async () => {
    const w = await world();
    await place(w);
    const first = sentMail(w).length;
    const id2 = await place(w); // same site, same contact address
    expect(sentMail(w).length).toBe(first);
    expect((await w.r.user.get(`/api/orders/${id2}`)).json()).toMatchObject({ order: { status: 'matched' } });
  });

  it('a hard bounce or complaint on an order email suppresses the publisher and is noted on the order', async () => {
    const w = await world();
    const id = await place(w);
    const pool = w.h.db!.pool;
    const msgId = ((await pool.query('select provider_message_id as m from order_messages where order_id = $1', [id])).rows[0] as { m: string }).m;
    expect(msgId).toBeTruthy();
    const hook = (events: unknown[]) => {
      const raw = JSON.stringify({ events });
      const ts = Math.floor(Date.now() / 1000);
      return w.h.app.inject({ method: 'POST', url: '/api/webhooks/email', headers: { 'content-type': 'application/json', 'x-linktuno-signature': `t=${ts},v1=${signWebhook(w.h.config.WEBHOOK_SECRET, ts, raw)}` }, payload: raw });
    };
    expect((await hook([{ id: 'ev-1', type: 'delivered', messageId: msgId }])).statusCode).toBe(200);
    expect((await hook([{ id: 'ev-2', type: 'bounce_hard', messageId: msgId }])).statusCode).toBe(200);
    const detail = (await w.r.user.get(`/api/orders/${id}`)).json() as { events: { note: string | null }[] };
    expect(detail.events.some((e) => /bounced/.test(e.note ?? ''))).toBe(true);
    const before = sentMail(w).length;
    await place(w); // same publisher again: suppressed, nothing sent
    expect(sentMail(w).length).toBe(before);
  });

  it('publisher opt-out suppresses the address and closes the order; bad signatures are refused', async () => {
    const w = await world();
    const id = await place(w);
    const sig = unsubscribeSig(w.h.config.HASH_SECRET, id);
    expect((await w.h.newClient().get(`/api/outreach/unsubscribe/${id}/${'0'.repeat(32)}`)).statusCode).toBe(404);
    expect((await w.h.newClient().post(`/api/outreach/unsubscribe/${id}/${sig}`, {})).statusCode).toBe(200);
    expect((await w.r.user.get(`/api/orders/${id}`)).json()).toMatchObject({ order: { status: 'declined' } });
    // a new order to the same site is no longer emailed
    const before = sentMail(w).length;
    await place(w);
    expect(sentMail(w).length).toBe(before);
  });

  it('inbound replies: signed, stored against the order, idempotent, visible to the operator only', async () => {
    const w = await world();
    const id = await place(w);
    const body = JSON.stringify({ id: 'm-1', to: `order+${id}@${w.h.config.SENDING_DOMAIN}`, from: 'Editor <ed@pub.example>', subject: 'Re: enquiry', text: 'Our rate is 5000 INR.' });
    const t = Math.floor(Date.now() / 1000);
    const headers = { 'content-type': 'application/json', 'x-linktuno-signature': `t=${t},v1=${signInbound(w.h.config.WEBHOOK_SECRET, t, body)}` };
    const post = (b: string, hd: Record<string, string>) => w.h.app.inject({ method: 'POST', url: '/api/webhooks/inbound-email', headers: hd, payload: b });
    expect((await post(body, headers)).statusCode).toBe(200);
    expect((await post(body, headers)).statusCode).toBe(200); // replay
    expect((await post(body, { ...headers, 'x-linktuno-signature': `t=${t},v1=${'0'.repeat(64)}` })).statusCode).toBe(401);
    const { rows } = await (w.h.db as NonNullable<typeof w.h.db>).pool.query("select count(*)::int as n from order_messages where order_id = $1 and direction = 'in'", [id]);
    expect(rows[0].n).toBe(1);
    expect((await w.r.user.get(`/api/operator/orders/${id}/messages`)).statusCode).toBe(403);
  });

  it('1-click publisher reply card respects explicit catalogOptIn and gates payoutOnFile until escrow is funded', async () => {
    const w = await world();
    const idNoOptIn = await place(w, 0);
    const sigNoOptIn = replySig(w.h.config.HASH_SECRET, idNoOptIn);
    const pub = w.h.newClient();

    expect((await pub.get(`/api/outreach/reply/${idNoOptIn}/${'0'.repeat(32)}`)).statusCode).toBe(404);
    const cardBefore = await pub.get(`/api/outreach/reply/${idNoOptIn}/${sigNoOptIn}`);
    expect(cardBefore.statusCode).toBe(200);
    expect(cardBefore.json()).toMatchObject({ orderId: idNoOptIn, kind: 'paid', customerDomain: 'mysite.com', payoutOnFile: null });

    // Default (catalogOptIn omitted / false): quotes the order but does NOT silently enroll into publisher_catalog
    const submitNoOptIn = await pub.post(`/api/outreach/reply/${idNoOptIn}/${sigNoOptIn}`, {
      action: 'quote',
      priceMinor: 250_000,
      turnaroundDays: 3,
      catalogOptIn: false,
      notes: 'One-off quote only',
    });
    expect(submitNoOptIn.statusCode).toBe(200);
    expect(submitNoOptIn.json().order).toMatchObject({ status: 'quoted', publisherPrice: 250_000 });
    expect(((await pub.get(`/api/outreach/reply/${idNoOptIn}/${sigNoOptIn}`)).json() as { payoutOnFile: unknown }).payoutOnFile).toBeNull();

    const targetsAfterNoOptIn = await w.r.user.get(`/api/analyses/${w.r.analysisId}/targets?page=1`);
    expect((targetsAfterNoOptIn.json().items as Array<{ catalog?: unknown }>).some((t) => Boolean(t.catalog))).toBe(false);

    // Explicit catalogOptIn: true enrolls the site and auto-quotes future paid orders instantly
    const idOptIn = await place(w, 1);
    const sigOptIn = replySig(w.h.config.HASH_SECRET, idOptIn);
    const submitOptIn = await pub.post(`/api/outreach/reply/${idOptIn}/${sigOptIn}`, {
      action: 'quote',
      priceMinor: 350_000,
      turnaroundDays: 4,
      catalogOptIn: true,
      alsoAcceptsExchange: true,
      notes: '1,200+ words, original examples',
    });
    expect(submitOptIn.statusCode).toBe(200);
    expect(submitOptIn.json().order).toMatchObject({ status: 'quoted', publisherPrice: 350_000 });

    const targetsRes = await w.r.user.get(`/api/analyses/${w.r.analysisId}/targets?page=1`);
    const cataloged = (targetsRes.json().items as Array<{ catalog?: { paidPriceMinor: number; acceptsExchange: boolean } }>).find((t) => t.catalog);
    expect(cataloged?.catalog).toMatchObject({ paidPriceMinor: 350_000, acceptsExchange: true });

    // A second paid order for the opted-in publisher auto-quotes immediately from the catalog without sending another cold email
    const mailCountBefore = sentMail(w).length;
    const id2 = await place(w, 1);
    expect(sentMail(w).length).toBe(mailCountBefore);
    const secondOrder = (await w.r.user.get(`/api/orders/${id2}`)).json();
    expect(secondOrder.order).toMatchObject({ status: 'quoted', publisherPrice: 350_000 });
  });

  it('operator can send Email #2 (deal/escrow portal link) via POST /api/operator/orders/:id/send-deal-link', async () => {
    const w = await world();
    const ops = w.ops ?? (await w.h.signup('ops@example.com'));
    await w.h.verifyEmail(ops, 'ops@example.com');
    const id = await place(w, 0);
    await w.h.sendIdle();

    // Non-operator is forbidden
    expect((await w.r.user.post(`/api/operator/orders/${id}/send-deal-link`, {})).statusCode).toBe(403);

    const before = sentMail(w).length;
    const res = await ops.post(`/api/operator/orders/${id}/send-deal-link`, {});
    expect(res.statusCode).toBe(200);
    const body = res.json() as { ok: boolean; messageId: string; replyUrl: string };
    expect(body.ok).toBe(true);
    expect(body.replyUrl).toContain(`/p/${id}/`);

    const sent = sentMail(w).slice(before);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.subject).toMatch(/^Re: Quick question about contributing to /);
    expect(sent[0]!.text).toContain(body.replyUrl);
    expect(sent[0]!.text).toContain('Linktuno Escrow');
    expect(sent[0]!.html).toContain(body.replyUrl);

    // Recorded in operator message thread
    const msgs = (await ops.get(`/api/operator/orders/${id}/messages`)).json() as { messages: Array<{ direction: string; body: string }> };
    expect(msgs.messages.some((m) => m.direction === 'out' && m.body.includes(body.replyUrl))).toBe(true);

    // Declining the order blocks sending a deal portal link (409 BAD_STATUS)
    expect((await ops.post(`/api/operator/orders/${id}/decline`, {})).statusCode).toBe(200);
    const blocked = await ops.post(`/api/operator/orders/${id}/send-deal-link`, {});
    expect(blocked.statusCode).toBe(409);
    expect(blocked.json()).toMatchObject({ error: { code: 'BAD_STATUS' } });
  });

  it('supports Gmail +order-<uuid> Reply-To via REPLY_TO_EMAIL and extracts order ids from both formats', async () => {
    const w = await world({ REPLY_TO_EMAIL: 'linktuno.app@gmail.com' });
    const before = sentMail(w).length;
    const id = await place(w);
    await w.h.sendIdle();
    const mail = sentMail(w).slice(before)[0]!;
    expect(mail.replyTo).toBe(`linktuno.app+order-${id}@gmail.com`);
    expect(orderIdFromAddress(`order+${id}@mail.linktuno.com`)).toBe(id);
    expect(orderIdFromAddress(`linktuno.app+order-${id}@gmail.com`)).toBe(id);
    expect(orderIdFromAddress('plain@gmail.com')).toBeNull();
  });

  it('handles Brevo transactional delivery webhooks (/api/webhooks/brevo/events)', async () => {
    // Unconfigured: 404
    const unconfigured = await world();
    expect((await unconfigured.h.app.inject({ method: 'POST', url: '/api/webhooks/brevo/events', payload: {} })).statusCode).toBe(404);

    const token = 'brevo-webhook-secret-token-1234';
    const w = await world({ BREVO_WEBHOOK_TOKEN: token });
    const id = await place(w);
    const pool = w.h.db!.pool;
    const msgId = ((await pool.query('select provider_message_id as m from order_messages where order_id = $1', [id])).rows[0] as { m: string }).m;

    const sendEvent = (payload: Record<string, unknown>, auth = `Bearer ${token}`) =>
      w.h.app.inject({ method: 'POST', url: '/api/webhooks/brevo/events', headers: { authorization: auth }, payload });

    expect((await sendEvent({ event: 'delivered', 'message-id': msgId }, 'Bearer wrong')).statusCode).toBe(401);
    expect((await sendEvent({ event: 'opened', 'message-id': msgId })).json()).toEqual({ ok: true, ignored: true });

    const bounceRes = await sendEvent({ event: 'hard_bounce', 'message-id': msgId, id: 901 });
    expect(bounceRes.statusCode).toBe(200);
    expect(bounceRes.json()).toEqual({ ok: true, processed: 1, duplicate: false });

    const detail = (await w.r.user.get(`/api/orders/${id}`)).json() as { events: { note: string | null }[] };
    expect(detail.events.some((e) => /bounced/.test(e.note ?? ''))).toBe(true);

    // Same publisher is now suppressed on a subsequent order
    const before = sentMail(w).length;
    await place(w);
    expect(sentMail(w).length).toBe(before);
  });

  it('handles Brevo inbound parsing webhooks (/api/webhooks/brevo/inbound) idempotently', async () => {
    const token = 'brevo-webhook-secret-token-1234';
    const w = await world({ BREVO_WEBHOOK_TOKEN: token, REPLY_TO_EMAIL: 'linktuno.app@gmail.com' });
    const id = await place(w);

    const payload = {
      items: [
        {
          Uuid: 'brevo-in-1',
          Subject: 'Re: Sponsored post enquiry',
          From: { Address: 'editor@pub.example', Name: 'Site Editor' },
          To: [{ Address: `linktuno.app+order-${id}@gmail.com` }],
          ExtractedMarkdownMessage: 'Our rate is ₹4,000 INR.',
        },
      ],
    };

    const post = (auth = `Bearer ${token}`) =>
      w.h.app.inject({ method: 'POST', url: '/api/webhooks/brevo/inbound', headers: { authorization: auth }, payload });

    expect((await post('Bearer wrong')).statusCode).toBe(401);
    const ok1 = await post();
    expect(ok1.statusCode).toBe(200);
    expect(ok1.json()).toEqual({ ok: true, stored: 1 });
    // Replay stores 1 row idempotently
    expect((await post()).statusCode).toBe(200);

    const { rows } = await w.h.db!.pool.query<{ n: number; body: string }>(
      "select count(*)::int as n, max(body) as body from order_messages where order_id = $1 and direction = 'in'",
      [id],
    );
    expect(rows[0]).toMatchObject({ n: 1, body: 'Our rate is ₹4,000 INR.' });
  });

  it('3-role email loop: custom email override -> quote alerts buyer -> approve emails publisher -> publisher 1-click mark_published', async () => {
    const w = await world({
      ALLOW_CUSTOM_OUTREACH_EMAIL: 'true',
      WALLET_DEMO_TOPUP: 'true',
      PAYMENT_PROVIDER: 'none',
    });
    const custEmail = [...w.h.mailer.outbox].find((m) => /verify-email/.test(m.text))!.to;
    const customAddr = 'publisher-role2@example.com';

    // Top up wallet so buyer can approve directly
    expect((await w.r.user.post('/api/wallet/top-up', { amount: 500_000 })).statusCode).toBe(200);

    // Place order with custom outreach email
    const placeRes = await w.r.user.post('/api/orders', {
      analysisId: w.r.analysisId,
      targetIds: [w.r.contactIds[0]],
      kind: 'paid',
      targetUrl: 'https://mysite.com/landing',
      customEmails: { [w.r.contactIds[0]!]: customAddr },
    });
    expect(placeRes.statusCode).toBe(201);
    const oid = (placeRes.json() as { orders: Array<{ id: string }> }).orders[0]!.id;
    await w.h.sendIdle();

    // 1st outreach email went directly to customAddr
    const firstMail = w.h.mail.sent.find((m) => m.to === customAddr && m.headers['X-Linktuno-Order'] === oid);
    expect(firstMail).toBeTruthy();

    // Publisher submits quote via 1-click card -> Buyer receives Quote Ready email
    const sig = replySig(w.h.config.HASH_SECRET, oid);
    const pub = w.h.newClient();
    const outboxBeforeQuote = w.h.mailer.outbox.length;
    const quoteRes = await pub.post(`/api/outreach/reply/${oid}/${sig}`, { action: 'quote', priceMinor: 100_000, notes: 'Live in 2 days' });
    expect(quoteRes.statusCode).toBe(200);
    const buyerMails = w.h.mailer.outbox.slice(outboxBeforeQuote);
    expect(buyerMails.some((m) => m.to === custEmail && m.subject.includes('Quote ready'))).toBe(true);

    // Cannot mark published before escrow is funded (held)
    expect((await pub.post(`/api/outreach/reply/${oid}/${sig}`, { action: 'mark_published', liveUrl: 'https://pub.example/post' })).statusCode).toBe(409);

    // Buyer approves -> Escrow held + Publisher receives 2nd Escrow Funded email on customAddr
    const sentBeforeApprove = w.h.mail.sent.length;
    expect((await w.r.user.post(`/api/orders/${oid}/approve`, {})).statusCode).toBe(200);
    const secondPubMails = w.h.mail.sent.slice(sentBeforeApprove);
    expect(secondPubMails.some((m) => m.to === customAddr && m.subject.includes('Escrow funded'))).toBe(true);

    // Publisher submits live article URL cleanly via 1-click card
    const pubRes = await pub.post(`/api/outreach/reply/${oid}/${sig}`, {
      action: 'mark_published',
      liveUrl: 'https://pub.example/post-live',
    });
    expect(pubRes.statusCode).toBe(200);
    expect(pubRes.json()).toMatchObject({ ok: true, order: { status: 'published', liveUrl: 'https://pub.example/post-live' } });
    expect(((await pub.get(`/api/outreach/reply/${oid}/${sig}`)).json() as { liveUrl: string; status: string })).toMatchObject({
      status: 'published',
      liveUrl: 'https://pub.example/post-live',
    });

    // Operator messages returns replyUrl and verified operator gets isOperator=true in /api/auth/me (run before world() recreates the DB)
    await w.h.verifyEmail(w.ops!, 'ops@example.com');
    expect((await w.ops!.get('/api/auth/me')).json()).toMatchObject({ user: { email: 'ops@example.com', isOperator: true } });
    expect((await w.r.user.get('/api/auth/me')).json().user.isOperator).toBeUndefined();
    const msgsRes = (await w.ops!.get(`/api/operator/orders/${oid}/messages`)).json() as { replyUrl?: string };
    expect(msgsRes.replyUrl).toContain(`/p/${oid}/`);

    // Failed verification automatically emails buyer about the refund
    const wFail = await world({ WALLET_DEMO_TOPUP: 'true', PAYMENT_PROVIDER: 'none' });
    await wFail.h.verifyEmail(wFail.ops!, 'ops@example.com');
    const oid2 = await place(wFail);
    const sig2 = replySig(wFail.h.config.HASH_SECRET, oid2);
    const pub2 = wFail.h.newClient();
    await pub2.post(`/api/outreach/reply/${oid2}/${sig2}`, { action: 'quote', priceMinor: 100_000 });
    await wFail.r.user.post('/api/wallet/top-up', { amount: 200_000 });
    await wFail.r.user.post(`/api/orders/${oid2}/approve`, {});
    await pub2.post(`/api/outreach/reply/${oid2}/${sig2}`, { action: 'mark_published', liveUrl: 'https://pub.example/missing-link' });
    const beforeFailVerify = wFail.h.mailer.outbox.length;
    const vFail = await wFail.ops!.post(`/api/operator/orders/${oid2}/verify`, {});
    expect(vFail.json()).toMatchObject({ order: { status: 'failed_verification' } });
    const failBuyerMails = wFail.h.mailer.outbox.slice(beforeFailVerify);
    expect(failBuyerMails.some((m) => m.to === wFail.r.email && m.subject.includes('Order refunded'))).toBe(true);

    // When ALLOW_CUSTOM_OUTREACH_EMAIL=false, customEmails is ignored & does not deliver to arbitrary email
    const restricted = await world({ ALLOW_CUSTOM_OUTREACH_EMAIL: 'false' });
    const restrictedPlace = await restricted.r.user.post('/api/orders', {
      analysisId: restricted.r.analysisId,
      targetIds: [restricted.r.contactIds[0]],
      kind: 'paid',
      targetUrl: 'https://mysite.com/landing',
      customEmails: { [restricted.r.contactIds[0]!]: 'should-not-receive@example.com' },
    });
    expect(restrictedPlace.statusCode).toBe(201);
    await restricted.h.sendIdle();
    expect(restricted.h.mail.sent.some((m) => m.to === 'should-not-receive@example.com')).toBe(false);
  });
});

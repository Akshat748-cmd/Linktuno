import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { setup, postgresAvailable } from '../testing/harness';
import { addReadyUser, siteFetcher, type Site } from '../testing/ready';
import { replySig, unsubscribeSig } from '../orders/outreach';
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

  it('placing an order emails the publisher on behalf of the customer, with reply-to, opt-out and honest wording', async () => {
    const w = await world();
    const before = sentMail(w).length;
    const id = await place(w);
    await w.h.sendIdle();
    const mails = sentMail(w).slice(before);
    expect(mails).toHaveLength(1);
    const m = mails[0]!;
    expect(m.replyTo).toBe(`order+${id}@${w.h.config.SENDING_DOMAIN}`);
    expect(m.text).toContain('on behalf of mysite.com');
    expect(m.text).toContain('https://mysite.com/landing');
    expect(m.text).toMatch(/opt out here/i);
    expect(m.headers['List-Unsubscribe']).toContain(`/api/outreach/unsubscribe/${id}/`);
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

  it('1-click publisher reply card quotes the order, saves to publisher_catalog, and auto-quotes future orders instantly', async () => {
    const w = await world();
    const id = await place(w, 0);
    const sig = replySig(w.h.config.HASH_SECRET, id);
    const pub = w.h.newClient();

    expect((await pub.get(`/api/outreach/reply/${id}/${'0'.repeat(32)}`)).statusCode).toBe(404);
    const card = await pub.get(`/api/outreach/reply/${id}/${sig}`);
    expect(card.statusCode).toBe(200);
    expect(card.json()).toMatchObject({ orderId: id, kind: 'paid', customerDomain: 'mysite.com' });

    const submit = await pub.post(`/api/outreach/reply/${id}/${sig}`, {
      action: 'quote',
      priceMinor: 350_000,
      turnaroundDays: 4,
      alsoAcceptsExchange: true,
      notes: '1,200+ words, original examples',
    });
    expect(submit.statusCode).toBe(200);
    expect(submit.json().order).toMatchObject({ status: 'quoted', publisherPrice: 350_000 });

    // Target list now surfaces the opted-in catalog rate
    const targetsRes = await w.r.user.get(`/api/analyses/${w.r.analysisId}/targets?page=1`);
    const cataloged = (targetsRes.json().items as Array<{ catalog?: { paidPriceMinor: number; acceptsExchange: boolean } }>).find((t) => t.catalog);
    expect(cataloged?.catalog).toMatchObject({ paidPriceMinor: 350_000, acceptsExchange: true });

    // A second paid order for the same publisher auto-quotes immediately from the catalog without sending another cold email!
    const mailCountBefore = sentMail(w).length;
    const id2 = await place(w, 0);
    expect(sentMail(w).length).toBe(mailCountBefore);
    const secondOrder = (await w.r.user.get(`/api/orders/${id2}`)).json();
    expect(secondOrder.order).toMatchObject({ status: 'quoted', publisherPrice: 350_000 });
  });
});

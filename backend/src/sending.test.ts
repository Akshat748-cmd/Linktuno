import type { CampaignView } from '@linktuno/shared-types';
import { describe, expect, it } from 'vitest';
import { signWebhook } from './routes/sending';
import { postgresAvailable, type BackendKind } from './testing/harness';
import { addReadyUser, campaignBody, createCampaign, readyWorld, type Ready } from './testing/ready';

const KINDS: BackendKind[] = postgresAvailable() ? ['memory', 'postgres'] : ['memory'];

const view = async (r: Ready, id: string) => (await r.user.get(`/api/campaigns/${id}`)).json() as CampaignView;
const send = (r: Ready, id: string) => r.user.post(`/api/campaigns/${id}/send`, {});
const sentCount = (r: Ready) => r.h.mail.sent.length;

describe.each(KINDS)('sending [%s]', (kind) => {
  it('sends every recipient once, with unsubscribe headers, Reply-To, deterministic Message-ID and the fixed footer', async () => {
    const r = await readyWorld(kind);
    const id = await createCampaign(r, r.contactIds.slice(0, 3));
    const res = await send(r, id);
    expect(res.statusCode).toBe(202);
    expect(res.json()).toMatchObject({ queued: 3, skipped: 0, remaining: 47 });
    await r.h.sendIdle();

    const c = await view(r, id);
    expect(c.status).toBe('completed');
    expect(c.counts).toEqual({ sent: 3 });
    expect(r.h.mail.sent).toHaveLength(3);
    for (const m of r.h.mail.sent) {
      expect(m.to).toMatch(/@/);
      expect(m.replyTo).toBe('ready@example.com');
      expect(m.subject).toMatch(/^Guest post for /);
      expect(m.text).toContain('Sent by Asha Rao, 12 MG Road');
      expect(m.text).toMatch(/Unsubscribe and never be contacted again: http:\/\/localhost:3000\/u\/[\w-]+/);
      expect(m.headers['List-Unsubscribe']).toMatch(/^<http:\/\/localhost:3000\/api\/unsubscribe\/[\w-]+>$/);
      expect(m.headers['List-Unsubscribe-Post']).toBe('List-Unsubscribe=One-Click');
      expect(m.headers['Message-ID']).toMatch(/^<[0-9a-f-]{36}@linktuno\.example>$/);
      expect(m.idempotencyKey).toMatch(/^[0-9a-f-]{36}$/);
    }
    expect(new Set(r.h.mail.sent.map((m) => m.to)).size).toBe(3);
    expect(JSON.stringify(c)).not.toMatch(/@/); // no recipient address in any API payload
  });

  it('double click: two concurrent /send => exactly one succeeds, one 409, no duplicate email', async () => {
    const r = await readyWorld(kind);
    const id = await createCampaign(r, r.contactIds.slice(0, 2));
    const [a, b] = await Promise.all([send(r, id), send(r, id)]);
    expect([a.statusCode, b.statusCode].sort()).toEqual([202, 409]);
    await r.h.sendIdle();
    expect(sentCount(r)).toBe(2);
    expect((await send(r, id)).statusCode).toBe(409);
    expect(sentCount(r)).toBe(2);
  });

  it('enforces the daily cap atomically: whole send rejected with 429 {remaining}; concurrent sends cannot overshoot', async () => {
    const r = await readyWorld(kind, { config: { DAILY_SEND_CAP: '5' } });
    const big = await createCampaign(r, r.contactIds.slice(0, 6));
    const over = await send(r, big);
    expect(over.statusCode).toBe(429);
    expect(over.json()).toMatchObject({ error: { code: 'DAILY_QUOTA', remaining: 5 } });
    expect((await view(r, big)).status).toBe('draft'); // nothing was reserved or sent

    const a = await createCampaign(r, r.contactIds.slice(0, 3));
    const b = await createCampaign(r, r.contactIds.slice(3, 6));
    const [ra, rb] = await Promise.all([send(r, a), send(r, b)]);
    expect([ra.statusCode, rb.statusCode].sort()).toEqual([202, 429]); // 3 + 3 > 5: exactly one wins
    await r.h.sendIdle();
    expect(sentCount(r)).toBe(3);
  });

  it('kill switches: global pause => 503, suspended user => 403, nothing is sent', async () => {
    const r = await readyWorld(kind);
    const id = await createCampaign(r, r.contactIds.slice(0, 1));
    await r.h.accounts.suspendSending((await r.h.store.get(r.analysisId))?.userId as string, new Date());
    const s = await send(r, id);
    expect(s.statusCode).toBe(403);
    expect(s.json()).toMatchObject({ error: { code: 'SENDING_SUSPENDED' } });
    expect(sentCount(r)).toBe(0);

    const paused = await readyWorld(kind, { config: { SENDING_ENABLED: 'false' } });
    const id2 = await createCampaign(paused, paused.contactIds.slice(0, 1));
    expect((await send(paused, id2)).statusCode).toBe(503);
  });

  it('only the owner can send; anonymous cannot; unknown campaign is 404', async () => {
    const r = await readyWorld(kind);
    const id = await createCampaign(r, r.contactIds.slice(0, 1));
    const other = await r.h.signup('other@example.com');
    expect((await other.post(`/api/campaigns/${id}/send`, {})).statusCode).toBe(403);
    expect((await r.h.newClient().post(`/api/campaigns/${id}/send`, {})).statusCode).toBe(401);
    expect((await r.user.post('/api/campaigns/00000000-0000-4000-8000-000000000000/send', {})).statusCode).toBe(404);
    expect(sentCount(r)).toBe(0);
  });

  it('transient provider failure is retried (one email, not two); permanent failure ends as failed and refunds quota', async () => {
    const r = await readyWorld(kind);
    r.h.mail.failNext = 1;
    const a = await createCampaign(r, r.contactIds.slice(0, 1));
    await send(r, a);
    await r.h.sendIdle();
    expect((await view(r, a)).counts).toEqual({ sent: 1 });
    expect(sentCount(r)).toBe(1);

    r.h.mail.failNext = 99;
    const b = await createCampaign(r, r.contactIds.slice(1, 3));
    await send(r, b);
    await r.h.sendIdle();
    const cb = await view(r, b);
    expect(cb.counts).toEqual({ failed: 2 });
    expect(cb.status).toBe('completed');
    // failed rows gave their quota back: 1 sent => only 1 used
    r.h.mail.failNext = 0;
    const c = await createCampaign(r, r.contactIds.slice(3, 4));
    expect((await send(r, c)).json()).toMatchObject({ remaining: 48 });
  });
});

describe.each(KINDS)('unsubscribe and suppression [%s]', (kind) => {
  async function sentWorld() {
    const r = await readyWorld(kind);
    const id = await createCampaign(r, r.contactIds.slice(0, 2));
    await send(r, id);
    await r.h.sendIdle();
    const tokens = r.h.mail.sent.map((m) => /\/u\/([\w-]+)/.exec(m.text)?.[1] as string);
    return { r, id, tokens };
  }

  it('GET shows a confirmation and never changes state; POST suppresses (idempotent); form one-click works without cookies/Origin', async () => {
    const { r, tokens } = await sentWorld();
    const anon = r.h.newClient();
    const info = await anon.request('GET', `/api/unsubscribe/${tokens[0]}`, { noOrigin: true });
    expect(info.statusCode).toBe(200);
    expect(info.json()).toMatchObject({ alreadyUnsubscribed: false });
    expect(info.body).not.toMatch(/@/);
    expect((await anon.request('GET', `/api/unsubscribe/${tokens[0]}`, { noOrigin: true })).json()).toMatchObject({ alreadyUnsubscribed: false });

    const one = await r.h.app.inject({ method: 'POST', url: `/api/unsubscribe/${tokens[0]}`, headers: { 'content-type': 'application/x-www-form-urlencoded' }, payload: 'List-Unsubscribe=One-Click' });
    expect(one.statusCode).toBe(200);
    expect((await r.h.app.inject({ method: 'POST', url: `/api/unsubscribe/${tokens[0]}`, headers: { 'content-type': 'application/json' }, payload: '{}' })).statusCode).toBe(200); // idempotent
    expect((await anon.request('GET', `/api/unsubscribe/${tokens[0]}`, { noOrigin: true })).json()).toMatchObject({ alreadyUnsubscribed: true });
    expect((await anon.request('GET', `/api/unsubscribe/${tokens[1]}`, { noOrigin: true })).json()).toMatchObject({ alreadyUnsubscribed: false });

    expect((await anon.request('GET', '/api/unsubscribe/not-a-token', { noOrigin: true })).statusCode).toBe(404);
    expect((await anon.request('GET', `/api/unsubscribe/${'a'.repeat(43)}`, { noOrigin: true })).statusCode).toBe(404);
  });

  it('an unsubscribed recipient is never emailed again (by anyone) and the quota is refunded', async () => {
    const { r, tokens } = await sentWorld();
    await r.h.app.inject({ method: 'POST', url: `/api/unsubscribe/${tokens[0]}`, payload: {} });
    const before = sentCount(r);

    const again = await createCampaign(r, r.contactIds.slice(0, 2));
    const res = await send(r, again);
    expect(res.statusCode).toBe(202);
    await r.h.sendIdle();
    const c = await view(r, again);
    // recipient 0: suppressed; recipient 1: contacted a moment ago => skipped_recent
    expect(c.counts).toEqual({ skipped_suppressed: 1, skipped_recent: 1 });
    expect(c.status).toBe('completed');
    expect(sentCount(r)).toBe(before);
    const next = await createCampaign(r, r.contactIds.slice(5, 6));
    expect((await send(r, next)).json()).toMatchObject({ remaining: 47 }); // 50 - 2 sent - 1 now reserved; skipped ones refunded
  });

  it('recipients already contacted by ANOTHER user within the cooldown are skipped as recent', async () => {
    const { r } = await sentWorld();
    const other = await addReadyUser(r.h, r.site, 'second@example.com', 'other-site.com');
    const id = await createCampaign(other, other.contactIds.slice(0, 2));
    await other.user.post(`/api/campaigns/${id}/send`, {});
    await r.h.sendIdle();
    expect(((await other.user.get(`/api/campaigns/${id}`)).json() as CampaignView).counts).toEqual({ skipped_recent: 2 });
    expect(sentCount(r)).toBe(2);
  });

  it('duplicate addresses inside one campaign are skipped at creation', async () => {
    const r = await readyWorld(kind);
    const stored = await r.h.store.get(r.analysisId);
    const [a, b] = (stored?.targets ?? []).filter((t) => t.contactEmail);
    // make two different sites share one address
    if (r.h.db) {
      await r.h.db.pool.query(
        'update targets set contact_email_enc = (select contact_email_enc from targets where id = $1), contact_email_hash = (select contact_email_hash from targets where id = $1) where id = $2',
        [a?.id, b?.id],
      );
    } else {
      (b as { contactEmail: string | null }).contactEmail = a?.contactEmail ?? null;
      const live = await r.h.store.get(r.analysisId);
      const t2 = live?.targets.find((t) => t.id === b?.id);
      if (t2) t2.contactEmail = a?.contactEmail ?? null;
    }
    const res = await r.user.post('/api/campaigns', campaignBody(r, [a?.id as string, b?.id as string]));
    expect(res.statusCode).toBe(201);
    const body = res.json() as { campaign: CampaignView; duplicates: number };
    expect(body.duplicates).toBe(1);
    expect(body.campaign.counts).toEqual({ queued: 1, skipped_duplicate: 1 });
    await send(r, body.campaign.id);
    await r.h.sendIdle();
    expect(sentCount(r)).toBe(1);
  });
});

describe.each(KINDS)('provider webhook [%s]', (kind) => {
  const post = (r: Ready, events: unknown[], opts: { secret?: string; ts?: number; raw?: string } = {}) => {
    const raw = opts.raw ?? JSON.stringify({ events });
    const ts = opts.ts ?? Math.floor(Date.now() / 1000);
    const sig = signWebhook(opts.secret ?? r.h.config.WEBHOOK_SECRET, ts, raw);
    return r.h.app.inject({ method: 'POST', url: '/api/webhooks/email', headers: { 'content-type': 'application/json', 'x-linktuno-signature': `t=${ts},v1=${sig}` }, payload: raw });
  };
  const messageIds = (r: Ready) => r.h.mail.sent.map((m) => `mock-${m.idempotencyKey}`);

  async function sentTwo() {
    const r = await readyWorld(kind);
    const id = await createCampaign(r, r.contactIds.slice(0, 2));
    await send(r, id);
    await r.h.sendIdle();
    return { r, id };
  }

  it('rejects missing, wrong, tampered and stale signatures', async () => {
    const { r } = await sentTwo();
    const ev = [{ id: 'e1', type: 'bounce_hard', messageId: messageIds(r)[0] }];
    expect((await r.h.app.inject({ method: 'POST', url: '/api/webhooks/email', headers: { 'content-type': 'application/json' }, payload: { events: ev } })).statusCode).toBe(401);
    expect((await post(r, ev, { secret: 'x'.repeat(20) })).statusCode).toBe(401);
    expect((await post(r, ev, { ts: Math.floor(Date.now() / 1000) - 3600 })).statusCode).toBe(401);
    const good = JSON.stringify({ events: ev });
    const ts = Math.floor(Date.now() / 1000);
    const sig = signWebhook(r.h.config.WEBHOOK_SECRET, ts, good);
    const tampered = await r.h.app.inject({ method: 'POST', url: '/api/webhooks/email', headers: { 'content-type': 'application/json', 'x-linktuno-signature': `t=${ts},v1=${sig}` }, payload: good.replace('e1', 'e2') });
    expect(tampered.statusCode).toBe(401);
  });

  it('hard bounce: row becomes bounced and the address is suppressed; replays are idempotent; unknown ids are ignored', async () => {
    const { r, id } = await sentTwo();
    const [m0] = messageIds(r);
    const ev = { id: 'evt-1', type: 'bounce_hard', messageId: m0 };
    const res = await post(r, [ev, { id: 'evt-x', type: 'bounce_hard', messageId: 'no-such-message' }]);
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ processed: 2, duplicates: 0 });
    expect((await view(r, id)).counts).toEqual({ sent: 1, bounced: 1 });

    const replay = await post(r, [ev]);
    expect(replay.json()).toMatchObject({ processed: 0, duplicates: 1 });
    expect((await view(r, id)).counts).toEqual({ sent: 1, bounced: 1 });

    const again = await createCampaign(r, r.contactIds.slice(0, 1));
    await send(r, again);
    await r.h.sendIdle();
    expect((await view(r, again)).counts).toEqual({ skipped_suppressed: 1 });
  });

  it('soft bounce => failed (not suppressed); delivered is a no-op; a bounce can never move a row back to sent', async () => {
    const { r, id } = await sentTwo();
    const [m0, m1] = messageIds(r);
    await post(r, [{ id: 'd1', type: 'delivered', messageId: m0 }, { id: 's1', type: 'bounce_soft', messageId: m1 }]);
    expect((await view(r, id)).counts).toEqual({ sent: 1, failed: 1 });
    await post(r, [{ id: 'late', type: 'delivered', messageId: m1 }]);
    expect((await view(r, id)).counts).toEqual({ sent: 1, failed: 1 });
  });

  it('auto-suspends a sender whose complaint rate crosses the threshold (needs >= 20 sent)', async () => {
    const r = await readyWorld(kind);
    const id = await createCampaign(r, r.contactIds.slice(0, 21));
    await send(r, id);
    await r.h.sendIdle();
    expect(sentCount(r)).toBe(21);
    const userId = (await r.h.store.get(r.analysisId))?.userId as string;
    expect(await r.h.accounts.isSendingSuspended(userId)).toBe(false);

    await post(r, [{ id: 'c1', type: 'complaint', messageId: messageIds(r)[0] }]);
    expect(await r.h.accounts.isSendingSuspended(userId)).toBe(true);
    // a suspended sender can't even create a new campaign
    const next = await r.user.post('/api/campaigns', campaignBody(r, r.contactIds.slice(25, 26)));
    expect(next.statusCode).toBe(403);
    expect(next.json()).toMatchObject({ error: { code: 'SENDING_SUSPENDED' } });
  });

  it('auto-suspends a sender when hard bounces exceed 2.5% (tightened from 5%)', async () => {
    const r = await readyWorld(kind);
    const id = await createCampaign(r, r.contactIds.slice(0, 25));
    await send(r, id);
    await r.h.sendIdle();
    expect(sentCount(r)).toBe(25);
    const userId = (await r.h.store.get(r.analysisId))?.userId as string;
    expect(await r.h.accounts.isSendingSuspended(userId)).toBe(false);

    // 1 / 25 = 4.0% (> 2.5% threshold, would previously have passed under 5%)
    await post(r, [{ id: 'hb1', type: 'bounce_hard', messageId: messageIds(r)[0] }]);
    expect(await r.h.accounts.isSendingSuspended(userId)).toBe(true);
  });
});

describe.each(KINDS)('send store guarantees [%s]', (kind) => {
  it('claimForSending is atomic: 10 concurrent workers, exactly one gets the row', async () => {
    const r = await readyWorld(kind, { deps: { dispatcher: { dispatch: () => undefined } } });
    const id = await createCampaign(r, r.contactIds.slice(0, 1));
    await send(r, id);
    const ct = (await r.h.campaigns.get(id))?.targets[0]?.id as string;
    const got = await Promise.all(Array.from({ length: 10 }, () => r.h.campaigns.claimForSending(ct)));
    expect(got.filter(Boolean)).toHaveLength(1);
  });

  it('a send that throws inside deliver() marks nothing as sent; the reaper requeues rows stuck in `sending`', async () => {
    const r = await readyWorld(kind, { deps: { dispatcher: { dispatch: () => undefined } } });
    const id = await createCampaign(r, r.contactIds.slice(0, 1));
    await send(r, id);
    const ct = (await r.h.campaigns.get(id))?.targets[0]?.id as string;
    const ctx = await r.h.campaigns.claimForSending(ct);
    await expect(r.h.campaigns.deliver(ctx as never, async () => { throw new Error('boom'); }, { recentAnyDays: 7, recentSameUserDays: 30 })).rejects.toThrow('boom');
    expect((await view(r, id)).counts).toEqual({ sending: 1 });

    expect(await r.h.campaigns.reapStuck(new Date(Date.now() - 60_000), false)).toEqual([]); // not stuck long enough
    expect(await r.h.campaigns.reapStuck(new Date(Date.now() + 60_000), false)).toEqual([ct]);
    expect((await view(r, id)).counts).toEqual({ queued: 1 });
  });
});

describe.skipIf(!postgresAvailable())('send rules that need time travel [postgres]', () => {
  it('same user is blocked for 30 days, other users only for 7', async () => {
    const r = await readyWorld('postgres');
    const first = await createCampaign(r, r.contactIds.slice(0, 1));
    await send(r, first);
    await r.h.sendIdle();
    await (r.h.db as NonNullable<typeof r.h.db>).pool.query("update campaign_targets set sent_at = now() - interval '10 days'");

    const again = await createCampaign(r, r.contactIds.slice(0, 1));
    await send(r, again);
    await r.h.sendIdle();
    expect((await view(r, again)).counts).toEqual({ skipped_recent: 1 }); // same user: 30-day rule

    const other = await addReadyUser(r.h, r.site, 'third@example.com', 'third-site.com');
    const id = await createCampaign(other, other.contactIds.slice(0, 1));
    await other.user.post(`/api/campaigns/${id}/send`, {});
    await r.h.sendIdle();
    expect(((await other.user.get(`/api/campaigns/${id}`)).json() as CampaignView).counts).toEqual({ sent: 1 }); // other user: only 7 days
  });
});

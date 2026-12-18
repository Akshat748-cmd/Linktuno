import { describe, expect, it } from 'vitest';
import { postgresAvailable } from '../testing/harness';
import { addReadyUser, type Site } from '../testing/ready';
import { setup } from '../testing/harness';
import { siteFetcher } from '../testing/ready';

describe.skipIf(!postgresAvailable())('marketplace API (Postgres)', () => {
  async function world() {
    const site: Site = { tokens: {} };
    // The publisher's live page links to the customer's page, so our link check passes.
    const base = siteFetcher(site);
    const fetcher: typeof base = async (url, o) => {
      if (url.startsWith('https://pub.example/')) {
        const body = '<html><body><a href="https://mysite.com/landing">great tool</a></body></html>';
        return { status: 200, headers: { 'content-type': 'text/html' }, body: Buffer.from(body), text: () => body, finalUrl: url, redirects: 0 };
      }
      return base(url, o);
    };
    const h = await setup('postgres', { fetcher, config: { WALLET_DEMO_TOPUP: 'true', OPERATOR_EMAILS: 'ops@example.com' } });
    const r = await addReadyUser(h, site, 'cust@example.com');
    const ops = await h.signup('ops@example.com');
    await h.verifyEmail(ops, 'ops@example.com');
    return { h, r, ops };
  }

  async function place(w: Awaited<ReturnType<typeof world>>, kind: 'paid' | 'exchange' = 'paid') {
    const res = await w.r.user.post('/api/orders', { analysisId: w.r.analysisId, targetIds: [w.r.contactIds[0]], kind, targetUrl: 'https://mysite.com/landing', ...(kind === 'exchange' ? { exchangeUrls: ['https://mysite.com/blog/a'] } : {}) });
    expect(res.statusCode).toBe(201);
    return (res.json() as { orders: { id: string }[] }).orders[0]!.id;
  }

  it('full journey: place, quote, approve (wallet hold), publish, verify, release', async () => {
    const w = await world();
    expect((await w.r.user.post('/api/wallet/top-up', { amount: 2_000_000 })).statusCode).toBe(200);
    const id = await place(w);
    expect((await w.ops.post(`/api/operator/orders/${id}/contacted`, {})).statusCode).toBe(200);
    const q = await w.ops.post(`/api/operator/orders/${id}/quote`, { price: 1_000_000 });
    expect(q.json()).toMatchObject({ order: { status: 'quoted', publisherPrice: 1_000_000, fee: 200_000, total: 1_200_000 } });

    const ap = await w.r.user.post(`/api/orders/${id}/approve`, {});
    expect(ap.json()).toMatchObject({ order: { status: 'held' } });
    expect((await w.r.user.get('/api/wallet')).json()).toMatchObject({ available: 800_000, held: 1_200_000 });

    expect((await w.ops.post(`/api/operator/orders/${id}/published`, { liveUrl: 'https://pub.example/post' })).statusCode).toBe(200);
    const outboxBeforeVerify = w.h.mailer.outbox.length;
    const v = await w.ops.post(`/api/operator/orders/${id}/verify`, {});
    expect(v.json()).toMatchObject({ order: { status: 'released' } });
    expect(w.h.mailer.outbox.slice(outboxBeforeVerify).some((m) => m.to === 'cust@example.com' && m.subject.includes('is live!'))).toBe(true);
    expect((await w.r.user.get('/api/wallet')).json()).toMatchObject({ available: 800_000, held: 0 });
    const detail = (await w.r.user.get(`/api/orders/${id}`)).json() as { events: { to: string }[] };
    expect(detail.events.map((e) => e.to)).toContain('released');
  });

  it('approve without enough money is a 402 and changes nothing', async () => {
    const w = await world();
    const id = await place(w);
    await w.ops.post(`/api/operator/orders/${id}/contacted`, {});
    await w.ops.post(`/api/operator/orders/${id}/quote`, { price: 1_000_000 });
    const ap = await w.r.user.post(`/api/orders/${id}/approve`, {});
    expect(ap.statusCode).toBe(402);
    expect((await w.r.user.get(`/api/orders/${id}`)).json()).toMatchObject({ order: { status: 'quoted' } });
  });

  it('operator endpoints are closed to everyone else', async () => {
    const w = await world();
    const id = await place(w);
    expect((await w.r.user.post(`/api/operator/orders/${id}/quote`, { price: 5 })).statusCode).toBe(403);
    expect((await w.r.user.get('/api/operator/orders')).statusCode).toBe(403);
    expect((await w.h.newClient().get('/api/operator/orders')).statusCode).toBe(401);
  });

  it("users cannot see or touch each other's orders, or order from another user's analysis", async () => {
    const w = await world();
    const id = await place(w);
    const other = await w.h.signup('other@example.com');
    expect((await other.get(`/api/orders/${id}`)).statusCode).toBe(404);
    expect((await other.post(`/api/orders/${id}/cancel`, {})).statusCode).toBe(404);
    expect((await other.post('/api/orders', { analysisId: w.r.analysisId, targetIds: [w.r.contactIds[0]], targetUrl: 'https://x.com/' })).statusCode).toBe(404);
    expect(((await other.get('/api/orders')).json() as { orders: unknown[] }).orders).toHaveLength(0);
  });

  it('dashboard lists only the signed-in user own analyses', async () => {
    const w = await world();
    const mine = (await w.r.user.get('/api/analyses')).json() as { analyses: { id: string; targetCount: number }[] };
    expect(mine.analyses.map((a) => a.id)).toContain(w.r.analysisId);
    expect(mine.analyses[0]!.targetCount).toBeGreaterThan(0);
    expect((await w.ops.get('/api/analyses')).json()).toMatchObject({ analyses: [] });
  });

  it('anchor text and brief: editable before publication, enforced by the link check, locked afterwards', async () => {
    const w = await world();
    await w.r.user.post('/api/wallet/top-up', { amount: 2_000_000 });
    const id = await place(w);
    const saved = await w.r.user.patch(`/api/orders/${id}/brief`, { anchorText: 'great tool', articleBrief: 'Write about our tool.' });
    expect(saved.json()).toMatchObject({ order: { anchorText: 'great tool', articleBrief: 'Write about our tool.' } });
    expect((await w.r.user.patch(`/api/orders/${id}/brief`, { anchorText: 'x'.repeat(81) })).statusCode).toBe(400);
    await w.ops.post(`/api/operator/orders/${id}/contacted`, {});
    await w.ops.post(`/api/operator/orders/${id}/quote`, { price: 500_000 });
    await w.r.user.post(`/api/orders/${id}/approve`, {});
    await w.ops.post(`/api/operator/orders/${id}/published`, { liveUrl: 'https://pub.example/post' });
    expect((await w.r.user.patch(`/api/orders/${id}/brief`, { anchorText: 'changed' })).statusCode).toBe(409);
    // The publisher page's link text is "great tool", so the anchor check passes.
    expect((await w.ops.post(`/api/operator/orders/${id}/verify`, {})).json()).toMatchObject({ order: { status: 'released' } });
  });

  it('a link that is not on the publisher page is not paid out', async () => {
    const w = await world();
    await w.r.user.post('/api/wallet/top-up', { amount: 2_000_000 });
    const id = await place(w);
    await w.ops.post(`/api/operator/orders/${id}/contacted`, {});
    await w.ops.post(`/api/operator/orders/${id}/quote`, { price: 500_000 });
    await w.r.user.post(`/api/orders/${id}/approve`, {});
    // This URL is served by the default fixture (no link to mysite.com/landing on that page).
    await w.ops.post(`/api/operator/orders/${id}/published`, { liveUrl: 'https://elsewhere.example/post' });
    const v = await w.ops.post(`/api/operator/orders/${id}/verify`, {});
    expect(v.json()).toMatchObject({ order: { status: 'failed_verification' } });
    expect((await w.r.user.get('/api/wallet')).json()).toMatchObject({ available: 2_000_000, held: 0 });
  });

  it('enforces email verification, profile completion, and valid http(s) URLs without requiring domain verification', async () => {
    const w = await world();
    // Fresh user without email verification or sender details
    const u2 = await w.h.signup('emp@example.com');
    const a2 = await w.h.create(u2, 'client-site.com');
    await w.h.waitFor(u2, a2.analysisId, (v) => v.status === 'done');
    const t2 = (await w.h.store.get(a2.analysisId))?.targets.find((t) => t.contactEmail)?.id;
    const u2Base = { analysisId: a2.analysisId, targetIds: [t2], targetUrl: 'https://client-site.com/p' };
    expect((await u2.post('/api/orders', u2Base)).json()).toMatchObject({ error: { code: 'EMAIL_NOT_VERIFIED' } });
    await w.h.verifyEmail(u2, 'emp@example.com');
    expect((await u2.post('/api/orders', u2Base)).json()).toMatchObject({ error: { code: 'PROFILE_INCOMPLETE' } });
    await u2.patch('/api/me', { senderName: 'Employee', senderAddress: '12 MG Road, Pune' });
    // Succeeds without any DNS/meta-tag domain verification
    expect((await u2.post('/api/orders', u2Base)).statusCode).toBe(201);

    const base = { analysisId: w.r.analysisId, targetIds: [w.r.contactIds[0]] };
    expect((await w.r.user.post('/api/orders', { ...base, targetUrl: 'https://client-site.com/p' })).statusCode).toBe(201);
    expect((await w.r.user.post('/api/orders', { ...base, targetUrl: 'ftp://evil.com/p' })).statusCode).toBe(400);
    expect((await w.r.user.post('/api/orders', { ...base, targetUrl: 'https://localhost/p' })).statusCode).toBe(400);
    expect((await w.r.user.post('/api/orders', { ...base, targetUrl: 'https://user:pass@mysite.com/p' })).statusCode).toBe(400);
    expect((await w.r.user.post('/api/orders', { ...base, kind: 'exchange', targetUrl: 'https://mysite.com/p', exchangeUrls: [] })).statusCode).toBe(400);
    expect((await w.r.user.post('/api/orders', { ...base, kind: 'exchange', targetUrl: 'https://mysite.com/p', exchangeUrls: ['ftp://evil.com/x'] })).statusCode).toBe(400);
  });

  it('top-up is refused when the demo flag is off; bad amounts are rejected', async () => {
    const h = await setup('postgres');
    const c = await h.signup('a@example.com');
    expect((await c.post('/api/wallet/top-up', { amount: 1000 })).statusCode).toBe(403);
    const w = await world();
    expect((await w.r.user.post('/api/wallet/top-up', { amount: -5 })).statusCode).toBe(400);
    expect((await w.r.user.post('/api/wallet/top-up', { amount: 10.5 })).statusCode).toBe(400);
  });

  it('a link exchange order needs no money at all', async () => {
    const w = await world();
    const id = await place(w, 'exchange');
    await w.ops.post(`/api/operator/orders/${id}/contacted`, {});
    expect((await w.ops.post(`/api/operator/orders/${id}/quote`, { price: 100 })).statusCode).toBe(400);
    await w.ops.post(`/api/operator/orders/${id}/quote`, { price: 0 });
    expect((await w.r.user.post(`/api/orders/${id}/approve`, {})).json()).toMatchObject({ order: { status: 'held' } });
  });

  it('supports free editorial guest-post pitches and enforces peer-rank/competitor gates on link exchanges', async () => {
    const w = await world();
    const base = { analysisId: w.r.analysisId, targetIds: [w.r.contactIds[0]], targetUrl: 'https://mysite.com/landing' };

    // Free editorial pitch requires at least one topic headline and valid http(s) sample URLs if provided
    expect((await w.r.user.post('/api/orders', { ...base, kind: 'free', pitchTopics: [] })).statusCode).toBe(400);
    expect((await w.r.user.post('/api/orders', { ...base, kind: 'free', pitchTopics: ['Practical cloud IAM checklist'], sampleUrls: ['ftp://evil.com/post'] })).statusCode).toBe(400);
    const freeRes = await w.r.user.post('/api/orders', {
      ...base,
      kind: 'free',
      pitchTopics: ['Practical cloud IAM checklist for engineering teams'],
      sampleUrls: ['https://mysite.com/blog/iam'],
    });
    expect(freeRes.statusCode).toBe(201);
    expect(freeRes.json().orders[0]).toMatchObject({ kind: 'free', pitchTopics: ['Practical cloud IAM checklist for engineering teams'] });

    // Peer-rank gate: target with Rank 80 vs ownRank 20 (gap 60 > 25) is rejected for link exchange
    const pool = (w.h.db as NonNullable<typeof w.h.db>).pool;
    await pool.query("update analyses set state = '{\"ownRank\": 20}'::jsonb where id = $1", [w.r.analysisId]);
    await pool.query("update targets set metrics = '{\"rank\": 80}'::jsonb where id = $1", [w.r.contactIds[0]]);
    const blocked = await w.r.user.post('/api/orders', {
      ...base,
      kind: 'exchange',
      exchangeUrls: ['https://mysite.com/blog/a'],
    });
    expect(blocked.statusCode).toBe(400);
    expect(blocked.json().error.message).toMatch(/Authority gap is too wide/);
  });

  it('hard-blocks direct competitor targets across paid, free, and exchange orders', async () => {
    const w = await world();
    const targetId = w.r.contactIds[0]!;
    const pool = (w.h.db as NonNullable<typeof w.h.db>).pool;
    await pool.query(
      "update targets set details = jsonb_set(coalesce(details, '{}'::jsonb), '{siteType}', '\"competitor\"'::jsonb, true) where id = $1",
      [targetId],
    );
    const base = { analysisId: w.r.analysisId, targetIds: [targetId], targetUrl: 'https://mysite.com/landing' };

    const paid = await w.r.user.post('/api/orders', { ...base, kind: 'paid' });
    expect(paid.statusCode).toBe(400);
    expect(paid.json().error.code).toBe('BAD_INPUT');
    expect(paid.json().error.message).toMatch(/Direct competitors \(.+\) cannot be selected for outreach\./);

    const free = await w.r.user.post('/api/orders', {
      ...base,
      kind: 'free',
      pitchTopics: ['Practical cloud IAM checklist for engineering teams'],
    });
    expect(free.statusCode).toBe(400);
    expect(free.json().error.code).toBe('BAD_INPUT');
    expect(free.json().error.message).toMatch(/Direct competitors \(.+\) cannot be selected for outreach\./);

    const exchange = await w.r.user.post('/api/orders', {
      ...base,
      kind: 'exchange',
      exchangeUrls: ['https://mysite.com/blog/a'],
    });
    expect(exchange.statusCode).toBe(400);
    expect(exchange.json().error.code).toBe('BAD_INPUT');
    expect(exchange.json().error.message).toMatch(/Direct competitors \(.+\) cannot be selected for outreach\./);
  });
});

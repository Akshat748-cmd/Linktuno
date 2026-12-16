import type { SafeFetcher } from '@linktuno/net';
import { describe, expect, it } from 'vitest';
import { fakeFetcher, html, postgresAvailable, setup, TECH_PAGE, TECH_TEXT, type BackendKind } from './testing/harness';

const KINDS: BackendKind[] = postgresAvailable() ? ['memory', 'postgres'] : ['memory'];

describe('POST /api/validate-url', () => {
  it('normalises valid and explains invalid input', async () => {
    const { newClient } = await setup('memory');
    const c = newClient();
    const ok = await c.post('/api/validate-url', { url: 'WWW.Example.com' });
    expect(ok.json()).toMatchObject({ valid: true, normalizedUrl: 'https://example.com', analysedDomain: 'example.com' });
    const bad = await c.post('/api/validate-url', { url: 'http://127.0.0.1' });
    expect(bad.json()).toMatchObject({ valid: false, reason: 'IP_HOST' });
    expect((await c.post('/api/validate-url', {})).statusCode).toBe(400);
  });
});

// The same behavioural suite runs against in-memory stores AND real Postgres/Redis.
describe.each(KINDS)('analysis flow [%s]', (kind) => {
  it('returns max 3 targets, never any email, and own domain is excluded', async () => {
    const h = await setup(kind);
    const anon = h.newClient();
    const { analysisId, claimToken, status } = await h.create(anon, 'mysite.com');
    expect(status).toBe(201);
    const view = await h.waitFor(anon, analysisId, (v) => v.status === 'done', claimToken);
    expect(view.category).toBe('technology');
    expect(view.competitors.length).toBeLessThanOrEqual(3);
    expect(view.totalFound).toBeGreaterThan(3);
    expect(view.unlocked).toBe(false);
    // Plaintext emails never appear; available contacts expose only a masked preview (e.g. `ed***@domain.example`).
    expect(JSON.stringify(view)).not.toMatch(/[a-z0-9._%+-]+@[a-z0-9.-]+/i);
    expect(view.competitors.filter((c) => c.contactAvailable).every((c) => /^ed\*\*\*@.+\.example$/.test(c.contactMask ?? ''))).toBe(true);
    expect(view.competitors.every((c) => typeof c.siteType === 'string')).toBe(true);
    expect(view.competitors.some((c) => c.domain === 'mysite.com')).toBe(false);
    expect(view.demoData).toBe(true);
  });

  it('keeps target ranking order stable across reads', async () => {
    const h = await setup(kind);
    const c = h.newClient();
    const { analysisId, claimToken } = await h.create(c);
    const a = await h.waitFor(c, analysisId, (v) => v.status === 'done', claimToken);
    const b = await h.waitFor(c, analysisId, (v) => v.status === 'done', claimToken);
    expect(a.competitors.map((t) => t.domain)).toEqual(b.competitors.map((t) => t.domain));
  });

  it('requires the claim token (403) and 404s unknown ids; tokens are not transferable', async () => {
    const h = await setup(kind);
    const c = h.newClient();
    const a = await h.create(c, 'a-site.com');
    const b = await h.create(c, 'b-site.com');
    expect((await c.get(`/api/analyses/${a.analysisId}`)).statusCode).toBe(403);
    expect((await c.get(`/api/analyses/${a.analysisId}`, { 'x-claim-token': 'wrong' })).statusCode).toBe(403);
    expect((await c.get(`/api/analyses/${b.analysisId}`, { 'x-claim-token': a.claimToken })).statusCode).toBe(403);
    expect((await c.get('/api/analyses/00000000-0000-0000-0000-000000000000', { 'x-claim-token': 'x' })).statusCode).toBe(404);
  });

  it('rejects invalid URLs with 400', async () => {
    const h = await setup(kind);
    const res = await h.newClient().post('/api/analyses', { url: 'http://localhost:3000' });
    expect(res.statusCode).toBe(400);
    expect(res.json().error.code).toBe('INVALID_URL');
  });

  it('asks for a category when it cannot detect one, then resumes', async () => {
    const h = await setup(kind, { fetcher: fakeFetcher({ body: html(`<p>${'Welcome to our lovely little corner of the internet. '.repeat(10)}</p>`) }) });
    const c = h.newClient();
    const { analysisId, claimToken } = await h.create(c);
    const tok = { 'x-claim-token': claimToken };
    const parked = await h.waitFor(c, analysisId, (v) => v.needsCategory, claimToken);
    expect(parked.status).toBe('needs_category');

    expect((await c.post(`/api/analyses/${analysisId}/category`, { category: 'nope' }, tok)).statusCode).toBe(400);
    expect((await c.post(`/api/analyses/${analysisId}/category`, { category: 'travel' }, tok)).statusCode).toBe(200);
    const done = await h.waitFor(c, analysisId, (v) => v.status === 'done', claimToken);
    expect(done.category).toBe('travel');
    expect((await c.post(`/api/analyses/${analysisId}/category`, { category: 'travel' }, tok)).statusCode).toBe(409);
  });

  it('JS-rendered sites with a title ask for a category instead of failing, then continue', async () => {
    const h = await setup(kind, { fetcher: fakeFetcher({ body: html('<div id="root"></div>', '<script src="/app.js"></script>') }) });
    const c = h.newClient();
    const { analysisId, claimToken } = await h.create(c);
    const tok = { 'x-claim-token': claimToken };
    const parked = await h.waitFor(c, analysisId, (v) => v.needsCategory, claimToken);
    expect(parked.status).toBe('needs_category');
    expect((await c.post(`/api/analyses/${analysisId}/category`, { category: 'education' }, tok)).statusCode).toBe(200);
    const done = await h.waitFor(c, analysisId, (v) => v.status === 'done', claimToken);
    expect(done.category).toBe('education');
  });

  it('fails clearly for unreachable, bot-blocked and JS-only sites with nothing readable', async () => {
    for (const [page, code] of [
      [{ status: 500 }, 'UNREACHABLE'],
      [{ status: 403 }, 'BOT_BLOCKED'],
      [{ body: '<html><head><script src="/app.js"></script></head><body><div id="root"></div></body></html>' }, 'JS_ONLY'],
    ] as const) {
      const h = await setup(kind, { fetcher: fakeFetcher(page) });
      const c = h.newClient();
      const { analysisId, claimToken } = await h.create(c);
      const v = await h.waitFor(c, analysisId, (x) => x.status === 'failed', claimToken);
      expect(v.error?.code).toBe(code);
    }
  });

  it('analyses the final host when the site redirects to another domain', async () => {
    const h = await setup(kind, { fetcher: fakeFetcher({ finalUrl: 'https://new-brand.com/', body: TECH_PAGE }) });
    const c = h.newClient();
    const { analysisId, claimToken } = await h.create(c, 'old-brand.com');
    const v = await h.waitFor(c, analysisId, (x) => x.status === 'done', claimToken);
    expect(v.analysedDomain).toBe('new-brand.com');
    expect(v.redirectedFrom).toBe('old-brand.com');
  });

  it('serves a second analysis of the same domain from the 24h cache (no refetch)', async () => {
    let fetches = 0;
    const counting: SafeFetcher = async (url) => {
      fetches += 1;
      return fakeFetcher({ body: html(`<h1>Cloud software</h1><p>${TECH_TEXT}</p>`) })(url);
    };
    const h = await setup(kind, { fetcher: counting });
    const c = h.newClient();
    const a = await h.create(c, 'cached-site.com');
    await h.waitFor(c, a.analysisId, (v) => v.status === 'done', a.claimToken);
    const b = await h.create(c, 'cached-site.com');
    await h.waitFor(c, b.analysisId, (v) => v.status === 'done', b.claimToken);
    expect(fetches).toBe(1);

    const freshRes = await c.post('/api/analyses', { url: 'cached-site.com', fresh: true });
    expect(freshRes.statusCode).toBe(201);
    const freshBody = freshRes.json<{ analysisId: string; claimToken: string }>();
    await h.waitFor(c, freshBody.analysisId, (v) => v.status === 'done', freshBody.claimToken);
    expect(fetches).toBe(2);

    // Auto-purge removes rows that do not match the active discovery fingerprint scope.
    if (h.store.purgeStaleCache) {
      expect(await h.store.purgeStaleCache('new-fingerprint:openseo:none:2356:en')).toBeGreaterThanOrEqual(1);
      expect(await h.store.getCache('cached-site.com')).toBeNull();
    }
  });
});

describe.each(KINDS)('claim and tenant isolation [%s]', (kind) => {
  async function previewed() {
    const h = await setup(kind);
    const anon = h.newClient();
    const created = await h.create(anon, 'mysite.com');
    await h.waitFor(anon, created.analysisId, (v) => v.status === 'done', created.claimToken);
    return { h, anon, ...created };
  }

  it('claims an analysis: owner unlocks all targets, old token stops working', async () => {
    const { h, anon, analysisId, claimToken } = await previewed();
    expect((await anon.post(`/api/analyses/${analysisId}/claim`, { claimToken })).statusCode).toBe(401);

    const a = await h.signup('a@example.com');
    expect((await a.post(`/api/analyses/${analysisId}/claim`, { claimToken: 'wrong' })).statusCode).toBe(403);
    expect((await a.post(`/api/analyses/${analysisId}/claim`, { claimToken })).statusCode).toBe(200);
    // idempotent for the owner
    expect((await a.post(`/api/analyses/${analysisId}/claim`, { claimToken })).statusCode).toBe(200);

    expect((await anon.get(`/api/analyses/${analysisId}`, { 'x-claim-token': claimToken })).statusCode).toBe(403);

    const view = (await a.get(`/api/analyses/${analysisId}`)).json();
    expect(view.unlocked).toBe(true);
    expect(view.competitors.length + (view.lockedCount ?? 0)).toBe(view.totalFound);
    expect(view.totalFound).toBeGreaterThan(3);
    expect(JSON.stringify(view)).not.toMatch(/[a-z0-9._%+-]+@[a-z0-9.-]+/i);
  });

  it('free plan sees only FREE_SITE_LIMIT sites, the rest is locked and cannot be ordered', async () => {
    const h = await setup(kind, { config: { FREE_SITE_LIMIT: '4' } });
    const a = await h.signup('free@example.com');
    const created = await h.create(a, 'mysite.com');
    const view = await h.waitFor(a, created.analysisId, (v) => v.status === 'done');
    expect(view.competitors.length).toBe(4);
    expect(view.lockedCount).toBe(view.totalFound - 4);
    expect(view.lockedCount).toBeGreaterThan(0);
    const page = (await a.get(`/api/analyses/${created.analysisId}/targets?page=1`)).json();
    expect(page.total).toBe(4);
    expect(page.lockedCount).toBe(view.lockedCount);
  });

  it('after claim, hidden targets get their contacts looked up', async () => {
    const { h, analysisId, claimToken } = await previewed();
    const a = await h.signup('a@example.com');
    await a.post(`/api/analyses/${analysisId}/claim`, { claimToken });
    // Enrichment runs as a background job, so poll until nothing is pending.
    let stored = await h.store.get(analysisId);
    for (let i = 0; i < 200 && stored?.targets.some((t) => t.contactStatus === 'pending'); i++) {
      await new Promise((r) => setTimeout(r, 10));
      stored = await h.store.get(analysisId);
    }
    expect(stored?.targets.some((t) => t.contactStatus === 'pending')).toBe(false);
    expect(stored?.targets.some((t) => t.contactEmail !== null)).toBe(true);
  });

  it("user B can neither read nor claim user A's analysis", async () => {
    const { h, analysisId, claimToken } = await previewed();
    const a = await h.signup('a@example.com');
    await a.post(`/api/analyses/${analysisId}/claim`, { claimToken });
    const b = await h.signup('b@example.com');
    expect((await b.get(`/api/analyses/${analysisId}`)).statusCode).toBe(403);
    expect((await b.post(`/api/analyses/${analysisId}/claim`, { claimToken })).statusCode).toBe(403);
    expect((await b.post(`/api/analyses/${analysisId}/category`, { category: 'travel' })).statusCode).toBe(403);
    expect((await h.newClient().get(`/api/analyses/${analysisId}`)).statusCode).toBe(403);
  });

  it('rejects an expired claim token (403)', async () => {
    const { h, analysisId, claimToken } = await previewed();
    await h.expireClaim(analysisId);
    const a = await h.signup('late@example.com');
    expect((await a.post(`/api/analyses/${analysisId}/claim`, { claimToken })).statusCode).toBe(403);
  });

  it('is atomic: two users racing with the same token => exactly one wins', async () => {
    const { h, analysisId, claimToken } = await previewed();
    const [a, b] = await Promise.all([h.signup('r1@example.com'), h.signup('r2@example.com')]);
    const results = await Promise.all([
      a.post(`/api/analyses/${analysisId}/claim`, { claimToken }),
      b.post(`/api/analyses/${analysisId}/claim`, { claimToken }),
    ]);
    const codes = results.map((r) => r.statusCode).sort();
    expect(codes.filter((c) => c === 200)).toHaveLength(1);
    expect(codes.filter((c) => c === 403 || c === 409)).toHaveLength(1);
    const stored = await h.store.get(analysisId);
    expect(stored?.userId).not.toBeNull();
  });

  it('analyses created while logged in are owned immediately and unlocked', async () => {
    const h = await setup(kind);
    const u = await h.signup('logged@example.com');
    const { analysisId, claimToken } = await h.create(u, 'loggedsite.com');
    expect(claimToken).toBeTruthy();
    const view = await h.waitFor(u, analysisId, (v) => v.status === 'done');
    expect(view.unlocked).toBe(true);
    expect(view.competitors.length + (view.lockedCount ?? 0)).toBe(view.totalFound);
    const stored = await h.store.get(analysisId);
    expect(stored?.claimTokenHash).toBeNull();
  });
});

describe.each(KINDS)('limits [%s]', (kind) => {
  it('anonymous analyses are limited per IP per hour (429 + Retry-After)', async () => {
    const h = await setup(kind, { config: { ANALYSES_PER_HOUR: '2' } });
    const c = h.newClient();
    expect((await h.create(c)).status).toBe(201);
    expect((await h.create(c)).status).toBe(201);
    const third = await c.post('/api/analyses', { url: 'mysite.com' });
    expect(third.statusCode).toBe(429);
    expect(third.json().error.code).toBe('RATE_LIMITED');
    expect(Number(third.headers['retry-after'])).toBeGreaterThan(0);
  });

  it('logged-in users are limited per day instead', async () => {
    const h = await setup(kind, { config: { ANALYSES_PER_HOUR: '1', LOGGED_IN_ANALYSES_PER_DAY: '2' } });
    const u = await h.signup('busy@example.com');
    expect((await h.create(u, 'one.com')).status).toBe(201);
    expect((await h.create(u, 'two.com')).status).toBe(201);
    const third = await u.post('/api/analyses', { url: 'three.com' });
    expect(third.statusCode).toBe(429);
    expect(third.json().error.code).toBe('DAILY_LIMIT');
  });

  it('global provider spend limit returns 429 once reached', async () => {
    const h = await setup(kind, { config: { GLOBAL_DAILY_SPEND_LIMIT: '1.5' } });
    const c = h.newClient();
    const first = await h.create(c, 'first.com');
    expect(first.status).toBe(201);
    await h.waitFor(c, first.analysisId, (v) => v.status === 'done', first.claimToken);
    expect(await h.spend.today()).toBeGreaterThanOrEqual(1.5);
    const second = await c.post('/api/analyses', { url: 'second.com' });
    expect(second.statusCode).toBe(429);
    expect(second.json().error.code).toBe('SPEND_LIMIT');
  });
});

describe.each(KINDS)('retention [%s]', (kind) => {
  it('purges unclaimed anonymous analyses older than 7 days but keeps claimed and recent ones', async () => {
    const h = await setup(kind);
    const anon = h.newClient();
    const old = await h.create(anon, 'old.com');
    const recent = await h.create(anon, 'recent.com');
    const claimed = await h.create(anon, 'claimed.com');
    for (const x of [old, recent, claimed]) await h.waitFor(anon, x.analysisId, (v) => v.status === 'done', x.claimToken);

    const u = await h.signup('keeper@example.com');
    expect((await u.post(`/api/analyses/${claimed.analysisId}/claim`, { claimToken: claimed.claimToken })).statusCode).toBe(200);
    await h.ageAnalysis(old.analysisId, 8);
    await h.ageAnalysis(claimed.analysisId, 30);

    const result = await h.store.purgeExpired();
    expect(result.analyses).toBe(1);
    expect(await h.store.get(old.analysisId)).toBeNull();
    expect(await h.store.get(recent.analysisId)).not.toBeNull();
    expect(await h.store.get(claimed.analysisId)).not.toBeNull();
  });
});

describe('readiness', () => {
  it('reports dependency health (503 when a probe fails)', async () => {
    const ok = await setup('memory', { deps: { readiness: { db: async () => undefined } } });
    expect((await ok.newClient().get('/api/ready')).statusCode).toBe(200);
    const bad = await setup('memory', {
      deps: {
        readiness: {
          db: async () => {
            throw new Error('down');
          },
        },
      },
    });
    const res = await bad.newClient().get('/api/ready');
    expect(res.statusCode).toBe(503);
    expect(res.json()).toMatchObject({ ready: false, checks: { db: 'fail' } });
  });
});

import type { SafeFetcher } from '@linktuno/net';
import type { DomainView, ProfileView } from '@linktuno/shared-types';
import { describe, expect, it } from 'vitest';
import { postgresAvailable, setup, type BackendKind } from './testing/harness';

const KINDS: BackendKind[] = postgresAvailable() ? ['memory', 'postgres'] : ['memory'];

/** Serves a configurable "website" for any host the verifier asks about. */
function siteFetcher(site: { meta?: string; file?: string; down?: boolean }): SafeFetcher {
  return async (url) => {
    if (site.down) throw new Error('unreachable');
    const isFile = url.includes('/.well-known/linktuno-verify.txt');
    const body = isFile ? (site.file ?? '') : `<html><head>${site.meta ?? ''}</head><body>hi</body></html>`;
    return {
      status: isFile && site.file === undefined ? 404 : 200,
      headers: { 'content-type': isFile ? 'text/plain' : 'text/html' },
      body: Buffer.from(body),
      text: () => body,
      finalUrl: url,
      redirects: 0,
    };
  };
}

describe.each(KINDS)('profile [%s]', (kind) => {
  it('requires login, validates, and reports completeness', async () => {
    const h = await setup(kind);
    expect((await h.newClient().get('/api/me')).statusCode).toBe(401);
    const u = await h.signup('p@example.com');

    const empty = (await u.get('/api/me')).json() as ProfileView;
    expect(empty).toMatchObject({ email: 'p@example.com', senderName: null, profileComplete: false });

    expect((await u.patch('/api/me', { senderName: 'Asha\nBcc: x@evil.com' })).statusCode).toBe(400);
    expect((await u.patch('/api/me', { senderName: 'A'.repeat(81) })).statusCode).toBe(400);
    expect((await u.patch('/api/me', { email: 'x@y.com' })).statusCode).toBe(400); // strict: no mass-assignment

    const half = (await u.patch('/api/me', { senderName: '  Asha Rao ' })).json() as ProfileView;
    expect(half).toMatchObject({ senderName: 'Asha Rao', profileComplete: false });
    const full = (await u.patch('/api/me', { senderAddress: '12 MG Road, Pune 411001, India' })).json() as ProfileView;
    expect(full.profileComplete).toBe(true);
    expect(((await u.get('/api/me')).json() as ProfileView).senderName).toBe('Asha Rao');
  });

  it('profiles are per user and CSRF-protected', async () => {
    const h = await setup(kind);
    const a = await h.signup('a@example.com');
    const b = await h.signup('b@example.com');
    await a.patch('/api/me', { senderName: 'Alice' });
    expect(((await b.get('/api/me')).json() as ProfileView).senderName).toBeNull();
    const evil = await a.request('PATCH', '/api/me', { payload: { senderName: 'X' }, headers: { origin: 'https://evil.example' } });
    expect(evil.statusCode).toBe(403);
  });
});

type Site = { meta?: string; file?: string; down?: boolean };

describe.each(KINDS)('domains [%s]', (kind) => {
  async function world(site: Site = {}) {
    const h = await setup(kind, { fetcher: siteFetcher(site) });
    // siteFetcher reads the object lazily, so tests can change `site` after learning the token.
    return { h, site };
  }
  const add = (c: { post: (u: string, b: unknown) => Promise<{ statusCode: number; json: () => unknown }> }, domain = 'mysite.com') =>
    c.post('/api/domains', { domain });
  const verify = (c: { post: (u: string, b: unknown) => Promise<{ statusCode: number; json: () => unknown }> }, id: string) =>
    c.post(`/api/domains/${id}/verify`, {});

  it('adds idempotently and normalises input', async () => {
    const { h } = await world();
    const u = await h.signup('d@example.com');
    const first = await add(u, 'https://WWW.MySite.com/about');
    expect(first.statusCode).toBe(201);
    const d1 = first.json() as DomainView;
    expect(d1).toMatchObject({ domain: 'mysite.com', verified: false });
    expect(d1.verifyToken).toMatch(/^[0-9a-f]{48}$/);
    expect(d1.methods.metaTag).toContain(d1.verifyToken);

    const again = (await add(u, 'mysite.com')).json() as DomainView;
    expect(again.id).toBe(d1.id);
    expect(again.verifyToken).toBe(d1.verifyToken);
    expect(((await u.get('/api/domains')).json() as { domains: DomainView[] }).domains).toHaveLength(1);
    expect((await add(u, 'http://127.0.0.1')).statusCode).toBe(400);
    expect((await add(h.newClient(), 'x.com')).statusCode).toBe(401);
  });

  it('verifies via meta tag, then via well-known file; fails without the token', async () => {
    const { h, site } = await world();
    const u = await h.signup('m@example.com');
    const d = (await add(u)).json() as DomainView;

    const miss = await verify(u, d.id);
    expect(miss.statusCode).toBe(422);
    expect(miss.json()).toMatchObject({ error: { code: 'TOKEN_NOT_FOUND' } });

    site.meta = `<meta name="linktuno-verify" content="wrong">`;
    expect((await verify(u, d.id)).statusCode).toBe(422);

    site.meta = `<meta name="linktuno-verify" content="${d.verifyToken}">`;
    const ok = await verify(u, d.id);
    expect(ok.statusCode).toBe(200);
    expect((ok.json() as { domain: DomainView }).domain.verified).toBe(true);

    // file method on a second domain
    const d2 = (await add(u, 'other.org')).json() as DomainView;
    site.meta = undefined;
    site.file = d2.verifyToken;
    expect((await verify(u, d2.id)).statusCode).toBe(200);
  });

  it('unreachable sites are inconclusive: 422 UNREACHABLE and an existing verification is kept', async () => {
    const { h, site } = await world();
    const u = await h.signup('u@example.com');
    const d = (await add(u)).json() as DomainView;
    site.file = d.verifyToken;
    expect((await verify(u, d.id)).statusCode).toBe(200);

    site.down = true;
    const r = await verify(u, d.id);
    expect(r.statusCode).toBe(422);
    expect(r.json()).toMatchObject({ error: { code: 'UNREACHABLE' } });
    expect(((await u.get('/api/domains')).json() as { domains: DomainView[] }).domains[0]?.verified).toBe(true);

    // token removed from a reachable site => verification is withdrawn
    site.down = false;
    site.file = undefined;
    expect((await verify(u, d.id)).statusCode).toBe(422);
    expect(((await u.get('/api/domains')).json() as { domains: DomainView[] }).domains[0]?.verified).toBe(false);
  });

  it('authorisation: other users cannot verify your domain; a verified domain cannot be claimed by someone else', async () => {
    const { h, site } = await world();
    const a = await h.signup('a@example.com');
    const b = await h.signup('b@example.com');
    const da = (await add(a)).json() as DomainView;

    expect((await verify(b, da.id)).statusCode).toBe(403);
    expect((await verify(b, '00000000-0000-4000-8000-000000000000')).statusCode).toBe(403);
    expect(((await b.get('/api/domains')).json() as { domains: DomainView[] }).domains).toEqual([]);

    // B can register the same (still unverified) domain with its own token...
    const db = (await add(b)).json() as DomainView;
    expect(db.verifyToken).not.toBe(da.verifyToken);
    // ...but once A verifies, B is locked out.
    site.file = da.verifyToken;
    expect((await verify(a, da.id)).statusCode).toBe(200);
    expect((await add(b)).statusCode).toBe(409);
    expect((await verify(b, db.id)).statusCode).toBe(409);
  });

  it('rate-limits verification attempts per user', async () => {
    const { h } = await world();
    const u = await h.signup('r@example.com');
    const d = (await add(u)).json() as DomainView;
    let last = 0;
    for (let i = 0; i < 11; i++) last = (await verify(u, d.id)).statusCode;
    expect(last).toBe(429);
  });
});

describe.each(KINDS)('GET /api/analyses/:id/targets [%s]', (kind) => {
  it('is owner-only, paginated at 20, and never exposes emails', async () => {
    const h = await setup(kind, { config: { FREE_SITE_LIMIT: '1000' } });
    const owner = await h.signup('o@example.com');
    const { analysisId } = await h.create(owner, 'mysite.com');
    await h.waitFor(owner, analysisId, (v) => v.status === 'done');

    const p1 = await owner.get(`/api/analyses/${analysisId}/targets`);
    expect(p1.statusCode).toBe(200);
    const page1 = p1.json() as { items: Array<Record<string, unknown>>; page: number; total: number; totalPages: number; selectable: number };
    expect(page1.items).toHaveLength(20);
    expect(page1).toMatchObject({ page: 1, total: 40, totalPages: 2 });
    expect(page1.selectable).toBeGreaterThan(0);
    expect(p1.body).not.toMatch(/[a-z0-9._%+-]+@[a-z0-9.-]+/i);
    expect(page1.items[0]).toHaveProperty('contactStatus');
    expect(page1.items[0]).toHaveProperty('contactMask');
    expect(page1.items[0]).toHaveProperty('siteType');

    const page2 = (await owner.get(`/api/analyses/${analysisId}/targets?page=2`)).json() as { items: Array<{ id: string }> };
    expect(page2.items).toHaveLength(20);
    expect(new Set([...page1.items, ...page2.items].map((t) => t['id'] ?? (t as { id: string }).id)).size).toBe(40);
    expect(((await owner.get(`/api/analyses/${analysisId}/targets?page=3`)).json() as { items: unknown[] }).items).toEqual([]);
    expect((await owner.get(`/api/analyses/${analysisId}/targets?page=0`)).statusCode).toBe(400);
    expect((await owner.get(`/api/analyses/${analysisId}/targets?page=abc`)).statusCode).toBe(400);
  });

  it('401 anonymous, 403 other user, 403 claim-token holder, 404 unknown', async () => {
    const h = await setup(kind);
    const anon = h.newClient();
    const { analysisId, claimToken } = await h.create(anon, 'mysite.com');
    await h.waitFor(anon, analysisId, (v) => v.status === 'done', claimToken);

    expect((await anon.get(`/api/analyses/${analysisId}/targets`)).statusCode).toBe(401);
    const other = await h.signup('x@example.com');
    expect((await other.get(`/api/analyses/${analysisId}/targets`)).statusCode).toBe(403);
    expect((await other.get(`/api/analyses/${analysisId}/targets`, { 'x-claim-token': claimToken })).statusCode).toBe(403);
    expect((await other.get('/api/analyses/00000000-0000-4000-8000-000000000000/targets')).statusCode).toBe(404);
  });
});

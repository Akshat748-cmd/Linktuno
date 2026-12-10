import type { SafeFetcher } from '@linktuno/net';
import type { CampaignView, CreateCampaignResponse, DomainView, TargetsPage } from '@linktuno/shared-types';
import { describe, expect, it } from 'vitest';
import { Client, postgresAvailable, setup, TECH_PAGE, type BackendKind, type Harness } from './testing/harness';

const KINDS: BackendKind[] = postgresAvailable() ? ['memory', 'postgres'] : ['memory'];

interface Site {
  token?: string;
  down?: boolean;
}

/** Serves the tech page for analysis, and the verification file for the domain check. */
function siteFetcher(site: Site): SafeFetcher {
  return async (url) => {
    if (site.down) throw new Error('unreachable');
    const isFile = url.includes('/.well-known/linktuno-verify.txt');
    const body = isFile ? (site.token ?? '') : TECH_PAGE;
    return {
      status: isFile && !site.token ? 404 : 200,
      headers: { 'content-type': isFile ? 'text/plain' : 'text/html' },
      body: Buffer.from(body),
      text: () => body,
      finalUrl: url,
      redirects: 0,
    };
  };
}

const GOOD = { subject: 'Guest post for {{target_domain}}', body: 'Hi, I run {{user_site}}. I can offer {{price}} {{currency}}.\n\n{{exchange_links}}\n\nThanks, {{sender_name}}' };

interface Ready {
  h: Harness;
  site: Site;
  user: Client;
  analysisId: string;
  targets: TargetsPage['items'];
  domain: DomainView;
}

/** A user who can send: verified email, full profile, verified analysed domain, finished analysis. */
async function readyUser(kind: BackendKind, email = 'ready@example.com'): Promise<Ready> {
  const site: Site = {};
  const h = await setup(kind, { fetcher: siteFetcher(site) });
  const user = await h.signup(email);
  await h.verifyEmail(user, email);
  await user.patch('/api/me', { senderName: 'Asha Rao', senderAddress: '12 MG Road, Pune 411001, India' });
  const { analysisId } = await h.create(user, 'mysite.com');
  await h.waitFor(user, analysisId, (v) => v.status === 'done');
  const domain = (await user.post('/api/domains', { domain: 'mysite.com' })).json() as DomainView;
  site.token = domain.verifyToken;
  expect((await user.post(`/api/domains/${domain.id}/verify`, {})).statusCode).toBe(200);
  const p1 = (await user.get(`/api/analyses/${analysisId}/targets`)).json() as TargetsPage;
  return { h, site, user, analysisId, targets: p1.items, domain };
}

const withContact = (r: Ready, n: number) => r.targets.filter((t) => t.contactAvailable).slice(0, n);

function payload(r: Ready, over: Record<string, unknown> = {}) {
  const picked = withContact(r, 2);
  return {
    analysisId: r.analysisId,
    currency: 'INR',
    targets: picked.map((t) => ({ targetId: t.id, price: '100' })),
    categoryDefaults: {},
    ...GOOD,
    linkExchange: { enabled: false, urls: [] },
    ...over,
  };
}

describe.each(KINDS)('POST /api/campaigns [%s]', (kind) => {
  it('creates a draft with a rendered sample, totals and quota', async () => {
    const r = await readyUser(kind);
    const res = await r.user.post('/api/campaigns', payload(r));
    expect(res.statusCode).toBe(201);
    const body = res.json() as CreateCampaignResponse;
    expect(body.campaign).toMatchObject({ status: 'draft', currency: 'INR', totalOfferedMinor: 20_000 });
    expect(body.campaign.targets).toHaveLength(2);
    expect(body.campaign.counts).toEqual({ queued: 2 });
    expect(body.quota).toEqual({ cap: 50, remaining: 50 });
    expect(body.sample.subject).toMatch(/^Guest post for /);
    expect(body.sample.text).toContain('I run https://mysite.com');
    expect(body.sample.text).toContain('100.00 INR');
    expect(body.sample.text).toContain('Sent by Asha Rao');
    expect(body.sample.text).toMatch(/Unsubscribe and never be contacted again: http:\/\/localhost:3000\/u\//);
    expect(res.body).not.toMatch(/editor@/); // no recipient emails in any payload

    const again = (await r.user.get(`/api/campaigns/${body.campaign.id}`)).json() as CampaignView;
    expect(again.id).toBe(body.campaign.id);
    expect(again.targets.map((t) => t.domain).sort()).toEqual(body.campaign.targets.map((t) => t.domain).sort());
  });

  it('uses category defaults for targets without their own price and requires one', async () => {
    const r = await readyUser(kind);
    const picked = withContact(r, 2);
    const noPrice = { targets: picked.map((t) => ({ targetId: t.id })) };
    const missing = await r.user.post('/api/campaigns', payload(r, noPrice));
    expect(missing.statusCode).toBe(422);
    expect(missing.json()).toMatchObject({ error: { code: 'PRICE_MISSING' } });

    const category = picked[0]?.category as string;
    const ok = await r.user.post('/api/campaigns', payload(r, { ...noPrice, categoryDefaults: { [category]: '75.5' } }));
    expect(ok.statusCode).toBe(201);
    expect((ok.json() as CreateCampaignResponse).campaign.targets[0]?.priceMinor).toBe(7550);
  });

  it('rejects invalid and out-of-range prices', async () => {
    const r = await readyUser(kind);
    const [t] = withContact(r, 1);
    for (const price of ['abc', '-5', '1.234', '1000000.01']) {
      const res = await r.user.post('/api/campaigns', payload(r, { targets: [{ targetId: t?.id, price }] }));
      expect(res.statusCode, price).toBe(422);
      expect(res.json()).toMatchObject({ error: { code: 'PRICE_INVALID' } });
    }
    const zero = await r.user.post('/api/campaigns', payload(r, { targets: [{ targetId: t?.id, price: '0' }] }));
    expect(zero.statusCode).toBe(201);
  });

  it('validates the template (subject/body limits, unknown fields, link cap)', async () => {
    const r = await readyUser(kind);
    const bad = async (over: Record<string, unknown>) => {
      const res = await r.user.post('/api/campaigns', payload(r, over));
      expect(res.statusCode).toBe(422);
      expect(res.json()).toMatchObject({ error: { code: 'TEMPLATE_INVALID' } });
    };
    await bad({ subject: '   ' });
    await bad({ subject: 'x'.repeat(151) });
    await bad({ body: 'Hi {{not_a_field}}' });
    await bad({ body: 'a https://a.com b https://b.com c https://c.com d https://d.com' });
    await bad({ body: 'y'.repeat(3001) });
  });

  it('enforces the gates in order: email verified, profile, domain', async () => {
    const site: Site = {};
    const h = await setup(kind, { fetcher: siteFetcher(site) });
    const u = await h.signup('gate@example.com');
    const { analysisId } = await h.create(u, 'mysite.com');
    await h.waitFor(u, analysisId, (v) => v.status === 'done');
    const page = (await u.get(`/api/analyses/${analysisId}/targets`)).json() as TargetsPage;
    const t = page.items.find((x) => x.contactAvailable);
    const body = { analysisId, currency: 'INR', targets: [{ targetId: t?.id, price: '10' }], ...GOOD };
    const code = async () => ((await u.post('/api/campaigns', body)).json() as { error: { code: string } }).error.code;

    expect(await code()).toBe('EMAIL_NOT_VERIFIED');
    await h.verifyEmail(u, 'gate@example.com');
    expect(await code()).toBe('PROFILE_INCOMPLETE');
    await u.patch('/api/me', { senderName: 'Gate', senderAddress: 'Somewhere 1' });
    expect(await code()).toBe('DOMAIN_NOT_VERIFIED');
    const d = (await u.post('/api/domains', { domain: 'mysite.com' })).json() as DomainView;
    expect(await code()).toBe('DOMAIN_NOT_VERIFIED'); // registered but not verified
    site.token = d.verifyToken;
    await u.post(`/api/domains/${d.id}/verify`, {});
    expect((await u.post('/api/campaigns', body)).statusCode).toBe(201);
  });

  it('authorisation: not your analysis, targets from another analysis, anonymous', async () => {
    const r = await readyUser(kind);
    expect((await r.h.newClient().post('/api/campaigns', payload(r))).statusCode).toBe(401);

    const other = await r.h.signup('other@example.com');
    expect((await other.post('/api/campaigns', payload(r))).statusCode).toBe(403);

    // my own second analysis, but a target id taken from the first one
    const second = await r.h.create(r.user, 'mysite.com');
    await r.h.waitFor(r.user, second.analysisId, (v) => v.status === 'done');
    const secondTargets = ((await r.user.get(`/api/analyses/${second.analysisId}/targets`)).json() as TargetsPage).items;
    const foreign = secondTargets.find((t) => t.contactAvailable);
    const res = await r.user.post('/api/campaigns', payload(r, { targets: [{ targetId: foreign?.id, price: '5' }] }));
    expect([403, 422]).toContain(res.statusCode);
    expect(res.json()).toMatchObject({ error: { code: expect.stringMatching(/FORBIDDEN_TARGET|NO_CONTACT/) } });

    expect((await r.user.post('/api/campaigns', payload(r, { targets: [{ targetId: '00000000-0000-4000-8000-000000000000', price: '5' }] }))).statusCode).toBe(403);
    expect((await r.user.post('/api/campaigns', payload(r, { analysisId: '00000000-0000-4000-8000-000000000000' }))).statusCode).toBe(404);
  });

  it('rejects sites without a contact and repeated targets', async () => {
    const r = await readyUser(kind);
    const none = r.targets.find((t) => !t.contactAvailable);
    if (none) {
      const res = await r.user.post('/api/campaigns', payload(r, { targets: [{ targetId: none.id, price: '5' }] }));
      expect(res.statusCode).toBe(422);
      expect(res.json()).toMatchObject({ error: { code: 'NO_CONTACT' } });
    }
    const [t] = withContact(r, 1);
    expect((await r.user.post('/api/campaigns', payload(r, { targets: [{ targetId: t?.id, price: '5' }, { targetId: t?.id, price: '6' }] }))).statusCode).toBe(400);
    expect((await r.user.post('/api/campaigns', payload(r, { targets: [] }))).statusCode).toBe(400);
  });

  it('link exchange: only URLs on a verified domain, at most 3, required when enabled', async () => {
    const r = await readyUser(kind);
    const ex = (urls: string[], enabled = true) => r.user.post('/api/campaigns', payload(r, { linkExchange: { enabled, urls } }));
    expect((await ex([])).statusCode).toBe(422);
    expect((await ex(['https://evil.example/page'])).statusCode).toBe(422);
    expect((await ex(['https://mysite.com.evil.example/'])).statusCode).toBe(422);
    expect((await ex(['https://a.mysite.com/1', 'https://mysite.com/2', 'mysite.com/3', 'https://mysite.com/4'])).statusCode).toBe(422);

    const ok = await ex(['https://www.mysite.com/blog', 'mysite.com/tools']);
    expect(ok.statusCode).toBe(201);
    const c = (ok.json() as CreateCampaignResponse).campaign;
    expect(c.linkExchange).toEqual({ enabled: true, urls: ['https://www.mysite.com/blog', 'https://mysite.com/tools'] });
    expect((ok.json() as CreateCampaignResponse).sample.text).toContain('- https://mysite.com/tools');

    // off => URLs are ignored, not stored
    const off = (await ex(['https://evil.example/x'], false)).json() as CreateCampaignResponse;
    expect(off.campaign.linkExchange).toEqual({ enabled: false, urls: [] });
  });

  it('re-verifies a stale (>30 day) domain before creating and blocks when the tag is gone', async () => {
    const r = await readyUser(kind);
    if (r.h.db) await r.h.db.pool.query("update user_domains set verified_at = now() - interval '31 days'");
    else return; // staleness needs a time-travel hook that only exists for the Postgres store
    expect((await r.user.post('/api/campaigns', payload(r))).statusCode).toBe(201); // token still present -> re-verified
    await r.h.db.pool.query("update user_domains set verified_at = now() - interval '31 days'");
    r.site.token = undefined;
    const res = await r.user.post('/api/campaigns', payload(r));
    expect(res.statusCode).toBe(403);
    expect(res.json()).toMatchObject({ error: { code: 'DOMAIN_NOT_VERIFIED' } });
  });

  it("campaigns are private: another user gets 403, anonymous 401, unknown 404", async () => {
    const r = await readyUser(kind);
    const id = ((await r.user.post('/api/campaigns', payload(r))).json() as CreateCampaignResponse).campaign.id;
    const other = await r.h.signup('nosy@example.com');
    expect((await other.get(`/api/campaigns/${id}`)).statusCode).toBe(403);
    expect((await r.h.newClient().get(`/api/campaigns/${id}`)).statusCode).toBe(401);
    expect((await r.user.get('/api/campaigns/00000000-0000-4000-8000-000000000000')).statusCode).toBe(404);
  });
});

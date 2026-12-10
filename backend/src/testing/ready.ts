import type { SafeFetcher } from '@linktuno/net';
import type { DomainView, TargetsPage } from '@linktuno/shared-types';
import { expect } from 'vitest';
import { setup, TECH_PAGE, type BackendKind, type Client, type Harness, type SetupOptions } from './harness';

export interface Site {
  /** host (without www) -> verification token currently published on that site */
  tokens: Record<string, string>;
  down?: boolean;
}

/** Serves the tech page for analysis and, per host, whatever verification token the test published. */
export function siteFetcher(site: Site): SafeFetcher {
  return async (url) => {
    if (site.down) throw new Error('unreachable');
    const u = new URL(url);
    const host = u.hostname.replace(/^www\./, '');
    const isFile = u.pathname === '/.well-known/linktuno-verify.txt';
    const token = site.tokens[host];
    const body = isFile ? (token ?? '') : TECH_PAGE;
    return {
      status: isFile && !token ? 404 : 200,
      headers: { 'content-type': isFile ? 'text/plain' : 'text/html' },
      body: Buffer.from(body),
      text: () => body,
      finalUrl: url,
      redirects: 0,
    };
  };
}

export const GOOD_TEMPLATE = {
  subject: 'Guest post for {{target_domain}}',
  body: 'Hi, I run {{user_site}}. I can offer {{price}} {{currency}}.\n\n{{exchange_links}}\n\nThanks, {{sender_name}}',
};

export interface Ready {
  h: Harness;
  site: Site;
  user: Client;
  email: string;
  domain: string;
  analysisId: string;
  /** ids of targets that have a contact email, in list order */
  contactIds: string[];
}

/** Adds a user who can send: verified email, full profile, verified domain, finished analysis. */
export async function addReadyUser(h: Harness, site: Site, email: string, domain = 'mysite.com'): Promise<Ready> {
  const user = await h.signup(email);
  await h.verifyEmail(user, email);
  await user.patch('/api/me', { senderName: 'Asha Rao', senderAddress: '12 MG Road, Pune 411001, India' });
  const { analysisId } = await h.create(user, domain);
  await h.waitFor(user, analysisId, (v) => v.status === 'done');
  const d = (await user.post('/api/domains', { domain })).json() as DomainView;
  site.tokens[domain] = d.verifyToken;
  expect((await user.post(`/api/domains/${d.id}/verify`, {})).statusCode).toBe(200);
  const stored = await h.store.get(analysisId);
  const contactIds = (stored?.targets ?? []).filter((t) => t.contactEmail).map((t) => t.id);
  return { h, site, user, email, domain, analysisId, contactIds };
}

export async function readyWorld(kind: BackendKind, opts: SetupOptions = {}, email = 'ready@example.com'): Promise<Ready> {
  const site: Site = { tokens: {} };
  const h = await setup(kind, { fetcher: siteFetcher(site), ...opts });
  return addReadyUser(h, site, email);
}

export function campaignBody(r: Ready, ids: string[], over: Record<string, unknown> = {}) {
  return {
    analysisId: r.analysisId,
    currency: 'INR',
    targets: ids.map((id) => ({ targetId: id, price: '100' })),
    categoryDefaults: {},
    ...GOOD_TEMPLATE,
    linkExchange: { enabled: false, urls: [] },
    ...over,
  };
}

export async function createCampaign(r: Ready, ids: string[], over: Record<string, unknown> = {}) {
  const res = await r.user.post('/api/campaigns', campaignBody(r, ids, over));
  expect(res.statusCode, res.body).toBe(201);
  return (res.json() as { campaign: { id: string } }).campaign.id;
}

export async function firstPage(r: Ready): Promise<TargetsPage> {
  return (await r.user.get(`/api/analyses/${r.analysisId}/targets`)).json() as TargetsPage;
}

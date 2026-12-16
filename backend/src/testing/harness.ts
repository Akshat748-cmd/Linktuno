import { setTxtResolver } from '../domains/dns';
import type { SafeFetcher } from '@linktuno/net';
import type { AnalysisView } from '@linktuno/shared-types';
import { createDb, type DbHandle } from '@linktuno/db';
import { afterEach, inject } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp, type AppDeps } from '../app';
import { loadConfig, type Config } from '../config';
import { InlineSendDispatcher } from '../campaigns/inline-dispatcher';
import { SendPipeline } from '../campaigns/send-pipeline';
import { createProviders, MockEmailProvider, type Providers } from '@linktuno/providers';
import { createEmailProvider } from '../infra/email-provider';
import { createCipher } from '../infra/keys';
import { MemoryLimiter, RedisLimiter, type Limiter } from '../infra/limiter';
import { extractFirstUrl, MemoryMailer } from '../infra/mailer';
import { createRedis } from '../infra/redis';
import { MemorySpendTracker, RedisSpendTracker, type SpendTracker } from '../infra/spend';
import { InMemoryAnalysisStore, type AnalysisStore } from '../store';
import { InMemoryAccountStore, type AccountStore } from '../account-store';
import { InMemoryCampaignStore, type CampaignStore } from '../campaign-store';
import { PgCampaignStore } from '../stores/pg-campaign-store';
import { PgAccountStore } from '../stores/pg-account-store';
import { PgAnalysisStore } from '../stores/pg-analysis-store';

export type BackendKind = 'memory' | 'postgres';
export const ORIGIN = 'http://localhost:3000';

export function testConfig(over: Record<string, string> = {}): Config {
  return loadConfig({ NODE_ENV: 'test', STEP_DELAY_MS: '0', ANALYSES_PER_HOUR: '100', ...over } as NodeJS.ProcessEnv);
}

export function html(body: string, extra = ''): string {
  return `<html><head><title>Cloud API Platform</title>${extra}</head><body>${body}</body></html>`;
}
export const TECH_TEXT =
  'Our SaaS platform gives developers a simple API for cloud software. Build your startup app with our developer tools, API keys and cloud hosting. '.repeat(3);
export const TECH_PAGE = html(`<h1>Cloud software for developers</h1><p>${TECH_TEXT}</p>`);

export function fakeFetcher(page: { status?: number; body?: string; finalUrl?: string }): SafeFetcher {
  return async (url) => ({
    status: page.status ?? 200,
    headers: { 'content-type': 'text/html' },
    body: Buffer.from(page.body ?? ''),
    text: () => page.body ?? '',
    finalUrl: page.finalUrl ?? url,
    redirects: 0,
  });
}

/** Cookie-jar HTTP client over fastify.inject. Sends a same-origin Origin header like a browser would. */
export class Client {
  private jar = new Map<string, string>();
  constructor(
    private readonly app: FastifyInstance,
    private readonly origin: string | null = ORIGIN,
  ) {}

  private cookieHeader(): string | undefined {
    if (this.jar.size === 0) return undefined;
    return [...this.jar].map(([k, v]) => `${k}=${v}`).join('; ');
  }

  private absorb(setCookie: string | string[] | undefined) {
    const list = Array.isArray(setCookie) ? setCookie : setCookie ? [setCookie] : [];
    for (const raw of list) {
      const [pair, ...attrs] = raw.split(';');
      const eq = (pair ?? '').indexOf('=');
      if (eq < 0) continue;
      const name = (pair as string).slice(0, eq).trim();
      const value = (pair as string).slice(eq + 1).trim();
      const expired = attrs.some((a) => /^\s*max-age=0\s*$/i.test(a)) || value === '';
      if (expired) this.jar.delete(name);
      else this.jar.set(name, value);
    }
  }

  async request(method: 'GET' | 'POST' | 'PATCH', url: string, opts: { payload?: unknown; headers?: Record<string, string>; noOrigin?: boolean } = {}) {
    const headers: Record<string, string> = { ...(opts.headers ?? {}) };
    const cookie = this.cookieHeader();
    if (cookie) headers['cookie'] = cookie;
    if (this.origin && !opts.noOrigin && headers['origin'] === undefined) headers['origin'] = this.origin;
    const res = await this.app.inject({ method, url, headers, ...(opts.payload !== undefined ? { payload: opts.payload as object } : {}) });
    this.absorb(res.headers['set-cookie']);
    return res;
  }
  get(url: string, headers?: Record<string, string>) {
    return this.request('GET', url, headers ? { headers } : {});
  }
  patch(url: string, payload?: unknown, headers?: Record<string, string>) {
    return this.request('PATCH', url, { payload: payload ?? {}, ...(headers ? { headers } : {}) });
  }
  post(url: string, payload?: unknown, headers?: Record<string, string>) {
    return this.request('POST', url, { payload: payload ?? {}, ...(headers ? { headers } : {}) });
  }
  hasCookies() {
    return this.jar.size > 0;
  }
}

export interface Harness {
  kind: BackendKind;
  app: FastifyInstance;
  config: Config;
  mailer: MemoryMailer;
  store: AnalysisStore;
  accounts: AccountStore;
  campaigns: CampaignStore;
  providers: Providers;
  /** The mock email provider (records every message it was asked to send). */
  mail: MockEmailProvider;
  /** Resolves once every recipient handed to the inline sender has been processed. */
  sendIdle: () => Promise<void>;
  limiter: Limiter;
  spend: SpendTracker;
  db: DbHandle | null;
  newClient: () => Client;
  /** Test-only: make an unclaimed analysis' claim token expire. */
  expireClaim: (analysisId: string) => Promise<void>;
  /** Test-only: pretend an analysis was created `days` ago. */
  ageAnalysis: (analysisId: string, days: number) => Promise<void>;
  signup: (email: string, password?: string) => Promise<Client>;
  /** Follows the verification link from the latest mail sent to `email`. */
  verifyEmail: (client: Client, email: string) => Promise<void>;
  create: (client: Client | null, url?: string) => Promise<{ status: number; analysisId: string; claimToken: string }>;
  waitFor: (client: Client, id: string, pred: (v: AnalysisView) => boolean, token?: string) => Promise<AnalysisView>;
}

const closers: Array<() => Promise<void>> = [];
afterEach(async () => {
  while (closers.length) await closers.pop()?.();
});

export function postgresAvailable(): boolean {
  return inject('pgUrl') !== null;
}

export interface SetupOptions {
  fetcher?: SafeFetcher;
  config?: Record<string, string>;
  deps?: Partial<AppDeps>;
}

/** Builds a fully wired app on either in-memory stores or REAL Postgres (+ Redis when reachable). */
export async function setup(kind: BackendKind, opts: SetupOptions = {}): Promise<Harness> {
  setTxtResolver(null); // tests never query real DNS
  const config = testConfig(opts.config);
  const mailer = new MemoryMailer();

  let handle: DbHandle | null = null;
  let store: AnalysisStore = new InMemoryAnalysisStore();
  let accounts: AccountStore = new InMemoryAccountStore();
  let campaigns: CampaignStore = new InMemoryCampaignStore();
  if (kind === 'postgres') {
    const url = inject('pgUrl');
    if (!url) throw new Error('Postgres not available');
    handle = createDb(url, { max: 5 });
    await handle.pool.query(
      'truncate table users, analyses, domain_cache, rate_limits, verifications, outbox, email_events, suppression_list, publisher_catalog, publisher_payout_details, ledger_transactions, ledger_balances cascade',
    );
    accounts = new PgAccountStore(handle.db);
    campaigns = new PgCampaignStore(handle.db);
    store = new PgAnalysisStore({ db: handle.db, cipher: createCipher(config), hashSecret: config.HASH_SECRET });
  }

  let limiter: Limiter = new MemoryLimiter();
  let spend: SpendTracker = new MemorySpendTracker();
  const redisUrl = inject('redisUrl');
  let redis: ReturnType<typeof createRedis> | undefined;
  if (kind === 'postgres' && redisUrl) {
    redis = createRedis(redisUrl);
    await redis.flushdb();
    limiter = new RedisLimiter(redis);
    spend = new RedisSpendTracker(redis);
  }

  const providers = createProviders(config);
  const mail = providers.email as MockEmailProvider;
  const dispatcher = new InlineSendDispatcher(
    new SendPipeline({ campaigns, analyses: store, accounts, email: createEmailProvider(config, providers), config, log: { info: () => undefined, warn: () => undefined, error: () => undefined } }),
    { error: () => undefined },
  );

  const app = await buildApp({
    config,
    providers,
    dispatcher,
    mailer,
    store,
    accounts,
    campaigns,
    limiter,
    spend,
    fetcher: opts.fetcher ?? fakeFetcher({ body: TECH_PAGE }),
    ...(handle ? { db: handle.db } : {}),
    ...(redis ? { redis } : {}),
    ...opts.deps,
  });

  closers.push(async () => {
    await app.close();
    if (redis) {
      await redis.flushdb();
      redis.disconnect();
    }
    if (handle) await handle.close();
  });

  const newClient = () => new Client(app);

  const h: Harness = {
    kind,
    app,
    config,
    mailer,
    store,
    accounts,
    campaigns,
    providers,
    mail,
    sendIdle: () => dispatcher.idle(),
    limiter,
    spend,
    db: handle,
    newClient,
    async expireClaim(id) {
      if (handle) {
        await handle.pool.query("update analyses set claim_expires_at = now() - interval '1 minute' where id = $1", [id]);
      } else {
        const a = await store.get(id);
        if (a) a.claimExpiresAt = new Date(Date.now() - 60_000);
      }
    },
    async ageAnalysis(id, days) {
      if (handle) {
        await handle.pool.query('update analyses set created_at = now() - make_interval(days => $2) where id = $1', [id, days]);
      } else {
        const a = await store.get(id);
        if (a) a.createdAt = new Date(Date.now() - days * 86_400_000);
      }
    },
    async signup(email, password = 'password123') {
      const c = newClient();
      const res = await c.post('/api/auth/sign-up/email', { email, password, name: email.split('@')[0] });
      if (res.statusCode !== 200) throw new Error(`signup failed: ${res.statusCode} ${res.body}`);
      return c;
    },
    async verifyEmail(client, email) {
      const mail = [...mailer.outbox].reverse().find((m) => m.to === email && /verify-email/.test(m.text));
      const link = mail ? extractFirstUrl(mail.text) : null;
      if (!link) throw new Error('no verification mail found');
      const u = new URL(link);
      const res = await client.get(u.pathname + u.search);
      if (![200, 302].includes(res.statusCode)) throw new Error(`verify failed: ${res.statusCode}`);
    },
    async create(client, url = 'mysite.com') {
      const c = client ?? newClient();
      const res = await c.post('/api/analyses', { url });
      const body = res.json() as { analysisId?: string; claimToken?: string };
      return { status: res.statusCode, analysisId: body.analysisId ?? '', claimToken: body.claimToken ?? '' };
    },
    async waitFor(client, id, pred, token) {
      for (let i = 0; i < 200; i++) {
        const r = await client.get(`/api/analyses/${id}`, token ? { 'x-claim-token': token } : undefined);
        const v = r.json() as AnalysisView;
        if (r.statusCode === 200 && pred(v)) return v;
        await new Promise((res) => setTimeout(res, 10));
      }
      throw new Error('timed out waiting for analysis');
    },
  };
  return h;
}

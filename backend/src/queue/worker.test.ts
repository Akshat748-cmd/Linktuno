import { randomUUID } from 'node:crypto';
import type { SafeFetcher } from '@linktuno/net';
import { createProviders, type Providers } from '@linktuno/providers';
import { TargetsPage } from '@linktuno/shared-types';
import { inject, describe, expect, it } from 'vitest';
import { AnalysisPipeline } from '../analysis/runner';
import { relayOutbox } from '../outbox/relay';
import { SendPipeline } from '../campaigns/send-pipeline';
import { fakeFetcher, postgresAvailable, setup, TECH_PAGE, type Harness } from '../testing/harness';
import { addReadyUser, createCampaign, siteFetcher, type Site } from '../testing/ready';
import { QueueRunner } from './queue-runner';
import { createQueues, type Queues } from './queues';
import { recheckDomains, startWorkers, type RunningWorkers } from './worker';

const enabled = postgresAvailable() && inject('redisUrl') !== null;
const silent = { info: () => undefined, error: () => undefined, warn: () => undefined };

async function until<T>(fn: () => Promise<T | false | undefined | null>, ms = 8000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) throw new Error('timed out');
    await new Promise((r) => setTimeout(r, 25));
  }
}

interface World {
  h: Harness;
  queues: Queues;
  start: (providers?: Providers, fetcher?: SafeFetcher) => Promise<RunningWorkers>;
  close: () => Promise<void>;
}

/** Real API (QueueRunner) + real BullMQ worker(s) on real Redis/Postgres, with an isolated queue prefix. */
async function world(extra: { sendMode?: 'outbox'; fetcher?: SafeFetcher; inlineAnalysis?: boolean } = {}): Promise<World> {
  const queues = createQueues({ redisUrl: inject('redisUrl') as string, prefix: `lt-test-${randomUUID()}`, backoffMs: 20 });
  const h = await setup('postgres', { ...(extra.fetcher ? { fetcher: extra.fetcher } : {}), deps: { ...(extra.inlineAnalysis ? {} : { runner: new QueueRunner(queues) }), ...(extra.sendMode ? { sendMode: extra.sendMode } : {}) } });
  const workers: RunningWorkers[] = [];
  return {
    h,
    queues,
    async start(providers = createProviders({ PROVIDER_MODE: 'mock' }), fetcher = fakeFetcher({ body: TECH_PAGE })) {
      const w = await startWorkers({
        queues,
        sendPipeline: new SendPipeline({ campaigns: h.campaigns, analyses: h.store, accounts: h.accounts, email: h.mail, config: h.config, log: silent }),
        campaigns: h.campaigns,
        pipeline: new AnalysisPipeline({ store: h.store, providers, fetcher, stepDelayMs: 0, spend: h.spend, log: silent }),
        store: h.store,
        accounts: h.accounts,
        fetcher,
        db: (h.db as NonNullable<typeof h.db>).db,
        concurrency: 2,
        cleanupIntervalMinutes: 60,
        outboxPollMs: 30,
        log: silent,
      });
      workers.push(w);
      return w;
    },
    async close() {
      await Promise.all(workers.map((w) => w.close()));
      await queues.close();
    },
  };
}

describe.skipIf(!enabled)('BullMQ worker [postgres + redis]', () => {
  it('API enqueues and returns immediately; the job survives until a worker starts, then completes', async () => {
    const w = await world();
    try {
      const anon = w.h.newClient();
      const { status, analysisId, claimToken } = await w.h.create(anon, 'mysite.com');
      expect(status).toBe(201);
      await new Promise((r) => setTimeout(r, 150));
      expect((await w.h.store.get(analysisId))?.status).toBe('queued'); // nothing ran inside the API process

      await w.start();
      const v = await w.h.waitFor(anon, analysisId, (x) => x.status === 'done', claimToken);
      expect(v.totalFound).toBeGreaterThan(3);
    } finally {
      await w.close();
    }
  });

  it('enqueueing is idempotent (same jobId): double start = one job', async () => {
    const w = await world();
    try {
      const runner = new QueueRunner(w.queues);
      await runner.start('same-id');
      await runner.start('same-id');
      const counts = await w.queues.analysis.getJobCounts('waiting', 'active', 'delayed', 'completed');
      expect(Object.values(counts).reduce((a, b) => a + b, 0)).toBe(1);
    } finally {
      await w.close();
    }
  });

  it('a transient provider failure is retried and the analysis still completes (not marked failed)', async () => {
    const w = await world();
    try {
      const base = createProviders({ PROVIDER_MODE: 'mock' });
      let calls = 0;
      const flaky: Providers = {
        ...base,
        serp: {
          async findCompetitors(q) {
            calls += 1;
            if (calls === 1) throw new Error('serp 503');
            return base.serp.findCompetitors(q);
          },
        },
      };
      await w.start(flaky);
      const anon = w.h.newClient();
      const { analysisId, claimToken } = await w.h.create(anon, 'mysite.com');
      await w.h.waitFor(anon, analysisId, (x) => x.status === 'done', claimToken);
      expect(calls).toBe(2);
    } finally {
      await w.close();
    }
  });

  it('after the last retry the analysis is marked failed (INTERNAL), never stuck running', async () => {
    const w = await world();
    try {
      const base = createProviders({ PROVIDER_MODE: 'mock' });
      let calls = 0;
      await w.start({ ...base, serp: { findCompetitors: async () => { calls += 1; throw new Error('down'); } } });
      const anon = w.h.newClient();
      const { analysisId, claimToken } = await w.h.create(anon, 'mysite.com');
      const v = await w.h.waitFor(anon, analysisId, (x) => x.status === 'failed', claimToken);
      expect(v.error?.code).toBe('INTERNAL');
      expect(calls).toBe(3);
    } finally {
      await w.close();
    }
  });

  it('a retry resumes from the checkpoint (category already stored): the site is fetched once', async () => {
    const w = await world();
    try {
      const base = createProviders({ PROVIDER_MODE: 'mock' });
      let serpCalls = 0;
      let fetches = 0;
      const fetcher = fakeFetcher({ body: TECH_PAGE });
      const counting = async (...a: Parameters<typeof fetcher>) => {
        fetches += 1;
        return fetcher(...a);
      };
      const providers: Providers = {
        ...base,
        serp: { findCompetitors: async (q) => { serpCalls += 1; if (serpCalls === 1) throw new Error('blip'); return base.serp.findCompetitors(q); } },
      };
      await w.start(providers, counting as SafeFetcher);
      const anon = w.h.newClient();
      const { analysisId, claimToken } = await w.h.create(anon, 'mysite.com');
      await w.h.waitFor(anon, analysisId, (x) => x.status === 'done', claimToken);
      expect(serpCalls).toBe(2);
      expect(fetches).toBe(1);
    } finally {
      await w.close();
    }
  });

  it('claim enqueues contact enrichment; pending contacts resolve in the background', async () => {
    const w = await world();
    try {
      await w.start();
      const anon = w.h.newClient();
      const { analysisId, claimToken } = await w.h.create(anon, 'mysite.com');
      await w.h.waitFor(anon, analysisId, (x) => x.status === 'done', claimToken);
      const owner = await w.h.signup('own@example.com');
      expect((await owner.post(`/api/analyses/${analysisId}/claim`, { claimToken })).statusCode).toBe(200);

      const page = await until(async () => {
        const p = (await owner.get(`/api/analyses/${analysisId}/targets`)).json() as TargetsPage;
        return p.pending === 0 ? p : false;
      });
      expect(page.selectable).toBeGreaterThan(3);
      expect(page.items.some((t) => t.contactStatus === 'pending')).toBe(false);
    } finally {
      await w.close();
    }
  });

  it('if enrichment keeps failing, targets end as "error" (not "finding contact…" forever)', async () => {
    const w = await world();
    try {
      const base = createProviders({ PROVIDER_MODE: 'mock' });
      let enrich = false;
      await w.start({
        ...base,
        contacts: { findContact: async (d) => { if (enrich) throw new Error('hunter 500'); return base.contacts.findContact(d); } },
      });
      const anon = w.h.newClient();
      const { analysisId, claimToken } = await w.h.create(anon, 'mysite.com');
      await w.h.waitFor(anon, analysisId, (x) => x.status === 'done', claimToken);
      enrich = true;
      const owner = await w.h.signup('err@example.com');
      await owner.post(`/api/analyses/${analysisId}/claim`, { claimToken });
      const page = await until(async () => {
        const p = (await owner.get(`/api/analyses/${analysisId}/targets`)).json() as TargetsPage;
        return p.pending === 0 ? p : false;
      });
      expect(page.items.concat(((await owner.get(`/api/analyses/${analysisId}/targets?page=2`)).json() as TargetsPage).items).some((t) => t.contactStatus === 'error')).toBe(true);
    } finally {
      await w.close();
    }
  });

  it('registers the recurring jobs (retention purge, stuck-send reaper, nightly domain recheck) exactly once even with two workers', async () => {
    const w = await world();
    try {
      await w.start();
      await w.start();
      const ids = (await w.queues.maintenance.getJobSchedulers()).map((s) => s.key ?? s.id).sort();
      expect(ids).toEqual(['domain-recheck', 'link-durability-recheck', 'reap-sending', 'retention-purge']);
    } finally {
      await w.close();
    }
  });
});

describe.skipIf(!enabled)('sending through outbox -> BullMQ -> send worker [postgres + redis]', () => {
  it('/send commits outbox rows in its transaction; the relay + worker deliver every email exactly once', async () => {
    const site: Site = { tokens: {} };
    const w = await world({ sendMode: 'outbox', fetcher: siteFetcher(site), inlineAnalysis: true });
    try {
      const r = await addReadyUser(w.h, site, 'q@example.com');
      const id = await createCampaign(r, r.contactIds.slice(0, 3));
      const res = await r.user.post(`/api/campaigns/${id}/send`, {});
      expect(res.statusCode).toBe(202);
      // Not delivered yet (no worker), but durably recorded in the outbox in the same transaction.
      const pool = (w.h.db as NonNullable<typeof w.h.db>).pool;
      expect(Number((await pool.query("select count(*)::int as n from outbox where topic = 'send'")).rows[0].n)).toBe(3);
      expect(w.h.mail.sent).toHaveLength(0);

      await w.start(undefined, siteFetcher(site));
      await until(async () => ((await r.user.get(`/api/campaigns/${id}`)).json() as { status: string }).status === 'completed');
      expect(w.h.mail.sent).toHaveLength(3);
      expect(new Set(w.h.mail.sent.map((m) => m.idempotencyKey)).size).toBe(3);
    } finally {
      await w.close();
    }
  });

  it('a worker crash mid-send is recovered by the reaper and still produces exactly one email', async () => {
    const site: Site = { tokens: {} };
    const w = await world({ sendMode: 'outbox', fetcher: siteFetcher(site), inlineAnalysis: true });
    try {
      const r = await addReadyUser(w.h, site, 'crash@example.com');
      const id = await createCampaign(r, r.contactIds.slice(0, 1));
      await r.user.post(`/api/campaigns/${id}/send`, {});
      // Simulate a worker that claimed the row and died before sending.
      const ct = (await w.h.campaigns.get(id))?.targets[0]?.id as string;
      expect(await w.h.campaigns.claimForSending(ct)).toBeTruthy();
      const pool = (w.h.db as NonNullable<typeof w.h.db>).pool;
      await pool.query("update outbox set published_at = now()"); // the original job was consumed by the dead worker
      await pool.query("update campaign_targets set sending_started_at = now() - interval '10 minutes'");

      await w.start(undefined, siteFetcher(site));
      const ids = await w.h.campaigns.reapStuck(new Date(Date.now() - 5 * 60_000), true); // what the scheduled reap-sending job does
      expect(ids).toEqual([ct]);
      await until(async () => ((await r.user.get(`/api/campaigns/${id}`)).json() as { status: string }).status === 'completed');
      expect(w.h.mail.sent).toHaveLength(1);
    } finally {
      await w.close();
    }
  });
});

describe.skipIf(!enabled)('outbox relay [postgres + redis]', () => {
  const insert = (h: Harness, topic: string, key: string) =>
    (h.db as NonNullable<typeof h.db>).pool.query("insert into outbox (topic, dedupe_key, payload) values ($1, $2, '{\"n\":1}')", [topic, key]);
  const unpublished = async (h: Harness) =>
    Number(((await (h.db as NonNullable<typeof h.db>).pool.query('select count(*)::int as n from outbox where published_at is null')).rows[0] as { n: number }).n);

  it('publishes committed rows to the right queue with jobId = dedupe key, and marks them published', async () => {
    const w = await world();
    try {
      await w.start();
      await insert(w.h, 'send', 'ct-1');
      await insert(w.h, 'send', 'ct-2');
      await until(async () => (await unpublished(w.h)) === 0);
      expect(await w.queues.send.getJob('ct-1')).toBeTruthy();
      expect(await w.queues.send.getJob('ct-2')).toBeTruthy();
    } finally {
      await w.close();
    }
  });

  it('two relays at once never publish a row twice (SKIP LOCKED)', async () => {
    const { h } = await world().then(async (w) => {
      await w.queues.close();
      return w;
    });
    for (let i = 0; i < 10; i++) await insert(h, 'send', `k-${i}`);
    const published: string[] = [];
    const publish = async (r: { dedupeKey: string }) => {
      await new Promise((res) => setTimeout(res, 30)); // widen the race window
      published.push(r.dedupeKey);
    };
    const db = (h.db as NonNullable<typeof h.db>).db;
    const counts = await Promise.all([relayOutbox(db, publish, 5), relayOutbox(db, publish, 5), relayOutbox(db, publish, 5)]);
    expect(published.length).toBe(counts.reduce((a, b) => a + b, 0));
    expect(new Set(published).size).toBe(published.length);
    expect(await unpublished(h)).toBe(10 - published.length);
  });

  it('a failing publish rolls back: nothing is marked published, so nothing is lost', async () => {
    const { h } = await world().then(async (w) => {
      await w.queues.close();
      return w;
    });
    await insert(h, 'send', 'x-1');
    await expect(relayOutbox((h.db as NonNullable<typeof h.db>).db, async () => { throw new Error('redis down'); })).rejects.toThrow('redis down');
    expect(await unpublished(h)).toBe(1);
  });

  it('an unknown topic is dead-lettered and does not block later rows', async () => {
    const w = await world();
    try {
      await w.start();
      await insert(w.h, 'nonsense', 'bad-1');
      await insert(w.h, 'send', 'good-1');
      await until(async () => (await unpublished(w.h)) === 0);
      expect(await w.queues.send.getJob('good-1')).toBeTruthy();
      expect(await w.queues.send.getJob('bad-1')).toBeFalsy();
    } finally {
      await w.close();
    }
  });
});

describe.each(['memory', 'postgres'] as const)('nightly domain recheck [%s]', (kind) => {
  if (kind === 'postgres' && !postgresAvailable()) return it.skip('needs postgres', () => undefined);

  async function seed(h: Harness, email: string, domain: string, token = 'tok') {
    const user = await h.signup(email);
    // register through the API so a real user + domain row exist, then force the verified state
    const d = (await user.post('/api/domains', { domain })).json() as { id: string; verifyToken: string };
    await h.accounts.recordCheck(d.id, 'verified', new Date(Date.now() - 2 * 86_400_000));
    return { id: d.id, token: d.verifyToken || token };
  }

  const fetcherFor = (mode: 'has' | 'missing' | 'down', token: () => string) =>
    async (url: string) => {
      if (mode === 'down') throw new Error('unreachable');
      const isFile = url.includes('/.well-known/');
      const body = mode === 'has' && isFile ? token() : '<html></html>';
      return { status: mode === 'has' || !isFile ? 200 : 404, headers: {}, body: Buffer.from(body), text: () => body, finalUrl: url, redirects: 0 };
    };

  it('revokes domains whose token is gone, keeps ones that are fine or unreachable, skips recently checked', async () => {
    const h = await setup(kind);
    const keep = await seed(h, 'a@example.com', 'keep.com');
    const gone = await seed(h, 'b@example.com', 'gone.com');
    const down = await seed(h, 'c@example.com', 'down.com');
    const fresh = await seed(h, 'd@example.com', 'fresh.com');
    await h.accounts.recordCheck(fresh.id, 'verified', new Date()); // checked just now

    const byDomain: Record<string, 'has' | 'missing' | 'down'> = { 'keep.com': 'has', 'gone.com': 'missing', 'down.com': 'down', 'fresh.com': 'missing' };
    const tokens: Record<string, string> = { 'keep.com': keep.token };
    const fetcher = (async (url: string) => {
      const host = new URL(url).hostname.replace(/^www\./, '');
      return fetcherFor(byDomain[host] ?? 'missing', () => tokens[host] ?? '')(url);
    }) as never;

    const r = await recheckDomains({ accounts: h.accounts, fetcher, log: silent });
    expect(r).toEqual({ checked: 3, revoked: 1 });
    expect((await h.accounts.getDomain(keep.id))?.verifiedAt).not.toBeNull();
    expect((await h.accounts.getDomain(gone.id))?.verifiedAt).toBeNull();
    expect((await h.accounts.getDomain(down.id))?.verifiedAt).not.toBeNull();
    expect((await h.accounts.getDomain(fresh.id))?.verifiedAt).not.toBeNull();
    // a second run immediately after has nothing due
    expect(await recheckDomains({ accounts: h.accounts, fetcher, log: silent })).toEqual({ checked: 0, revoked: 0 });
  });
});

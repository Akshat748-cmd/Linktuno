import { createDb, runMigrations, type DbHandle } from '@linktuno/db';
import { createSafeFetch, type SafeFetcher } from '@linktuno/net';
import type { Redis } from 'ioredis';
import { InMemoryAccountStore, type AccountStore } from '../account-store';
import { InMemoryCampaignStore, type CampaignStore } from '../campaign-store';
import type { Config } from '../config';
import { InMemoryAnalysisStore, type AnalysisStore } from '../store';
import { PgAccountStore } from '../stores/pg-account-store';
import { PgAnalysisStore } from '../stores/pg-analysis-store';
import { PgCampaignStore } from '../stores/pg-campaign-store';
import { createFixtureFetcher } from '../testing/fixture-fetcher';
import { createCipher } from './keys';
import { MemoryLimiter, RedisLimiter, type Limiter } from './limiter';
import { createRedis } from './redis';
import { MemorySpendTracker, RedisSpendTracker, type SpendTracker } from './spend';

export interface Infra {
  handle: DbHandle | undefined;
  store: AnalysisStore;
  accounts: AccountStore;
  campaigns: CampaignStore;
  redis: Redis | undefined;
  limiter: Limiter;
  spend: SpendTracker;
}

/** Real Postgres/Redis when configured, in-memory stand-ins otherwise (plain local dev). Shared by the API and the worker. */
export async function createInfra(config: Config, opts: { migrate?: boolean } = {}): Promise<Infra> {
  let handle: DbHandle | undefined;
  let store: AnalysisStore = new InMemoryAnalysisStore();
  let accounts: AccountStore = new InMemoryAccountStore();
  let campaigns: CampaignStore = new InMemoryCampaignStore();
  if (config.DATABASE_URL) {
    handle = createDb(config.DATABASE_URL);
    if (opts.migrate) await runMigrations(handle.db);
    accounts = new PgAccountStore(handle.db);
    campaigns = new PgCampaignStore(handle.db);
    store = new PgAnalysisStore({ db: handle.db, cipher: createCipher(config), hashSecret: config.HASH_SECRET });
  }
  const redis = config.REDIS_URL ? createRedis(config.REDIS_URL) : undefined;
  return {
    handle,
    store,
    accounts,
    campaigns,
    redis,
    limiter: redis ? new RedisLimiter(redis) : new MemoryLimiter(),
    spend: redis ? new RedisSpendTracker(redis) : new MemorySpendTracker(),
  };
}

/** Jobs run through BullMQ (API + separate worker) when Redis AND Postgres exist; in-process otherwise. */
export function usesQueue(config: Config): boolean {
  return config.JOB_MODE ? config.JOB_MODE === 'queue' : Boolean(config.REDIS_URL && config.DATABASE_URL);
}

/** The one outbound-HTTP gate. FETCH_FIXTURES (e2e only, refused in production) swaps in canned pages. */
export function createFetcher(config: Config, infra: Pick<Infra, 'handle'>): SafeFetcher {
  if (config.FETCH_FIXTURES === 'true') {
    if (!infra.handle) throw new Error('FETCH_FIXTURES needs DATABASE_URL');
    return createFixtureFetcher(infra.handle.db);
  }
  return createSafeFetch({ userAgent: `LinktunoBot/1.0 (+${config.BOT_CONTACT_URL})` });
}

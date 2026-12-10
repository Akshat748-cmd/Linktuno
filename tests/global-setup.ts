import { Client } from 'pg';
import { Redis } from 'ioredis';
import { createDb, runMigrations } from '@linktuno/db';
import type { GlobalSetupContext } from 'vitest/node';

declare module 'vitest' {
  export interface ProvidedContext {
    pgUrl: string | null;
    redisUrl: string | null;
  }
}

const DEFAULT_PG = 'postgres://localhost:5432/linktuno_test';
const DEFAULT_REDIS = 'redis://127.0.0.1:6379/15';

async function pgReachable(url: string): Promise<boolean> {
  const c = new Client({ connectionString: url, connectionTimeoutMillis: 1500 });
  try {
    await c.connect();
    await c.query('select 1');
    return true;
  } catch {
    return false;
  } finally {
    await c.end().catch(() => undefined);
  }
}

async function redisReachable(url: string): Promise<boolean> {
  const r = new Redis(url, { lazyConnect: true, maxRetriesPerRequest: 0, connectTimeout: 1500, retryStrategy: () => null });
  r.on('error', () => undefined);
  try {
    await r.connect();
    return (await r.ping()) === 'PONG';
  } catch {
    return false;
  } finally {
    r.disconnect();
  }
}

/**
 * Integration tests run against REAL Postgres and Redis.
 * - TEST_DATABASE_URL / TEST_REDIS_URL set (CI): they MUST be reachable, otherwise the run fails loudly.
 * - Not set (local): default localhost URLs are probed; if unreachable the integration suites are skipped with a warning.
 */
export default async function setup({ provide }: GlobalSetupContext) {
  const explicitPg = process.env['TEST_DATABASE_URL'];
  const explicitRedis = process.env['TEST_REDIS_URL'];
  const pgUrl = explicitPg ?? DEFAULT_PG;
  const redisUrl = explicitRedis ?? DEFAULT_REDIS;

  const pgOk = await pgReachable(pgUrl);
  const redisOk = await redisReachable(redisUrl);
  if (explicitPg && !pgOk) throw new Error(`TEST_DATABASE_URL is set but unreachable: ${pgUrl}`);
  if (explicitRedis && !redisOk) throw new Error(`TEST_REDIS_URL is set but unreachable: ${redisUrl}`);
  if (!pgOk) console.warn('\n[tests] Postgres not reachable: Postgres integration suites are SKIPPED.');
  if (!redisOk) console.warn('[tests] Redis not reachable: Redis-backed suites use in-memory limiters.');

  if (pgOk) {
    const handle = createDb(pgUrl, { max: 1 });
    try {
      await runMigrations(handle.db);
    } finally {
      await handle.close();
    }
  }

  provide('pgUrl', pgOk ? pgUrl : null);
  provide('redisUrl', redisOk ? redisUrl : null);
}

import { hostname } from 'node:os';
import { sql } from 'drizzle-orm';
import { buildApp, resolveCachePolicy } from './app';
import { loadConfig } from './config';
import { initMonitoring } from './infra/monitoring';
import { createFetcher, createInfra, usesQueue } from './infra/bootstrap';
import { BrevoApiMailer, ConsoleMailer, SmtpMailer } from './infra/mailer';
import { QuotaAlertService } from './infra/quota-alerts';
import { createQueues, type Queues } from './queue/queues';
import { QueueRunner } from './queue/queue-runner';

const config = loadConfig();
initMonitoring(config, 'api');
const { handle, store, accounts, campaigns, redis, limiter, spend } = await createInfra(config, { migrate: process.env['AUTO_MIGRATE'] === 'true' }); // prod runs `npm run migrate` as a release step

const queued = usesQueue(config);
if (queued && !config.REDIS_URL) throw new Error('JOB_MODE=queue needs REDIS_URL');
const queues: Queues | undefined = queued && config.REDIS_URL ? createQueues({ redisUrl: config.REDIS_URL, prefix: config.QUEUE_PREFIX, backoffMs: config.QUEUE_BACKOFF_MS }) : undefined;

const readiness: Record<string, () => Promise<void>> = {};
if (handle) {
  const db = handle.db;
  readiness['postgres'] = async () => void (await db.execute(sql`select 1`));
}
if (redis) {
  const r = redis;
  readiness['redis'] = async () => {
    if ((await r.ping()) !== 'PONG') throw new Error('redis');
  };
}

const rawMailer = config.BREVO_API_KEY
  ? new BrevoApiMailer(config.BREVO_API_KEY, config.MAIL_FROM)
  : config.SMTP_URL
    ? new SmtpMailer(config.SMTP_URL, config.MAIL_FROM)
    : undefined;
const quotas = new QuotaAlertService({
  config,
  mailer: rawMailer ?? new ConsoleMailer({ info: (o, m) => console.info(m, o) }),
  ...(redis ? { redis } : {}),
  log: console,
});

// No SMTP_URL => buildApp falls back to a console mailer that logs verification/reset links.
const app = await buildApp({
  config,
  store,
  accounts,
  campaigns,
  limiter,
  spend,
  quotas,
  readiness,
  fetcher: createFetcher(config, { handle }),
  ...(queues ? { runner: new QueueRunner(queues), sendMode: 'outbox' as const } : {}),
  ...(handle ? { db: handle.db } : {}),
  ...(redis ? { redis } : {}),
  ...(rawMailer ? { mailer: rawMailer } : {}),
});

if (config.NODE_ENV === 'production' && !config.SMTP_URL && !config.BREVO_API_KEY) app.log.error('Neither BREVO_API_KEY nor SMTP_URL is set: password-reset and email-verification mails are NOT being sent (links are only written to this log). Set BREVO_API_KEY (recommended on Render) or SMTP_URL.');
if (!config.DATABASE_URL) app.log.warn('DATABASE_URL not set: using IN-MEMORY stores. Data is lost on restart (dev only).');
if (!config.REDIS_URL) app.log.warn('REDIS_URL not set: rate limits and spend counters are per-process (dev only).');
app.log.info(queues ? 'jobs: queued (run `npm run dev:worker` / the worker process)' : 'jobs: in-process (no worker needed)');

const { cacheScope, cacheTtlMs } = resolveCachePolicy(config);
if (store.purgeStaleCache) {
  try {
    const cleared = await store.purgeStaleCache(cacheTtlMs === 0 ? undefined : cacheScope);
    if (cleared > 0) app.log.info({ cleared }, 'purged stale domain_cache rows on startup');
  } catch (err) {
    app.log.error({ err }, 'startup domain_cache purge failed');
  }
}

// Without a worker (inline mode) the API runs the retention job itself. With a worker, the worker owns it.
async function runCleanup() {
  try {
    const r = await store.purgeExpired();
    if (r.analyses + r.cache + r.drafts > 0) app.log.info({ purged: r, host: hostname() }, 'retention cleanup');
    if (handle) await quotas.checkDbStorage(handle.db.$client);
  } catch (err) {
    app.log.error({ err }, 'retention cleanup failed');
  }
}
const timer = queues ? undefined : setInterval(runCleanup, config.CLEANUP_INTERVAL_MINUTES * 60_000);
timer?.unref();
if (!queues) void runCleanup();

try {
  await app.listen({ port: config.PORT, host: config.HOST });
} catch (e) {
  app.log.error(e);
  process.exit(1);
}

let shuttingDown = false;
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => {
    if (shuttingDown) return;
    shuttingDown = true;
    if (timer) clearInterval(timer);
    void app
      .close()
      .then(async () => {
        await queues?.close();
        redis?.disconnect();
        await handle?.close();
      })
      .finally(() => process.exit(0));
  });
}

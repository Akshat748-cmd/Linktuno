import pino from 'pino';
import { createProviders } from '@linktuno/providers';
import { PgMetricsCache } from './stores/pg-metrics-cache';
import { AnalysisPipeline } from './analysis/runner';
import { SendPipeline } from './campaigns/send-pipeline';
import { createEmailProvider } from './infra/email-provider';
import { BrevoApiMailer, ConsoleMailer, SmtpMailer } from './infra/mailer';
import { QuotaAlertService, withEmailProviderQuota } from './infra/quota-alerts';
import { resolveCachePolicy } from './app';
import { loadConfig } from './config';
import { initMonitoring } from './infra/monitoring';
import { createFetcher, createInfra } from './infra/bootstrap';
import { createQueues } from './queue/queues';
import { startWorkers } from './queue/worker';

const config = loadConfig();
initMonitoring(config, 'worker');
const log = pino({ level: config.LOG_LEVEL, name: 'worker' });

if (!config.REDIS_URL || !config.DATABASE_URL) {
  log.fatal('The worker needs REDIS_URL and DATABASE_URL (it shares state with the API through them).');
  process.exit(1);
}

const infra = await createInfra(config);
const queues = createQueues({ redisUrl: config.REDIS_URL, prefix: config.QUEUE_PREFIX, backoffMs: config.QUEUE_BACKOFF_MS });
const fetcher = createFetcher(config, infra);
const providers = createProviders(config, { fetcher, ...(infra.handle ? { metricsCache: new PgMetricsCache(infra.handle.db) } : {}) });
const rawEmailProvider = createEmailProvider(config, providers);
const quotas = new QuotaAlertService({
  config,
  mailer: config.BREVO_API_KEY
    ? new BrevoApiMailer(config.BREVO_API_KEY, config.MAIL_FROM)
    : config.SMTP_URL
      ? new SmtpMailer(config.SMTP_URL, config.MAIL_FROM)
      : new ConsoleMailer(log),
  ...(infra.redis ? { redis: infra.redis } : {}),
  log,
});
const sendPipeline = new SendPipeline({
  campaigns: infra.campaigns,
  analyses: infra.store,
  accounts: infra.accounts,
  email: config.EMAIL_PROVIDER === 'smtp' || config.EMAIL_PROVIDER === 'brevo' ? withEmailProviderQuota(rawEmailProvider, quotas) : rawEmailProvider,
  config,
  log,
});
const { cacheScope, cacheTtlMs } = resolveCachePolicy(config);
if (infra.store.purgeStaleCache) {
  try {
    const cleared = await infra.store.purgeStaleCache(cacheTtlMs === 0 ? undefined : cacheScope);
    if (cleared > 0) log.info({ cleared }, 'purged stale domain_cache rows on worker startup');
  } catch (err) {
    log.error({ err }, 'worker startup domain_cache purge failed');
  }
}
const pipeline = new AnalysisPipeline({
  store: infra.store,
  providers,
  fetcher,
  stepDelayMs: config.STEP_DELAY_MS,
  keywordCount: config.ANALYSIS_KEYWORDS,
  profileSites: config.SERP_PROVIDER !== 'mock',
  quality: { minRank: config.MIN_RANK, maxSpam: config.MAX_SPAM_SCORE, lookups: config.METRICS_LOOKUPS },
  ...(cacheScope ? { cacheScope } : {}),
  ...(cacheTtlMs !== undefined ? { cacheTtlMs } : {}),
  spend: infra.spend,
  quotas,
  serpCallsPerKeyword: config.SERP_PROVIDER === 'serpapi',
  log,
});

const workers = await startWorkers({
  queues,
  pipeline,
  sendPipeline,
  campaigns: infra.campaigns,
  sendRatePerSecond: config.SEND_RATE_PER_SECOND,
  store: infra.store,
  accounts: infra.accounts,
  fetcher,
  ...(infra.handle ? { db: infra.handle.db } : {}),
  concurrency: config.WORKER_CONCURRENCY,
  cleanupIntervalMinutes: config.CLEANUP_INTERVAL_MINUTES,
  guaranteeDays: config.LINK_GUARANTEE_DAYS,
  quotas,
  log,
});
log.info({ concurrency: config.WORKER_CONCURRENCY, prefix: config.QUEUE_PREFIX }, 'worker started');

let shuttingDown = false;
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => {
    if (shuttingDown) return;
    shuttingDown = true;
    log.info('worker shutting down: finishing in-flight jobs');
    void workers
      .close()
      .then(async () => {
        await queues.close();
        infra.redis?.disconnect();
        await infra.handle?.close();
      })
      .finally(() => process.exit(0));
  });
}

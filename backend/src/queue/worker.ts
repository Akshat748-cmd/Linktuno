import { Worker, type Job } from 'bullmq';
import { captureError } from '../infra/monitoring';
import type { Db } from '@linktuno/db';
import type { SafeFetcher } from '@linktuno/net';
import type { AccountStore } from '../account-store';
import { AnalysisPipeline } from '../analysis/runner';
import type { CampaignStore } from '../campaign-store';
import type { SendPipeline } from '../campaigns/send-pipeline';
import { checkDomainToken } from '../domains/check';
import type { QuotaAlertService } from '../infra/quota-alerts';
import { recheckReleasedOrders } from '../orders/durability';
import { createLinkChecker } from '../orders/link-check';
import { relayOutbox } from '../outbox/relay';
import type { AnalysisStore } from '../store';
import { bullConnection, QUEUE_NAMES, type Queues } from './queues';

type Log = { info: (o: unknown, m?: string) => void; error: (o: unknown, m?: string) => void; warn: (o: unknown, m?: string) => void };

export interface WorkerDeps {
  queues: Queues;
  pipeline: AnalysisPipeline;
  sendPipeline?: SendPipeline;
  campaigns?: CampaignStore;
  sendRatePerSecond?: number;
  store: AnalysisStore;
  accounts: AccountStore;
  fetcher: SafeFetcher;
  /** Needed for the outbox relay. Omit to run without it. */
  db?: Db;
  concurrency: number;
  cleanupIntervalMinutes: number;
  /** How often the outbox relay polls, ms (default 1000). */
  outboxPollMs?: number;
  /** Days after release to re-verify live links (default 90). */
  guaranteeDays?: number;
  quotas?: QuotaAlertService;
  log: Log;
}

const isFinalAttempt = (job: Job) => job.attemptsMade + 1 >= (job.opts.attempts ?? 1);

/** Nightly: re-checks that verified domains still carry their token (FR-D3). Unreachable sites are left alone. */
export async function recheckDomains(deps: Pick<WorkerDeps, 'accounts' | 'fetcher' | 'log'>, now = new Date(), batch = 200): Promise<{ checked: number; revoked: number }> {
  const due = await deps.accounts.listDueForRecheck(new Date(now.getTime() - 20 * 3_600_000), batch);
  let revoked = 0;
  for (const d of due) {
    const result = await checkDomainToken(deps.fetcher, d.domain, d.verifyToken);
    await deps.accounts.recordCheck(d.id, result, now);
    if (result === 'missing') {
      revoked += 1;
      deps.log.warn({ domainId: d.id, domain: d.domain }, 'domain verification revoked: token no longer present');
    }
  }
  return { checked: due.length, revoked };
}

export interface RunningWorkers {
  close(): Promise<void>;
}

export async function startWorkers(deps: WorkerDeps): Promise<RunningWorkers> {
  const { queues, pipeline, log } = deps;
  const opts = { connection: bullConnection(queues.env.redisUrl), prefix: queues.env.prefix };

  const analysis = new Worker(
    QUEUE_NAMES.analysis,
    async (job) => pipeline.run((job.data as { analysisId: string }).analysisId, { retry: !isFinalAttempt(job) }),
    { ...opts, concurrency: deps.concurrency },
  );

  const contacts = new Worker(
    QUEUE_NAMES.contacts,
    async (job) => {
      const id = (job.data as { analysisId: string }).analysisId;
      try {
        await pipeline.enrichContacts(id);
      } catch (err) {
        if (isFinalAttempt(job)) await pipeline.markEnrichmentFailed(id);
        throw err;
      }
    },
    { ...opts, concurrency: deps.concurrency },
  );

  const maintenance = new Worker(
    QUEUE_NAMES.maintenance,
    async (job) => {
      if (job.name === 'purge') {
        const r = await deps.store.purgeExpired();
        if (r.analyses + r.cache + r.drafts > 0) log.info({ purged: r }, 'retention cleanup');
        if (deps.db && deps.quotas) await deps.quotas.checkDbStorage(deps.db.$client);
      } else if (job.name === 'reap-sending' && deps.campaigns) {
        // Rows stuck in `sending` (worker crashed mid-send) go back to the queue. Re-sending is safe: the provider
        // idempotency key and deterministic Message-ID mean it can never produce a second distinct email.
        const ids = await deps.campaigns.reapStuck(new Date(Date.now() - 5 * 60_000), true);
        if (ids.length > 0) log.warn({ reaped: ids.length }, 'requeued stuck sends');
      } else if (job.name === 'domain-recheck') {
        log.info(await recheckDomains(deps), 'domain recheck');
      } else if (job.name === 'link-durability-recheck' && deps.db) {
        log.info(
          await recheckReleasedOrders({
            pool: deps.db.$client,
            linkChecker: createLinkChecker(deps.fetcher),
            ...(deps.guaranteeDays !== undefined ? { guaranteeDays: deps.guaranteeDays } : {}),
            log,
          }),
          'link durability recheck',
        );
      }
    },
    { ...opts, concurrency: 1 },
  );

  const send = deps.sendPipeline
    ? new Worker(
        QUEUE_NAMES.send,
        async (job) => {
          await deps.sendPipeline?.process((job.data as { campaignTargetId: string }).campaignTargetId, { final: isFinalAttempt(job) });
        },
        { ...opts, concurrency: deps.concurrency, limiter: { max: deps.sendRatePerSecond ?? 5, duration: 1000 } },
      )
    : null;

  for (const w of [analysis, contacts, maintenance, ...(send ? [send] : [])]) {
    w.on('error', (err) => {
      log.error({ err, queue: w.name }, 'worker error');
      captureError(err, { queue: w.name });
    });
    w.on('failed', (job, err) => {
      log.error({ err, queue: w.name, jobId: job?.id, attemptsMade: job?.attemptsMade }, 'job failed');
      if (job && job.attemptsMade >= (job.opts.attempts ?? 1)) captureError(err, { queue: w.name, job: job.name });
    });
  }

  // Recurring jobs are upserted by id, so every worker instance can register them without creating duplicates.
  await queues.maintenance.upsertJobScheduler('retention-purge', { every: deps.cleanupIntervalMinutes * 60_000 }, { name: 'purge' });
  await queues.maintenance.upsertJobScheduler('reap-sending', { every: 120_000 }, { name: 'reap-sending' });
  await queues.maintenance.upsertJobScheduler('domain-recheck', { pattern: '0 2 * * *', tz: 'UTC' }, { name: 'domain-recheck' });
  await queues.maintenance.upsertJobScheduler('link-durability-recheck', { pattern: '0 3 * * *', tz: 'UTC' }, { name: 'link-durability-recheck' });

  // Outbox relay: Postgres -> BullMQ.
  let relayTimer: NodeJS.Timeout | undefined;
  let relaying = false;
  const db = deps.db;
  if (db) {
    const topics: Record<string, (row: { dedupeKey: string; payload: unknown }) => Promise<unknown>> = {
      send: (r) => queues.send.add('send', r.payload, queues.jobOptions(r.dedupeKey)),
    };
    relayTimer = setInterval(() => {
      if (relaying) return;
      relaying = true;
      relayOutbox(db, async (row) => {
        const publish = topics[row.topic];
        if (!publish) {
          // Dead-letter: a bad topic must never block every other row. It is marked published and logged loudly.
          log.error({ outboxId: row.id, topic: row.topic }, 'unknown outbox topic, dropping row');
          return;
        }
        await publish(row);
      })
        .catch((err) => log.error({ err }, 'outbox relay failed'))
        .finally(() => {
          relaying = false;
        });
    }, deps.outboxPollMs ?? 1000);
    relayTimer.unref();
  }

  return {
    async close() {
      if (relayTimer) clearInterval(relayTimer);
      await Promise.all([analysis.close(), contacts.close(), maintenance.close(), send?.close()]);
    },
  };
}

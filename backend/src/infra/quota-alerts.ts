import { utcDay } from '@linktuno/core';
import { fetchSerpApiAccount, type EmailProvider, type OutboundEmail, type SerpApiAccountQuota } from '@linktuno/providers';
import type { Redis } from 'ioredis';
import type { Pool } from 'pg';
import type { Config } from '../config';
import { renderQuotaAlertEmail, renderQuotaStatusEmail } from './email-templates';
import type { Mail, Mailer } from './mailer';

export type QuotaServiceKey = 'serp' | 'email' | 'llm' | 'db';
export type QuotaWindow = 'day' | 'month' | 'total' | 'gauge';
export type QuotaLevel = 'ok' | 'warn50' | 'warn75' | 'critical90';

export interface QuotaStatus {
  key: QuotaServiceKey;
  label: string;
  unit: string;
  window: QuotaWindow;
  windowLabel: string;
  used: number;
  limit: number;
  remaining: number;
  pct: number;
  level: QuotaLevel;
}

export interface QuotaCounterStore {
  incr(counterKey: string, amount: number, ttlSec?: number): Promise<number>;
  get(counterKey: string): Promise<number>;
  setGauge(counterKey: string, value: number, ttlSec?: number): Promise<number>;
  markAlertIfNew(alertKey: string, ttlSec?: number): Promise<boolean>;
}

export class MemoryQuotaStore implements QuotaCounterStore {
  private readonly values = new Map<string, number>();
  private readonly alerts = new Set<string>();

  async incr(counterKey: string, amount: number): Promise<number> {
    const next = (this.values.get(counterKey) ?? 0) + amount;
    this.values.set(counterKey, next);
    return next;
  }

  async get(counterKey: string): Promise<number> {
    return this.values.get(counterKey) ?? 0;
  }

  async setGauge(counterKey: string, value: number): Promise<number> {
    this.values.set(counterKey, value);
    return value;
  }

  async markAlertIfNew(alertKey: string): Promise<boolean> {
    if (this.alerts.has(alertKey)) return false;
    this.alerts.add(alertKey);
    return true;
  }
}

export class RedisQuotaStore implements QuotaCounterStore {
  constructor(private readonly redis: Redis) {}

  async incr(counterKey: string, amount: number, ttlSec?: number): Promise<number> {
    const next = await this.redis.incrby(counterKey, amount);
    if (ttlSec && ttlSec > 0) await this.redis.expire(counterKey, ttlSec);
    return next;
  }

  async get(counterKey: string): Promise<number> {
    return Number((await this.redis.get(counterKey)) ?? 0);
  }

  async setGauge(counterKey: string, value: number, ttlSec?: number): Promise<number> {
    if (ttlSec && ttlSec > 0) {
      await this.redis.set(counterKey, String(value), 'EX', ttlSec);
    } else {
      await this.redis.set(counterKey, String(value));
    }
    return value;
  }

  async markAlertIfNew(alertKey: string, ttlSec?: number): Promise<boolean> {
    const res =
      ttlSec && ttlSec > 0
        ? await this.redis.set(alertKey, '1', 'EX', ttlSec, 'NX')
        : await this.redis.set(alertKey, '1', 'NX');
    return res === 'OK';
  }
}

export type QuotaConfig = Pick<
  Config,
  | 'NODE_ENV'
  | 'PUBLIC_URL'
  | 'PLATFORM_NAME'
  | 'OPERATOR_EMAILS'
  | 'ALERT_EMAILS'
  | 'QUOTA_ALERT_THRESHOLDS'
  | 'QUOTA_SERP_LIMIT'
  | 'QUOTA_SERP_WINDOW'
  | 'QUOTA_EMAIL_DAILY_LIMIT'
  | 'QUOTA_LLM_DAILY_LIMIT'
  | 'QUOTA_DB_MB_LIMIT'
  | 'SERP_PROVIDER'
  | 'SERPAPI_API_KEY'
  | 'LLM_PROVIDER'
>;

type Log = { warn: (o: unknown, m?: string) => void; error: (o: unknown, m?: string) => void };

const DAY_TTL_SEC = 3 * 86_400;
const MONTH_TTL_SEC = 45 * 86_400;

interface ServiceMeta {
  key: QuotaServiceKey;
  label: string;
  unit: string;
  window: QuotaWindow;
  windowLabel: string;
  limit: number;
}

export function resolveAlertRecipients(config: Pick<QuotaConfig, 'NODE_ENV' | 'ALERT_EMAILS' | 'OPERATOR_EMAILS'>): string[] {
  if (config.ALERT_EMAILS.length > 0) return config.ALERT_EMAILS;
  return config.NODE_ENV === 'test' ? [] : config.OPERATOR_EMAILS;
}

function periodInfo(window: QuotaWindow, now: Date): { period: string; ttlSec?: number } {
  const day = utcDay(now);
  if (window === 'day' || window === 'gauge') return { period: day, ttlSec: DAY_TTL_SEC };
  if (window === 'month') return { period: day.slice(0, 7), ttlSec: MONTH_TTL_SEC };
  return { period: 'total' };
}

function levelOf(pct: number): QuotaLevel {
  if (pct >= 90) return 'critical90';
  if (pct >= 75) return 'warn75';
  if (pct >= 50) return 'warn50';
  return 'ok';
}

function buildStatus(meta: ServiceMeta, used: number, explicitRemaining?: number): QuotaStatus {
  const safeUsed = Math.max(0, Math.round(used));
  const remaining = explicitRemaining !== undefined ? Math.max(0, Math.round(explicitRemaining)) : Math.max(0, meta.limit - safeUsed);
  const pct = meta.limit > 0 ? Math.min(100, Math.round((safeUsed / meta.limit) * 100)) : 0;
  return {
    key: meta.key,
    label: meta.label,
    unit: meta.unit,
    window: meta.window,
    windowLabel: meta.windowLabel,
    used: safeUsed,
    limit: meta.limit,
    remaining,
    pct,
    level: levelOf(pct),
  };
}

export class QuotaAlertService {
  private readonly store: QuotaCounterStore;
  private readonly fetchSerpAccount: ((apiKey: string) => Promise<SerpApiAccountQuota | null>) | undefined;
  readonly recipients: string[];
  readonly thresholds: number[];

  constructor(
    private readonly deps: {
      config: QuotaConfig;
      /** Raw uncounted Mailer so sending an alert email never recurses into the email counter. */
      mailer: Mailer;
      redis?: Redis;
      store?: QuotaCounterStore;
      fetchSerpAccount?: (apiKey: string) => Promise<SerpApiAccountQuota | null>;
      log: Log;
      now?: () => Date;
    },
  ) {
    this.store = deps.store ?? (deps.redis ? new RedisQuotaStore(deps.redis) : new MemoryQuotaStore());
    this.fetchSerpAccount = deps.fetchSerpAccount ?? (deps.config.NODE_ENV === 'test' ? undefined : fetchSerpApiAccount);
    this.recipients = resolveAlertRecipients(deps.config);
    this.thresholds = deps.config.QUOTA_ALERT_THRESHOLDS;
  }

  private serviceMeta(key: QuotaServiceKey): ServiceMeta {
    const c = this.deps.config;
    switch (key) {
      case 'serp': {
        const provider = c.SERP_PROVIDER === 'serpapi' ? 'SerpApi' : c.SERP_PROVIDER === 'openseo' ? 'OpenSEO' : 'SERP Search';
        const windowLabel =
          c.QUOTA_SERP_WINDOW === 'month' ? 'Monthly (UTC)' : c.QUOTA_SERP_WINDOW === 'day' ? 'Daily (UTC)' : 'Total Free Pack';
        return { key, label: provider, unit: 'searches', window: c.QUOTA_SERP_WINDOW, windowLabel, limit: c.QUOTA_SERP_LIMIT };
      }
      case 'email':
        return { key, label: 'Transactional & SMTP Mail', unit: 'emails', window: 'day', windowLabel: 'Daily (UTC)', limit: c.QUOTA_EMAIL_DAILY_LIMIT };
      case 'llm': {
        const provider = c.LLM_PROVIDER === 'gemini' ? 'Google Gemini AI' : c.LLM_PROVIDER === 'claude' ? 'Anthropic Claude' : 'LLM AI';
        return { key, label: provider, unit: 'calls', window: 'day', windowLabel: 'Daily (UTC)', limit: c.QUOTA_LLM_DAILY_LIMIT };
      }
      case 'db':
        return { key, label: 'Postgres Storage', unit: 'MB', window: 'gauge', windowLabel: 'Live Storage', limit: c.QUOTA_DB_MB_LIMIT };
    }
  }

  private counterKey(meta: ServiceMeta, period: string): string {
    return meta.window === 'gauge' ? `quota:${meta.key}:gauge` : `quota:${meta.key}:${period}`;
  }

  /** Reads real SerpApi `/account.json` usage (0 credits) and syncs the local counter so dashboard & alerts match SerpApi exactly. */
  private async syncLiveSerp(meta: ServiceMeta, period: string, ttlSec?: number): Promise<{ meta: ServiceMeta; status: QuotaStatus } | null> {
    if (this.deps.config.SERP_PROVIDER !== 'serpapi' || !this.deps.config.SERPAPI_API_KEY || !this.fetchSerpAccount) return null;
    const live = await this.fetchSerpAccount(this.deps.config.SERPAPI_API_KEY);
    if (!live) return null;
    const effectiveMeta: ServiceMeta = { ...meta, limit: live.limit > 0 ? live.limit : meta.limit };
    await this.store.setGauge(this.counterKey(effectiveMeta, period), live.used, ttlSec);
    return { meta: effectiveMeta, status: buildStatus(effectiveMeta, live.used, live.remaining) };
  }

  /** Increments free-tier usage for a service and emails configured alert recipients at 50/75/90%. Never throws. */
  async record(key: 'serp' | 'email' | 'llm', count = 1): Promise<QuotaStatus | null> {
    const amount = Math.round(count);
    if (amount <= 0) return null;
    const meta = this.serviceMeta(key);
    if (meta.limit <= 0) return null;
    const now = this.deps.now?.() ?? new Date();
    const { period, ttlSec } = periodInfo(meta.window, now);
    try {
      if (key === 'serp') {
        const synced = await this.syncLiveSerp(meta, period, ttlSec);
        if (synced) {
          await this.maybeNotify(synced.meta, synced.status, period, ttlSec);
          return synced.status;
        }
      }
      const used = await this.store.incr(this.counterKey(meta, period), amount, ttlSec);
      const status = buildStatus(meta, used);
      await this.maybeNotify(meta, status, period, ttlSec);
      return status;
    } catch (err) {
      this.deps.log.error({ err, quotaKey: key }, 'failed to record quota usage');
      return null;
    }
  }

  /** Samples current Postgres database size in MB and triggers daily storage alerts at 50/75/90%. Never throws. */
  async checkDbStorage(pool: Pool): Promise<QuotaStatus | null> {
    const meta = this.serviceMeta('db');
    if (meta.limit <= 0) return null;
    const now = this.deps.now?.() ?? new Date();
    const { period, ttlSec } = periodInfo(meta.window, now);
    try {
      const res = await pool.query<{ bytes: string }>('select pg_database_size(current_database())::bigint as bytes');
      const bytes = Number(res.rows[0]?.bytes ?? 0);
      const mb = Math.max(1, Math.round(bytes / (1024 * 1024)));
      await this.store.setGauge(this.counterKey(meta, period), mb, ttlSec);
      const status = buildStatus(meta, mb);
      await this.maybeNotify(meta, status, period, ttlSec);
      return status;
    } catch (err) {
      this.deps.log.error({ err }, 'failed to check database size for quota alert');
      return null;
    }
  }

  /** Live snapshot for `/operator` quota meter & status checks (syncs live SerpApi usage when active). */
  async snapshot(pool?: Pool): Promise<QuotaStatus[]> {
    const now = this.deps.now?.() ?? new Date();
    const keys: QuotaServiceKey[] = pool ? ['serp', 'email', 'llm', 'db'] : ['serp', 'email', 'llm'];
    const out: QuotaStatus[] = [];
    for (const key of keys) {
      const meta = this.serviceMeta(key);
      if (meta.limit <= 0) continue;
      const { period, ttlSec } = periodInfo(meta.window, now);
      if (key === 'serp') {
        const synced = await this.syncLiveSerp(meta, period, ttlSec);
        if (synced) {
          out.push(synced.status);
          continue;
        }
      }
      if (key === 'db' && pool) {
        const s = await this.checkDbStorage(pool);
        if (s) {
          out.push(s);
          continue;
        }
      }
      const used = await this.store.get(this.counterKey(meta, period));
      out.push(buildStatus(meta, used));
    }
    return out;
  }

  /** Sends an instant live quota summary email (real current usage, no fake numbers) to verify inbox delivery. */
  async sendTestAlert(pool?: Pool): Promise<{ sentTo: string[]; quotas: QuotaStatus[] }> {
    if (this.recipients.length === 0) {
      throw new Error('Set ALERT_EMAILS (or OPERATOR_EMAILS) before sending a test quota alert.');
    }
    const quotas = await this.snapshot(pool);
    const mail = renderQuotaStatusEmail({
      quotas: quotas.map((q) => ({
        serviceLabel: q.label,
        unit: q.unit,
        windowLabel: q.windowLabel,
        used: q.used,
        limit: q.limit,
        remaining: q.remaining,
        pct: q.pct,
        level: q.level,
      })),
      thresholds: this.thresholds,
      dashboardUrl: `${this.deps.config.PUBLIC_URL.replace(/\/$/, '')}/operator`,
      platformName: this.deps.config.PLATFORM_NAME,
    });
    for (const to of this.recipients) {
      await this.deps.mailer.send({ to, ...mail });
    }
    return { sentTo: [...this.recipients], quotas };
  }

  private async maybeNotify(meta: ServiceMeta, status: QuotaStatus, period: string, ttlSec?: number): Promise<void> {
    if (this.recipients.length === 0) return;
    const exactPct = meta.limit > 0 ? (status.used / meta.limit) * 100 : 0;
    const crossed = this.thresholds.filter((t) => exactPct >= t);
    if (crossed.length === 0) return;

    // Mark all newly crossed thresholds so a big jump (e.g. 40% -> 80%) sends only the highest (75%) alert.
    let highestNew: number | null = null;
    for (const threshold of crossed) {
      const alertKey = `quota:alert:${meta.key}:${period}:${threshold}`;
      if (await this.store.markAlertIfNew(alertKey, ttlSec)) {
        highestNew = threshold;
      }
    }
    if (highestNew === null) return;

    const mail = renderQuotaAlertEmail({
      serviceLabel: meta.label,
      unit: meta.unit,
      windowLabel: meta.windowLabel,
      used: status.used,
      limit: status.limit,
      remaining: status.remaining,
      pct: status.pct,
      threshold: highestNew,
      dashboardUrl: `${this.deps.config.PUBLIC_URL.replace(/\/$/, '')}/operator`,
      platformName: this.deps.config.PLATFORM_NAME,
    });

    for (const to of this.recipients) {
      try {
        await this.deps.mailer.send({ to, ...mail });
      } catch (err) {
        this.deps.log.error({ err, to, quotaKey: meta.key, threshold: highestNew }, 'failed to send quota alert email');
      }
    }
  }
}

/** Wraps a Mailer so every non-alert email increments the daily email quota. */
export function withMailerQuota(inner: Mailer, quotas: Pick<QuotaAlertService, 'record'>): Mailer {
  return {
    async send(mail: Mail) {
      await inner.send(mail);
      await quotas.record('email', 1);
    },
  };
}

/** Wraps an EmailProvider so every outreach/campaign send increments the daily email quota. */
export function withEmailProviderQuota(inner: EmailProvider, quotas: Pick<QuotaAlertService, 'record'>): EmailProvider {
  return {
    async send(msg: OutboundEmail, opts: { idempotencyKey: string }) {
      const res = await inner.send(msg, opts);
      await quotas.record('email', 1);
      return res;
    },
  };
}

import type { OpenSeoClient } from './openseo';

/** Authority numbers from the vendor's own index. NOT Moz DA/PA: labelled "Rank" and "Spam score" everywhere. */
export interface DomainMetrics {
  /** 0-100 domain rank (higher = stronger). */
  rank: number;
  /** 0-100 spam score of the site itself (lower = cleaner). */
  spamScore: number;
  backlinks: number;
  referringDomains: number;
  /** ISO time the numbers were fetched. */
  fetchedAt: string;
}

export interface MetricsResult {
  metrics: DomainMetrics | null;
  fromCache: boolean;
}

export interface MetricsProvider {
  getMetrics(domain: string): Promise<MetricsResult>;
}

export interface MetricsCache {
  get(domain: string): Promise<DomainMetrics | null>;
  put(domain: string, metrics: DomainMetrics, ttlMs: number): Promise<void>;
}

export const METRICS_TTL_MS = 30 * 24 * 3600 * 1000;

export class InMemoryMetricsCache implements MetricsCache {
  private readonly m = new Map<string, { v: DomainMetrics; exp: number }>();
  async get(domain: string) {
    const e = this.m.get(domain);
    return e && e.exp > Date.now() ? e.v : null;
  }
  async put(domain: string, v: DomainMetrics, ttlMs: number) {
    this.m.set(domain, { v, exp: Date.now() + ttlMs });
  }
}

const n = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/** Reads `get_backlinks_overview`. Anything unexpected becomes "no metrics" (the site is then not shown), never a guess. */
export function parseBacklinksOverview(sc: unknown, now = new Date()): DomainMetrics | null {
  const summary = (sc as { overview?: { overview?: { summary?: Record<string, unknown> } } } | null)?.overview?.overview?.summary;
  if (!summary) return null;
  const rank = n(summary['rank']);
  const spam = n(summary['targetSpamScore']);
  if (rank === null || spam === null) return null;
  return { rank, spamScore: spam, backlinks: n(summary['backlinks']) ?? 0, referringDomains: n(summary['referringDomains']) ?? 0, fetchedAt: now.toISOString() };
}

export class OpenSeoMetricsProvider implements MetricsProvider {
  constructor(private readonly client: Pick<OpenSeoClient, 'callTool'>) {}
  async getMetrics(domain: string): Promise<MetricsResult> {
    const sc = await this.client.callTool('get_backlinks_overview', { target: domain });
    return { metrics: parseBacklinksOverview(sc), fromCache: false };
  }
}

/** Shared 30-day cache in front of any provider: one paid lookup per site per month, across all users. */
export class CachedMetricsProvider implements MetricsProvider {
  constructor(
    private readonly inner: MetricsProvider,
    private readonly cache: MetricsCache,
    private readonly ttlMs = METRICS_TTL_MS,
  ) {}
  async getMetrics(domain: string): Promise<MetricsResult> {
    const hit = await this.cache.get(domain);
    if (hit) return { metrics: hit, fromCache: true };
    const res = await this.inner.getMetrics(domain);
    if (res.metrics) await this.cache.put(domain, res.metrics, this.ttlMs);
    return res;
  }
}

export interface QualityThresholds {
  minRank: number;
  maxSpam: number;
}

export function passesQuality(m: DomainMetrics, t: QualityThresholds): boolean {
  return m.rank >= t.minRank && m.spamScore <= t.maxSpam;
}

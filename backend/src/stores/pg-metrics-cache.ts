import { schema, type Db } from '@linktuno/db';
import type { DomainMetrics, MetricsCache } from '@linktuno/providers';
import { and, eq, gt } from 'drizzle-orm';

/** Shared 30-day metrics cache in `domain_cache` under a `metrics:` key (purged with the other expired cache rows). */
export class PgMetricsCache implements MetricsCache {
  constructor(private readonly db: Db) {}

  async get(domain: string): Promise<DomainMetrics | null> {
    const rows = await this.db
      .select({ payload: schema.domainCache.payload })
      .from(schema.domainCache)
      .where(and(eq(schema.domainCache.domain, `metrics:${domain}`), gt(schema.domainCache.expiresAt, new Date())))
      .limit(1);
    return (rows[0]?.payload as DomainMetrics | undefined) ?? null;
  }

  async put(domain: string, metrics: DomainMetrics, ttlMs: number): Promise<void> {
    const expiresAt = new Date(Date.now() + ttlMs);
    await this.db
      .insert(schema.domainCache)
      .values({ domain: `metrics:${domain}`, payload: metrics, expiresAt })
      .onConflictDoUpdate({ target: schema.domainCache.domain, set: { payload: metrics, expiresAt } });
  }
}

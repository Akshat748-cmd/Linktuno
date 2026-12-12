import type { PublisherCatalogHint } from '@linktuno/shared-types';
import type { Pool } from 'pg';

export interface PublisherCatalogEntry extends PublisherCatalogHint {
  domain: string;
  exchangeWantUrl: string | null;
  notes: string | null;
}

interface CatalogRow {
  domain: string;
  accepts_paid: boolean;
  paid_price_minor: string | null;
  currency: 'INR' | 'USD';
  accepts_exchange: boolean;
  exchange_want_url: string | null;
  accepts_free: boolean;
  turnaround_days: number | null;
  notes: string | null;
}

const toEntry = (r: CatalogRow): PublisherCatalogEntry => ({
  domain: r.domain,
  acceptsPaid: r.accepts_paid,
  paidPriceMinor: r.paid_price_minor === null ? null : Number(r.paid_price_minor),
  currency: r.currency,
  acceptsExchange: r.accepts_exchange,
  exchangeWantUrl: r.exchange_want_url,
  acceptsFree: r.accepts_free,
  turnaroundDays: r.turnaround_days,
  notes: r.notes,
});

export class PublisherCatalogRepo {
  constructor(private readonly pool: Pool) {}

  async get(domain: string): Promise<PublisherCatalogEntry | null> {
    const d = domain.trim().toLowerCase();
    const r = await this.pool.query<CatalogRow>('select * from publisher_catalog where domain = $1', [d]);
    return r.rows[0] ? toEntry(r.rows[0]) : null;
  }

  async getMany(domains: string[]): Promise<Map<string, PublisherCatalogHint>> {
    const clean = [...new Set(domains.map((d) => d.trim().toLowerCase()).filter(Boolean))];
    const map = new Map<string, PublisherCatalogHint>();
    if (clean.length === 0) return map;
    const r = await this.pool.query<CatalogRow>('select * from publisher_catalog where domain = any($1::text[])', [clean]);
    for (const row of r.rows) {
      const e = toEntry(row);
      map.set(e.domain, {
        acceptsPaid: e.acceptsPaid,
        paidPriceMinor: e.paidPriceMinor,
        currency: e.currency,
        acceptsExchange: e.acceptsExchange,
        acceptsFree: e.acceptsFree,
        turnaroundDays: e.turnaroundDays,
      });
    }
    return map;
  }

  async upsert(input: {
    domain: string;
    acceptsPaid?: boolean;
    paidPriceMinor?: number | null;
    currency?: 'INR' | 'USD';
    acceptsExchange?: boolean;
    exchangeWantUrl?: string | null;
    acceptsFree?: boolean;
    turnaroundDays?: number | null;
    notes?: string | null;
  }): Promise<PublisherCatalogEntry> {
    const domain = input.domain.trim().toLowerCase();
    const existing = await this.get(domain);
    const acceptsPaid = input.acceptsPaid ?? existing?.acceptsPaid ?? false;
    const paidPriceMinor = input.paidPriceMinor !== undefined ? input.paidPriceMinor : (existing?.paidPriceMinor ?? null);
    const currency = input.currency ?? existing?.currency ?? 'INR';
    const acceptsExchange = input.acceptsExchange ?? existing?.acceptsExchange ?? false;
    const exchangeWantUrl = input.exchangeWantUrl !== undefined ? input.exchangeWantUrl : (existing?.exchangeWantUrl ?? null);
    const acceptsFree = input.acceptsFree ?? existing?.acceptsFree ?? false;
    const turnaroundDays = input.turnaroundDays !== undefined ? input.turnaroundDays : (existing?.turnaroundDays ?? null);
    const notes = input.notes !== undefined ? input.notes : (existing?.notes ?? null);

    const r = await this.pool.query<CatalogRow>(
      `insert into publisher_catalog (
        domain, accepts_paid, paid_price_minor, currency, accepts_exchange, exchange_want_url, accepts_free, turnaround_days, notes, updated_at
      ) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,now())
      on conflict (domain) do update set
        accepts_paid = excluded.accepts_paid,
        paid_price_minor = excluded.paid_price_minor,
        currency = excluded.currency,
        accepts_exchange = excluded.accepts_exchange,
        exchange_want_url = excluded.exchange_want_url,
        accepts_free = excluded.accepts_free,
        turnaround_days = excluded.turnaround_days,
        notes = excluded.notes,
        updated_at = now()
      returning *`,
      [domain, acceptsPaid, paidPriceMinor, currency, acceptsExchange, exchangeWantUrl, acceptsFree, turnaroundDays, notes],
    );
    return toEntry(r.rows[0] as CatalogRow);
  }
}

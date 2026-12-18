import {
  canOrderTransition, computeQuote, hold, refundHold, refundReleased, release, type FeePolicy, type LedgerCurrency, type OrderStatus, type Quote,
} from '@linktuno/core';
import type { Pool, PoolClient } from 'pg';
import { PgLedgerRepo } from '../stores/pg-ledger-repo';

export type Actor = 'customer' | 'operator' | 'publisher' | 'system';

export type OrderKind = 'paid' | 'exchange' | 'free';

export interface Order {
  id: string;
  userId: string;
  domain: string;
  analysisId: string | null;
  kind: OrderKind;
  status: OrderStatus;
  currency: LedgerCurrency;
  publisherPrice: number | null;
  fee: number | null;
  total: number | null;
  liveUrl: string | null;
  targetUrl: string | null;
  budget: number | null;
  exchangeUrls: string[];
  pitchTopics: string[];
  sampleUrls: string[];
  acceptedTopic: string | null;
  anchorText: string | null;
  articleBrief: string | null;
  contactEmailOverride: string | null;
  createdAt?: string;
}

export class OrderError extends Error {
  constructor(
    readonly code: 'NOT_FOUND' | 'FORBIDDEN' | 'BAD_TRANSITION' | 'NO_QUOTE' | 'INSUFFICIENT_FUNDS' | 'BAD_INPUT',
    message: string,
  ) {
    super(message);
  }
}

interface Row {
  id: string; user_id: string; domain: string; analysis_id: string | null; kind: string; status: OrderStatus; currency: LedgerCurrency;
  publisher_price: string | null; fee: string | null; total: string | null; live_url: string | null; target_url: string | null; budget: string | null; exchange_urls: unknown;
  pitch_topics?: unknown; sample_urls?: unknown; accepted_topic?: string | null;
  anchor_text?: string | null; article_brief?: string | null;
  contact_email_override?: string | null;
  created_at?: Date | string;
}
const strList = (v: unknown): string[] => (Array.isArray(v) ? v.filter((u): u is string => typeof u === 'string') : []);
const toOrder = (r: Row): Order => ({
  id: r.id, userId: r.user_id, domain: r.domain, analysisId: r.analysis_id, kind: r.kind as Order['kind'], status: r.status, currency: r.currency,
  publisherPrice: r.publisher_price === null ? null : Number(r.publisher_price),
  fee: r.fee === null ? null : Number(r.fee),
  total: r.total === null ? null : Number(r.total),
  liveUrl: r.live_url, targetUrl: r.target_url,
  budget: r.budget === null ? null : Number(r.budget),
  exchangeUrls: strList(r.exchange_urls),
  pitchTopics: strList(r.pitch_topics),
  sampleUrls: strList(r.sample_urls),
  acceptedTopic: r.accepted_topic ?? null,
  anchorText: r.anchor_text ?? null,
  articleBrief: r.article_brief ?? null,
  contactEmailOverride: r.contact_email_override ?? null,
  createdAt: r.created_at ? new Date(r.created_at).toISOString() : undefined,
});

export interface LinkCheckOptions {
  /** Paid placements may carry rel="sponsored" per Google Spam Policies; editorial/exchange links must stay plain followed links. */
  allowSponsored?: boolean;
  /** When set, `liveUrl` and its final redirect host must belong to this publisher domain (exact or subdomain). */
  expectedHost?: string;
}

/** Called by `verifyAndRelease`: true only if our own check sees the link live on the publisher's page. */
export type LinkChecker = (liveUrl: string, targetUrl: string, anchorText?: string | null, opts?: LinkCheckOptions) => Promise<boolean>;

/**
 * The only place that changes an order's status. Every change: locks the order row, checks the state machine,
 * moves money through the ledger when the state demands it, and writes an event, all in ONE database transaction,
 * so an order can never say "held" without the money being held (or the other way round).
 */
export class OrderService {
  private readonly ledger: PgLedgerRepo;
  constructor(
    private readonly pool: Pool,
    private readonly policy: FeePolicy,
  ) {
    this.ledger = new PgLedgerRepo(pool);
  }

  async create(a: {
    userId: string;
    domain: string;
    kind?: OrderKind;
    currency?: LedgerCurrency;
    analysisId?: string;
    targetUrl?: string;
    budget?: number;
    exchangeUrls?: string[];
    pitchTopics?: string[];
    sampleUrls?: string[];
    anchorText?: string | null;
    articleBrief?: string | null;
    contactEmailOverride?: string | null;
  }): Promise<Order> {
    const domain = a.domain.trim().toLowerCase();
    if (!domain) throw new OrderError('BAD_INPUT', 'domain is required');
    const r = await this.pool.query<Row>(
      'insert into orders (user_id, domain, kind, currency, analysis_id, target_url, budget, exchange_urls, pitch_topics, sample_urls, anchor_text, article_brief, contact_email_override) values ($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9::jsonb,$10::jsonb,$11,$12,$13) returning *',
      [
        a.userId,
        domain,
        a.kind ?? 'paid',
        a.currency ?? 'INR',
        a.analysisId ?? null,
        a.targetUrl ?? null,
        a.budget ?? null,
        JSON.stringify(a.exchangeUrls ?? []),
        JSON.stringify(a.pitchTopics ?? []),
        JSON.stringify(a.sampleUrls ?? []),
        a.anchorText?.trim() || null,
        a.articleBrief?.trim() || null,
        a.contactEmailOverride?.trim().toLowerCase() || null,
      ],
    );
    const order = toOrder(r.rows[0] as Row);
    await this.pool.query("insert into order_events (order_id, to_status, actor) values ($1,'matched','system')", [order.id]);
    return order;
  }

  async get(orderId: string, userId?: string): Promise<Order> {
    const r = await this.pool.query<Row>('select * from orders where id = $1', [orderId]);
    const row = r.rows[0];
    if (!row || (userId && row.user_id !== userId)) throw new OrderError('NOT_FOUND', 'Order not found');
    return toOrder(row);
  }

  async listForUser(userId: string): Promise<Order[]> {
    const r = await this.pool.query<Row>('select * from orders where user_id = $1 order by created_at desc limit 200', [userId]);
    return r.rows.map(toOrder);
  }

  async listByStatus(status?: OrderStatus): Promise<Order[]> {
    const r = status
      ? await this.pool.query<Row>('select * from orders where status = $1 order by updated_at desc limit 200', [status])
      : await this.pool.query<Row>('select * from orders order by updated_at desc limit 200');
    return r.rows.map(toOrder);
  }

  async events(orderId: string): Promise<{ from: OrderStatus | null; to: OrderStatus; actor: string; note: string | null; at: string }[]> {
    const r = await this.pool.query('select from_status, to_status, actor, note, created_at from order_events where order_id = $1 order by created_at, id', [orderId]);
    return r.rows.map((e) => ({ from: e.from_status, to: e.to_status, actor: e.actor, note: e.note, at: new Date(e.created_at).toISOString() }));
  }

  /** The customer edits anchor text and article brief until the publisher has published (the live page is then fixed). */
  async setBrief(orderId: string, userId: string, brief: { anchorText?: string | null; articleBrief?: string | null }): Promise<Order> {
    const o = await this.get(orderId, userId);
    if (!['matched', 'contacted', 'quoted', 'approved', 'held'].includes(o.status)) {
      throw new OrderError('BAD_TRANSITION', `The brief can no longer be changed (order is ${o.status}).`);
    }
    const anchor = brief.anchorText === undefined ? o.anchorText : brief.anchorText?.trim() || null;
    const text = brief.articleBrief === undefined ? o.articleBrief : brief.articleBrief?.trim() || null;
    const r = await this.pool.query<Row>('update orders set anchor_text = $2, article_brief = $3, updated_at = now() where id = $1 returning *', [orderId, anchor, text]);
    return toOrder(r.rows[0] as Row);
  }

  /** Idempotent: outreach may already have marked it (the operator can also mark it after contacting the publisher by hand). */
  async contacted(orderId: string): Promise<Order> {
    const cur = await this.get(orderId);
    if (cur.status === 'contacted') return cur;
    return this.step(orderId, 'contacted', 'system');
  }

  /** The publisher (or operator on their behalf) names a price. 0 means "link exchange" or "free editorial". */
  async recordQuote(
    orderId: string,
    publisherPrice: number,
    actor: Actor = 'operator',
    opts: { acceptedTopic?: string | null; note?: string } = {},
  ): Promise<Order> {
    return this.step(orderId, 'quoted', actor, {
      ...(opts.note ? { note: opts.note } : {}),
      before: (o) => {
        if ((o.kind === 'exchange' || o.kind === 'free') && publisherPrice !== 0) {
          throw new OrderError('BAD_INPUT', `A ${o.kind === 'exchange' ? 'link exchange' : 'free editorial'} order has no price`);
        }
      },
      patch: (o) => {
        const q = this.quoteOf(publisherPrice, o.currency);
        return {
          publisher_price: q.publisherPrice,
          fee: q.fee,
          total: q.total,
          ...(opts.acceptedTopic !== undefined ? { accepted_topic: opts.acceptedTopic } : {}),
        };
      },
    });
  }

  /** Customer approves the quote: the money is held in the same transaction. Fails with INSUFFICIENT_FUNDS and changes nothing. */
  async approve(orderId: string, userId: string): Promise<Order> {
    return this.withOrder(orderId, async (c, o) => {
      this.requireOwner(o, userId);
      this.assertTransition(o.status, 'approved');
      const q = this.requireQuote(o);
      await this.event(c, o, 'approved', 'customer');
      await c.query("update orders set status = 'approved' where id = $1", [o.id]);
      await this.event(c, { ...o, status: 'approved' }, 'held', 'system');
      if (q.total > 0) {
        try {
          await this.ledger.appendOn(c, hold({ userId: o.userId, orderId: o.id, quote: q, currency: o.currency }));
        } catch (e) {
          if (e instanceof Error && 'code' in e && (e as { code: string }).code === 'INSUFFICIENT_FUNDS') throw new OrderError('INSUFFICIENT_FUNDS', 'Not enough balance in your wallet');
          throw e;
        }
      }
      await c.query("update orders set status = 'held' where id = $1", [o.id]);
    });
  }

  async markPublished(orderId: string, liveUrl: string, actor: Actor = 'operator'): Promise<Order> {
    let url: URL;
    try {
      url = new URL(liveUrl);
    } catch {
      throw new OrderError('BAD_INPUT', 'liveUrl must be a valid URL');
    }
    if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new OrderError('BAD_INPUT', 'liveUrl must be http(s)');
    return this.step(orderId, 'published', actor, { patch: () => ({ live_url: url.toString() }) });
  }

  /**
   * Runs OUR link check. Pass: verified, then released (publisher credited, fee kept). Fail: failed_verification and the
   * customer's hold is refunded in full. The checker runs outside the database transaction (it does network I/O).
   */
  async verifyAndRelease(orderId: string, check: LinkChecker, opts?: { requirePublisherDomain?: boolean }): Promise<Order> {
    const o = await this.get(orderId);
    if (o.status !== 'published') throw new OrderError('BAD_TRANSITION', `Cannot verify an order that is ${o.status}`);
    if (!o.liveUrl || !o.targetUrl) throw new OrderError('BAD_INPUT', 'Order needs liveUrl and targetUrl');
    let ok = false;
    try {
      ok = await check(o.liveUrl, o.targetUrl, o.anchorText, {
        allowSponsored: o.kind === 'paid',
        ...(opts?.requirePublisherDomain ? { expectedHost: o.domain } : {}),
      });
    } catch {
      ok = false;
    }
    return this.withOrder(orderId, async (c, cur) => {
      this.assertTransition(cur.status, ok ? 'verified' : 'failed_verification');
      const q = this.requireQuote(cur);
      if (!ok) {
        await this.event(c, cur, 'failed_verification', 'system', 'link not found');
        if (q.total > 0) await this.ledger.appendOn(c, refundHold({ userId: cur.userId, orderId: cur.id, quote: q, currency: cur.currency }));
        await c.query("update orders set status = 'failed_verification' where id = $1", [cur.id]);
        return;
      }
      await this.event(c, cur, 'verified', 'system');
      await this.event(c, { ...cur, status: 'verified' }, 'released', 'system');
      if (q.total > 0) await this.ledger.appendOn(c, release({ userId: cur.userId, publisherId: cur.domain, orderId: cur.id, quote: q, currency: cur.currency }));
      await c.query("update orders set status = 'released' where id = $1", [cur.id]);
    });
  }

  /** declined / expired / cancelled: refunds the hold if money is held. */
  async close(orderId: string, to: 'declined' | 'expired' | 'cancelled', actor: Actor, userId?: string): Promise<Order> {
    return this.withOrder(orderId, async (c, o) => {
      if (userId) this.requireOwner(o, userId);
      this.assertTransition(o.status, to);
      const wasHeld = o.status === 'held' || o.status === 'published';
      await this.event(c, o, to, actor);
      if (wasHeld && (o.total ?? 0) > 0) await this.ledger.appendOn(c, refundHold({ userId: o.userId, orderId: o.id, quote: this.requireQuote(o), currency: o.currency }));
      await c.query('update orders set status = $2 where id = $1', [o.id, to]);
    });
  }

  /** Link removed after release: reverse the release. */
  async refundAfterRelease(orderId: string, note: string): Promise<Order> {
    return this.withOrder(orderId, async (c, o) => {
      this.assertTransition(o.status, 'refunded');
      const q = this.requireQuote(o);
      await this.event(c, o, 'refunded', 'operator', note);
      if (q.total > 0) await this.ledger.appendOn(c, refundReleased({ userId: o.userId, publisherId: o.domain, orderId: o.id, quote: q, currency: o.currency }));
      await c.query("update orders set status = 'refunded' where id = $1", [o.id]);
    });
  }

  // ───────── internals ─────────

  private quoteOf(price: number, currency: LedgerCurrency = 'INR'): Quote {
    try {
      return computeQuote(price, this.policy, currency);
    } catch {
      throw new OrderError('BAD_INPUT', 'Price must be a whole number of minor units');
    }
  }
  private requireQuote(o: Order): Quote {
    if (o.publisherPrice === null || o.fee === null || o.total === null) throw new OrderError('NO_QUOTE', 'Order has no quote yet');
    return { publisherPrice: o.publisherPrice, fee: o.fee, total: o.total };
  }
  private requireOwner(o: Order, userId: string) {
    if (o.userId !== userId) throw new OrderError('NOT_FOUND', 'Order not found'); // do not reveal other users' orders
  }
  private assertTransition(from: OrderStatus, to: OrderStatus) {
    if (!canOrderTransition(from, to)) throw new OrderError('BAD_TRANSITION', `Cannot go from ${from} to ${to}`);
  }
  private async event(c: PoolClient, o: Order, to: OrderStatus, actor: Actor, note?: string) {
    await c.query('insert into order_events (order_id, from_status, to_status, actor, note) values ($1,$2,$3,$4,$5)', [o.id, o.status, to, actor, note ?? null]);
  }

  private async step(orderId: string, to: OrderStatus, actor: Actor, opts: { before?: (o: Order) => void; patch?: (o: Order) => Record<string, unknown>; note?: string } = {}): Promise<Order> {
    return this.withOrder(orderId, async (c, o) => {
      this.assertTransition(o.status, to);
      opts.before?.(o);
      const patch = { ...(opts.patch?.(o) ?? {}), status: to };
      const keys = Object.keys(patch);
      await c.query(`update orders set ${keys.map((k, i) => `${k} = $${i + 2}`).join(', ')} where id = $1`, [o.id, ...keys.map((k) => (patch as Record<string, unknown>)[k])]);
      await this.event(c, o, to, actor, opts.note);
    });
  }

  /** Locks the order row for the duration of `fn`, commits on success, rolls back (including any money move) on error. */
  private async withOrder(orderId: string, fn: (c: PoolClient, o: Order) => Promise<void>): Promise<Order> {
    const c = await this.pool.connect();
    try {
      await c.query('begin');
      const r = await c.query<Row>('select * from orders where id = $1 for update', [orderId]);
      if (!r.rows[0]) throw new OrderError('NOT_FOUND', 'Order not found');
      await fn(c, toOrder(r.rows[0]));
      const after = await c.query<Row>('select * from orders where id = $1', [orderId]);
      await c.query('commit');
      return toOrder(after.rows[0] as Row);
    } catch (e) {
      await c.query('rollback').catch(() => undefined);
      throw e;
    } finally {
      c.release();
    }
  }
}

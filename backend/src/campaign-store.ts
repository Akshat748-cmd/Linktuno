import { randomUUID } from 'node:crypto';
import { canTransition, CAMPAIGN_TARGET_TRANSITIONS, type CampaignTargetStatus } from '@linktuno/core';

export interface NewCampaignTarget {
  targetId: string;
  domain: string;
  priceMinor: number;
  recipientEmailHash: string;
  hashKid: number;
  unsubscribeToken: string;
  status: 'queued' | 'skipped_duplicate';
}

export interface NewCampaign {
  userId: string;
  analysisId: string;
  currency: 'INR' | 'USD';
  linkExchangeEnabled: boolean;
  linkExchangeUrls: string[];
  subject: string;
  body: string;
  replyTo: string;
  categoryDefaultsMinor: Record<string, number>;
  targets: NewCampaignTarget[];
}

export interface StoredCampaignTarget {
  id: string;
  targetId: string;
  domain: string;
  priceMinor: number;
  status: string;
}

export interface StoredCampaign {
  id: string;
  userId: string;
  analysisId: string;
  currency: 'INR' | 'USD';
  linkExchangeEnabled: boolean;
  linkExchangeUrls: string[];
  subject: string;
  body: string;
  replyTo: string;
  status: 'draft' | 'sending' | 'completed';
  createdAt: Date;
  sentAt: Date | null;
  targets: StoredCampaignTarget[];
}

export interface SendContext {
  id: string;
  campaignId: string;
  userId: string;
  analysisId: string;
  targetId: string;
  domain: string;
  priceMinor: number;
  recipientEmailHash: string;
  unsubscribeToken: string;
  attempts: number;
  campaign: Pick<StoredCampaign, 'subject' | 'body' | 'currency' | 'linkExchangeEnabled' | 'linkExchangeUrls' | 'replyTo'> & { sentAt: Date };
}

export type SendResult =
  | { ok: true; queuedIds: string[]; skipped: number; remaining: number }
  | { ok: false; reason: 'NOT_FOUND' | 'FORBIDDEN' | 'NOT_DRAFT' }
  | { ok: false; reason: 'QUOTA'; remaining: number };

export interface DeliverRules {
  /** No recipient may be emailed by anyone more than once in this many days. */
  recentAnyDays: number;
  /** The same user may not email the same recipient more than once in this many days. */
  recentSameUserDays: number;
}

export type DeliverResult = { outcome: 'sent'; messageId: string } | { outcome: 'skipped_suppressed' | 'skipped_recent' };

export type EmailEventType = 'delivered' | 'bounce_hard' | 'bounce_soft' | 'complaint';

export interface EventResult {
  /** false when this provider event id was already processed (idempotent replay). */
  fresh: boolean;
  userId: string | null;
}

export interface UnsubscribeInfo {
  recipientEmailHash: string;
  hashKid: number;
  /** Target domain, shown on the confirmation page. */
  domain: string;
}

export interface CampaignStore {
  create(input: NewCampaign): Promise<StoredCampaign>;
  get(id: string): Promise<StoredCampaign | null>;
  /** Emails already reserved by this user for the given UTC day (quota ledger). */
  reservedToday(userId: string, dayUtc: string): Promise<number>;

  /**
   * Atomic send: lock the user, check quota, draft -> sending (0 rows => NOT_DRAFT), reserve quota and, when
   * `useOutbox`, write one outbox row per queued recipient in the SAME transaction.
   */
  send(req: { userId: string; campaignId: string; cap: number; dayUtc: string; useOutbox: boolean }): Promise<SendResult>;

  /** Worker: atomically queued -> sending. null when someone else already took it / it is no longer queued. */
  claimForSending(campaignTargetId: string): Promise<SendContext | null>;
  /**
   * Worker: under a per-recipient lock (ADR-005) check suppression and recent contact, then call `send` and mark sent.
   * Skips refund the reserved quota. If `send` throws, nothing is marked and the error propagates.
   */
  deliver(ctx: SendContext, send: () => Promise<{ messageId: string }>, rules: DeliverRules): Promise<DeliverResult>;
  /** sending -> queued so a retry can run. */
  releaseForRetry(campaignTargetId: string): Promise<void>;
  /** sending -> failed, refunds the reserved quota. */
  fail(ctx: SendContext, error: string): Promise<void>;
  /** campaign -> completed when no target is queued or sending (FR-S10). Returns whether it completed. */
  completeIfDone(campaignId: string): Promise<boolean>;
  /** Reaper: rows stuck in `sending` since before `before` go back to queued; returns their ids (+ outbox rows when asked). */
  reapStuck(before: Date, useOutbox: boolean): Promise<string[]>;

  isSuppressed(emailHash: string): Promise<boolean>;
  suppress(emailHash: string, kid: number, reason: 'unsubscribed' | 'hard_bounce' | 'complaint'): Promise<void>;
  findByUnsubscribeToken(token: string): Promise<UnsubscribeInfo | null>;

  /** Webhook: idempotent by provider event id; applies monotonic status changes and suppression. */
  recordEvent(ev: { providerEventId: string; providerMessageId: string; type: EmailEventType; raw: unknown }): Promise<EventResult>;
  /** Last 30 days: how this user's sending is performing (for auto-suspension). */
  userHealth(userId: string, since: Date): Promise<{ sent: number; hardBounces: number; complaints: number }>;
}

export class InMemoryCampaignStore implements CampaignStore {
  private rows = new Map<string, StoredCampaign>();
  private meta = new Map<string, { campaignId: string; hash: string; kid: number; token: string; sentAt: Date | null; startedAt: Date | null; attempts: number; providerMessageId: string | null; error: string | null }>();
  private ledger = new Map<string, { reserved: number; consumed: number }>();
  private suppression = new Map<string, string>();
  private events = new Map<string, unknown>();
  private locks = new Map<string, Promise<unknown>>();
  private deliveredEvents = new Map<string, { type: EmailEventType; campaignTargetId: string | null }>();

  private key(userId: string, day: string) {
    return `${userId}|${day}`;
  }

  async create(input: NewCampaign): Promise<StoredCampaign> {
    const row: StoredCampaign = {
      id: randomUUID(),
      userId: input.userId,
      analysisId: input.analysisId,
      currency: input.currency,
      linkExchangeEnabled: input.linkExchangeEnabled,
      linkExchangeUrls: [...input.linkExchangeUrls],
      subject: input.subject,
      body: input.body,
      replyTo: input.replyTo,
      status: 'draft',
      createdAt: new Date(),
      sentAt: null,
      targets: input.targets.map((t) => ({ id: randomUUID(), targetId: t.targetId, domain: t.domain, priceMinor: t.priceMinor, status: t.status })),
    };
    row.targets.forEach((t, i) => {
      const src = input.targets[i] as NewCampaignTarget;
      this.meta.set(t.id, { campaignId: row.id, hash: src.recipientEmailHash, kid: src.hashKid, token: src.unsubscribeToken, sentAt: null, startedAt: null, attempts: 0, providerMessageId: null, error: null });
    });
    this.rows.set(row.id, row);
    return structuredClone(row);
  }

  async get(id: string): Promise<StoredCampaign | null> {
    const r = this.rows.get(id);
    return r ? structuredClone(r) : null;
  }

  async reservedToday(userId: string, dayUtc: string): Promise<number> {
    return this.ledger.get(this.key(userId, dayUtc))?.reserved ?? 0;
  }

  async send(req: { userId: string; campaignId: string; cap: number; dayUtc: string; useOutbox: boolean }): Promise<SendResult> {
    // Everything below is synchronous, so it is atomic with respect to other requests on the event loop.
    const c = this.rows.get(req.campaignId);
    if (!c) return { ok: false, reason: 'NOT_FOUND' };
    if (c.userId !== req.userId) return { ok: false, reason: 'FORBIDDEN' };
    if (c.status !== 'draft') return { ok: false, reason: 'NOT_DRAFT' };
    const queued = c.targets.filter((t) => t.status === 'queued');
    const led = this.ledger.get(this.key(req.userId, req.dayUtc)) ?? { reserved: 0, consumed: 0 };
    const remaining = Math.max(0, req.cap - led.reserved);
    if (queued.length > remaining) return { ok: false, reason: 'QUOTA', remaining };
    c.status = queued.length > 0 ? 'sending' : 'completed';
    c.sentAt = new Date();
    led.reserved += queued.length;
    this.ledger.set(this.key(req.userId, req.dayUtc), led);
    return { ok: true, queuedIds: queued.map((t) => t.id), skipped: c.targets.length - queued.length, remaining: remaining - queued.length };
  }

  private find(ctId: string) {
    for (const c of this.rows.values()) {
      const t = c.targets.find((x) => x.id === ctId);
      if (t) return { c, t, m: this.meta.get(ctId) as NonNullable<ReturnType<typeof this.meta.get>> };
    }
    return null;
  }

  async claimForSending(ctId: string): Promise<SendContext | null> {
    const f = this.find(ctId);
    if (!f || f.t.status !== 'queued' || f.c.status !== 'sending') return null;
    f.t.status = 'sending';
    f.m.startedAt = new Date();
    f.m.attempts += 1;
    return {
      id: f.t.id,
      campaignId: f.c.id,
      userId: f.c.userId,
      analysisId: f.c.analysisId,
      targetId: f.t.targetId,
      domain: f.t.domain,
      priceMinor: f.t.priceMinor,
      recipientEmailHash: f.m.hash,
      unsubscribeToken: f.m.token,
      attempts: f.m.attempts,
      campaign: {
        subject: f.c.subject,
        body: f.c.body,
        currency: f.c.currency,
        linkExchangeEnabled: f.c.linkExchangeEnabled,
        linkExchangeUrls: [...f.c.linkExchangeUrls],
        replyTo: f.c.replyTo,
        sentAt: f.c.sentAt ?? new Date(),
      },
    };
  }

  private async withLock<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.locks.get(key) ?? Promise.resolve();
    const run = prev.then(fn, fn);
    this.locks.set(key, run.catch(() => undefined));
    return run;
  }

  private refund(c: StoredCampaign) {
    const day = (c.sentAt ?? new Date()).toISOString().slice(0, 10);
    const led = this.ledger.get(this.key(c.userId, day));
    if (led && led.reserved > 0) led.reserved -= 1;
  }

  async deliver(ctx: SendContext, send: () => Promise<{ messageId: string }>, rules: DeliverRules): Promise<DeliverResult> {
    return this.withLock(ctx.recipientEmailHash, async () => {
      const f = this.find(ctx.id);
      if (!f) throw new Error('campaign target vanished');
      const skip = (outcome: 'skipped_suppressed' | 'skipped_recent'): DeliverResult => {
        f.t.status = outcome;
        this.refund(f.c);
        return { outcome };
      };
      if (this.suppression.has(ctx.recipientEmailHash)) return skip('skipped_suppressed');
      const now = Date.now();
      for (const [id, m] of this.meta) {
        if (id === ctx.id || m.hash !== ctx.recipientEmailHash || !m.sentAt) continue;
        const owner = this.rows.get(m.campaignId)?.userId;
        const age = now - m.sentAt.getTime();
        if (age < rules.recentAnyDays * 86_400_000 || (owner === ctx.userId && age < rules.recentSameUserDays * 86_400_000)) {
          return skip('skipped_recent');
        }
      }
      const res = await send();
      f.t.status = 'sent';
      f.m.sentAt = new Date();
      f.m.providerMessageId = res.messageId;
      const day = (f.c.sentAt ?? new Date()).toISOString().slice(0, 10);
      const led = this.ledger.get(this.key(f.c.userId, day));
      if (led) led.consumed += 1;
      return { outcome: 'sent', messageId: res.messageId };
    });
  }

  async releaseForRetry(ctId: string): Promise<void> {
    const f = this.find(ctId);
    if (f && f.t.status === 'sending') f.t.status = 'queued';
  }

  async fail(ctx: SendContext, error: string): Promise<void> {
    const f = this.find(ctx.id);
    if (!f || f.t.status !== 'sending') return;
    f.t.status = 'failed';
    f.m.error = error;
    this.refund(f.c);
  }

  async completeIfDone(campaignId: string): Promise<boolean> {
    const c = this.rows.get(campaignId);
    if (!c || c.status !== 'sending') return false;
    if (c.targets.some((t) => t.status === 'queued' || t.status === 'sending')) return false;
    c.status = 'completed';
    return true;
  }

  async reapStuck(before: Date): Promise<string[]> {
    const ids: string[] = [];
    for (const c of this.rows.values()) {
      for (const t of c.targets) {
        const m = this.meta.get(t.id);
        if (t.status === 'sending' && m?.startedAt && m.startedAt < before) {
          t.status = 'queued';
          ids.push(t.id);
        }
      }
    }
    return ids;
  }

  async isSuppressed(emailHash: string): Promise<boolean> {
    return this.suppression.has(emailHash);
  }
  async suppress(emailHash: string, _kid: number, reason: string): Promise<void> {
    if (!this.suppression.has(emailHash)) this.suppression.set(emailHash, reason);
  }
  async findByUnsubscribeToken(token: string): Promise<UnsubscribeInfo | null> {
    for (const [id, m] of this.meta) {
      if (m.token === token) return { recipientEmailHash: m.hash, hashKid: m.kid, domain: this.find(id)?.t.domain ?? '' };
    }
    return null;
  }

  async recordEvent(ev: { providerEventId: string; providerMessageId: string; type: EmailEventType; raw: unknown }): Promise<EventResult> {
    if (this.events.has(ev.providerEventId)) return { fresh: false, userId: null };
    this.events.set(ev.providerEventId, ev.raw);
    let found: ReturnType<InMemoryCampaignStore['find']> = null;
    for (const [id, m] of this.meta) if (m.providerMessageId === ev.providerMessageId) found = this.find(id);
    if (!found) return { fresh: true, userId: null };
    this.deliveredEvents.set(ev.providerEventId, { type: ev.type, campaignTargetId: found.t.id });
    const next: CampaignTargetStatus | null = ev.type === 'bounce_hard' || ev.type === 'complaint' ? 'bounced' : ev.type === 'bounce_soft' ? 'failed' : null;
    if (next && canTransition(CAMPAIGN_TARGET_TRANSITIONS, found.t.status as CampaignTargetStatus, next)) found.t.status = next;
    if (ev.type === 'bounce_hard') await this.suppress(found.m.hash, found.m.kid, 'hard_bounce');
    if (ev.type === 'complaint') await this.suppress(found.m.hash, found.m.kid, 'complaint');
    return { fresh: true, userId: found.c.userId };
  }

  async userHealth(userId: string, since: Date) {
    let sent = 0;
    let hardBounces = 0;
    let complaints = 0;
    for (const c of this.rows.values()) {
      if (c.userId !== userId) continue;
      for (const t of c.targets) {
        const m = this.meta.get(t.id);
        if (m?.sentAt && m.sentAt >= since) sent += 1;
      }
    }
    for (const e of this.deliveredEvents.values()) {
      const f = e.campaignTargetId ? this.find(e.campaignTargetId) : null;
      if (!f || f.c.userId !== userId) continue;
      if (e.type === 'bounce_hard') hardBounces += 1;
      if (e.type === 'complaint') complaints += 1;
    }
    return { sent, hardBounces, complaints };
  }
}

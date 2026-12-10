import { schema, type Db } from '@linktuno/db';
import { and, eq, sql } from 'drizzle-orm';
import type {
  CampaignStore,
  DeliverResult,
  DeliverRules,
  EmailEventType,
  EventResult,
  NewCampaign,
  SendContext,
  SendResult,
  StoredCampaign,
  UnsubscribeInfo,
} from '../campaign-store';

const { campaigns, campaignTargets, categoryDefaults, targets, sendQuotaLedger, outbox, suppressionList } = schema;

const toMinor = (numeric: string): number => Math.round(Number(numeric) * 100);
const toNumeric = (minor: number): string => (minor / 100).toFixed(2);
const utcDayOf = (d: Date) => d.toISOString().slice(0, 10);

export class PgCampaignStore implements CampaignStore {
  constructor(private readonly db: Db) {}

  async create(input: NewCampaign): Promise<StoredCampaign> {
    const id = await this.db.transaction(async (tx) => {
      const [c] = await tx
        .insert(campaigns)
        .values({
          userId: input.userId,
          analysisId: input.analysisId,
          currency: input.currency,
          linkExchangeEnabled: input.linkExchangeEnabled,
          linkExchangeUrls: input.linkExchangeUrls,
          subject: input.subject,
          body: input.body,
          replyTo: input.replyTo,
        })
        .returning({ id: campaigns.id });
      if (!c) throw new Error('campaign insert failed');
      await tx.insert(campaignTargets).values(
        input.targets.map((t) => ({
          campaignId: c.id,
          targetId: t.targetId,
          price: toNumeric(t.priceMinor),
          recipientEmailHash: t.recipientEmailHash,
          hashKid: t.hashKid,
          unsubscribeToken: t.unsubscribeToken,
          status: t.status,
        })),
      );
      const defaults = Object.entries(input.categoryDefaultsMinor);
      if (defaults.length > 0) {
        await tx.insert(categoryDefaults).values(defaults.map(([category, minor]) => ({ campaignId: c.id, category, price: toNumeric(minor) })));
      }
      return c.id;
    });
    const stored = await this.get(id);
    if (!stored) throw new Error('campaign missing after insert');
    return stored;
  }

  async get(id: string): Promise<StoredCampaign | null> {
    const [c] = await this.db.select().from(campaigns).where(eq(campaigns.id, id));
    if (!c) return null;
    const rows = await this.db
      .select({ id: campaignTargets.id, targetId: campaignTargets.targetId, domain: targets.domain, price: campaignTargets.price, status: campaignTargets.status })
      .from(campaignTargets)
      .innerJoin(targets, eq(targets.id, campaignTargets.targetId))
      .where(eq(campaignTargets.campaignId, id))
      .orderBy(targets.position);
    return {
      id: c.id,
      userId: c.userId,
      analysisId: c.analysisId,
      currency: c.currency,
      linkExchangeEnabled: c.linkExchangeEnabled,
      linkExchangeUrls: c.linkExchangeUrls,
      subject: c.subject,
      body: c.body,
      replyTo: c.replyTo,
      status: c.status,
      createdAt: c.createdAt,
      sentAt: c.sentAt,
      targets: rows.map((r) => ({ id: r.id, targetId: r.targetId, domain: r.domain, priceMinor: toMinor(r.price), status: r.status })),
    };
  }

  async reservedToday(userId: string, dayUtc: string): Promise<number> {
    const [row] = await this.db
      .select({ reserved: sendQuotaLedger.reserved })
      .from(sendQuotaLedger)
      .where(and(eq(sendQuotaLedger.userId, userId), eq(sendQuotaLedger.dayUtc, dayUtc)));
    return row?.reserved ?? 0;
  }

  async send(req: { userId: string; campaignId: string; cap: number; dayUtc: string; useOutbox: boolean }): Promise<SendResult> {
    return this.db.transaction(async (tx): Promise<SendResult> => {
      // Serialises every send of this user: two concurrent /send calls cannot both pass the quota check.
      await tx.execute(sql`select id from users where id = ${req.userId}::uuid for update`);
      const [c] = await tx.select().from(campaigns).where(eq(campaigns.id, req.campaignId));
      if (!c) return { ok: false, reason: 'NOT_FOUND' };
      if (c.userId !== req.userId) return { ok: false, reason: 'FORBIDDEN' };
      if (c.status !== 'draft') return { ok: false, reason: 'NOT_DRAFT' };

      const all = await tx.select({ id: campaignTargets.id, status: campaignTargets.status }).from(campaignTargets).where(eq(campaignTargets.campaignId, c.id));
      const queued = all.filter((t) => t.status === 'queued');

      await tx.insert(sendQuotaLedger).values({ userId: req.userId, dayUtc: req.dayUtc }).onConflictDoNothing();
      const [led] = await tx
        .select({ reserved: sendQuotaLedger.reserved })
        .from(sendQuotaLedger)
        .where(and(eq(sendQuotaLedger.userId, req.userId), eq(sendQuotaLedger.dayUtc, req.dayUtc)))
        .for('update');
      const remaining = Math.max(0, req.cap - (led?.reserved ?? 0));
      if (queued.length > remaining) return { ok: false, reason: 'QUOTA', remaining };

      const upd = await tx
        .update(campaigns)
        .set({ status: queued.length > 0 ? 'sending' : 'completed', sentAt: new Date() })
        .where(and(eq(campaigns.id, c.id), eq(campaigns.userId, req.userId), eq(campaigns.status, 'draft')))
        .returning({ id: campaigns.id });
      if (upd.length === 0) return { ok: false, reason: 'NOT_DRAFT' };

      if (queued.length > 0) {
        await tx
          .update(sendQuotaLedger)
          .set({ reserved: sql`${sendQuotaLedger.reserved} + ${queued.length}` })
          .where(and(eq(sendQuotaLedger.userId, req.userId), eq(sendQuotaLedger.dayUtc, req.dayUtc)));
        if (req.useOutbox) {
          await tx.insert(outbox).values(queued.map((q) => ({ topic: 'send', dedupeKey: `send-${q.id}`, payload: { campaignTargetId: q.id } })));
        }
      }
      return { ok: true, queuedIds: queued.map((q) => q.id), skipped: all.length - queued.length, remaining: remaining - queued.length };
    });
  }

  async claimForSending(id: string): Promise<SendContext | null> {
    const res = await this.db.execute(sql`
      update campaign_targets ct
         set status = 'sending', sending_started_at = now(), attempts = ct.attempts + 1
        from campaigns c, targets t
       where ct.id = ${id}::uuid and ct.status = 'queued'
         and c.id = ct.campaign_id and c.status = 'sending' and t.id = ct.target_id
      returning ct.id, ct.campaign_id as "campaignId", ct.target_id as "targetId", ct.price, ct.recipient_email_hash as "hash",
                ct.unsubscribe_token as "token", ct.attempts, c.user_id as "userId", c.analysis_id as "analysisId",
                c.subject, c.body, c.currency, c.link_exchange_enabled as "exEnabled", c.link_exchange_urls as "exUrls",
                c.reply_to as "replyTo", c.sent_at as "sentAt", t.domain`);
    const r = res.rows[0] as
      | { id: string; campaignId: string; targetId: string; price: string; hash: string; token: string; attempts: number; userId: string; analysisId: string; subject: string; body: string; currency: 'INR' | 'USD'; exEnabled: boolean; exUrls: string[]; replyTo: string; sentAt: Date | string | null; domain: string }
      | undefined;
    if (!r) return null;
    return {
      id: r.id,
      campaignId: r.campaignId,
      userId: r.userId,
      analysisId: r.analysisId,
      targetId: r.targetId,
      domain: r.domain,
      priceMinor: toMinor(r.price),
      recipientEmailHash: r.hash,
      unsubscribeToken: r.token,
      attempts: r.attempts,
      campaign: {
        subject: r.subject,
        body: r.body,
        currency: r.currency,
        linkExchangeEnabled: r.exEnabled,
        linkExchangeUrls: r.exUrls,
        replyTo: r.replyTo,
        sentAt: r.sentAt ? new Date(r.sentAt) : new Date(),
      },
    };
  }

  async deliver(ctx: SendContext, send: () => Promise<{ messageId: string }>, rules: DeliverRules): Promise<DeliverResult> {
    const day = utcDayOf(ctx.campaign.sentAt);
    return this.db.transaction(async (tx): Promise<DeliverResult> => {
      // ADR-005: one sender at a time per recipient while we check "last contacted" and record "sent".
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${ctx.recipientEmailHash}))`);

      const skip = async (outcome: 'skipped_suppressed' | 'skipped_recent'): Promise<DeliverResult> => {
        await tx.execute(sql`update campaign_targets set status = ${outcome}::campaign_target_status where id = ${ctx.id}::uuid and status = 'sending'`);
        await tx.execute(sql`update send_quota_ledger set reserved = greatest(reserved - 1, 0) where user_id = ${ctx.userId}::uuid and day_utc = ${day}::date`);
        return { outcome };
      };

      const suppressed = await tx.execute(sql`select 1 from suppression_list where email_hash = ${ctx.recipientEmailHash}`);
      if (suppressed.rows.length > 0) return skip('skipped_suppressed');

      const recent = await tx.execute(sql`
        select 1 from campaign_targets ct join campaigns c on c.id = ct.campaign_id
         where ct.recipient_email_hash = ${ctx.recipientEmailHash} and ct.id <> ${ctx.id}::uuid and ct.sent_at is not null
           and (ct.sent_at > now() - make_interval(days => ${rules.recentAnyDays}::int)
                or (c.user_id = ${ctx.userId}::uuid and ct.sent_at > now() - make_interval(days => ${rules.recentSameUserDays}::int))) limit 1`);
      if (recent.rows.length > 0) return skip('skipped_recent');

      const res = await send(); // provider call inside the lock; if it throws, the tx rolls back and nothing is marked
      await tx.execute(sql`update campaign_targets set status = 'sent', sent_at = now(), provider_message_id = ${res.messageId} where id = ${ctx.id}::uuid`);
      await tx.execute(sql`update send_quota_ledger set consumed = consumed + 1 where user_id = ${ctx.userId}::uuid and day_utc = ${day}::date`);
      return { outcome: 'sent', messageId: res.messageId };
    });
  }

  async releaseForRetry(id: string): Promise<void> {
    await this.db.execute(sql`update campaign_targets set status = 'queued' where id = ${id}::uuid and status = 'sending'`);
  }

  async fail(ctx: SendContext, error: string): Promise<void> {
    const day = utcDayOf(ctx.campaign.sentAt);
    await this.db.transaction(async (tx) => {
      const res = await tx.execute(sql`update campaign_targets set status = 'failed', error = ${error.slice(0, 500)} where id = ${ctx.id}::uuid and status = 'sending' returning id`);
      if (res.rows.length > 0) {
        await tx.execute(sql`update send_quota_ledger set reserved = greatest(reserved - 1, 0) where user_id = ${ctx.userId}::uuid and day_utc = ${day}::date`);
      }
    });
  }

  async completeIfDone(campaignId: string): Promise<boolean> {
    const res = await this.db.execute(sql`
      update campaigns set status = 'completed'
       where id = ${campaignId}::uuid and status = 'sending'
         and not exists (select 1 from campaign_targets where campaign_id = ${campaignId}::uuid and status in ('queued', 'sending'))
      returning id`);
    return res.rows.length > 0;
  }

  async reapStuck(before: Date, useOutbox: boolean): Promise<string[]> {
    return this.db.transaction(async (tx) => {
      const res = await tx.execute(sql`
        update campaign_targets set status = 'queued'
         where status = 'sending' and sending_started_at < ${before.toISOString()}::timestamptz
        returning id, attempts`);
      const rows = res.rows as Array<{ id: string; attempts: number }>;
      if (useOutbox && rows.length > 0) {
        await tx.insert(outbox).values(rows.map((r) => ({ topic: 'send', dedupeKey: `send-${r.id}-r${r.attempts}`, payload: { campaignTargetId: r.id } }))).onConflictDoNothing();
      }
      return rows.map((r) => r.id);
    });
  }

  async isSuppressed(emailHash: string): Promise<boolean> {
    const rows = await this.db.select({ h: suppressionList.emailHash }).from(suppressionList).where(eq(suppressionList.emailHash, emailHash));
    return rows.length > 0;
  }

  async suppress(emailHash: string, kid: number, reason: 'unsubscribed' | 'hard_bounce' | 'complaint'): Promise<void> {
    await this.db.insert(suppressionList).values({ emailHash, hashKid: kid, reason }).onConflictDoNothing();
  }

  async findByUnsubscribeToken(token: string): Promise<UnsubscribeInfo | null> {
    const [row] = await this.db
      .select({ hash: campaignTargets.recipientEmailHash, kid: campaignTargets.hashKid, domain: targets.domain })
      .from(campaignTargets)
      .innerJoin(targets, eq(targets.id, campaignTargets.targetId))
      .where(eq(campaignTargets.unsubscribeToken, token));
    return row ? { recipientEmailHash: row.hash, hashKid: row.kid, domain: row.domain } : null;
  }

  async recordEvent(ev: { providerEventId: string; providerMessageId: string; type: EmailEventType; raw: unknown }): Promise<EventResult> {
    return this.db.transaction(async (tx): Promise<EventResult> => {
      const found = await tx.execute(sql`
        select ct.id, ct.recipient_email_hash as hash, ct.hash_kid as kid, c.user_id as "userId"
          from campaign_targets ct join campaigns c on c.id = ct.campaign_id
         where ct.provider_message_id = ${ev.providerMessageId}`);
      const ct = found.rows[0] as { id: string; hash: string; kid: number; userId: string } | undefined;
      const ins = await tx.execute(sql`
        insert into email_events (provider_event_id, campaign_target_id, type, raw)
        values (${ev.providerEventId}, ${ct?.id ?? null}::uuid, ${ev.type}, ${JSON.stringify(ev.raw)}::jsonb)
        on conflict do nothing returning provider_event_id`);
      if (ins.rows.length === 0) return { fresh: false, userId: null };
      if (!ct) return { fresh: true, userId: null };

      // Monotonic: nothing ever moves back to "sent"; bounces only apply to rows that were actually sent.
      if (ev.type === 'bounce_hard' || ev.type === 'complaint') {
        await tx.execute(sql`update campaign_targets set status = 'bounced' where id = ${ct.id}::uuid and status = 'sent'`);
        await tx.insert(suppressionList).values({ emailHash: ct.hash, hashKid: ct.kid, reason: ev.type === 'complaint' ? 'complaint' : 'hard_bounce' }).onConflictDoNothing();
      } else if (ev.type === 'bounce_soft') {
        await tx.execute(sql`update campaign_targets set status = 'failed' where id = ${ct.id}::uuid and status = 'sent'`);
      }
      return { fresh: true, userId: ct.userId };
    });
  }

  async userHealth(userId: string, since: Date) {
    const sent = await this.db.execute(sql`
      select count(*)::int as n from campaign_targets ct join campaigns c on c.id = ct.campaign_id
       where c.user_id = ${userId}::uuid and ct.sent_at >= ${since.toISOString()}::timestamptz`);
    const ev = await this.db.execute(sql`
      select e.type, count(*)::int as n from email_events e
        join campaign_targets ct on ct.id = e.campaign_target_id join campaigns c on c.id = ct.campaign_id
       where c.user_id = ${userId}::uuid and e.received_at >= ${since.toISOString()}::timestamptz and e.type in ('bounce_hard', 'complaint')
       group by e.type`);
    const byType = Object.fromEntries((ev.rows as Array<{ type: string; n: number }>).map((r) => [r.type, r.n]));
    return { sent: (sent.rows[0] as { n: number }).n, hardBounces: byType['bounce_hard'] ?? 0, complaints: byType['complaint'] ?? 0 };
  }
}

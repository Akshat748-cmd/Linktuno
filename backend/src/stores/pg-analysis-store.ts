import type { TargetDetails } from '@linktuno/providers';
import { randomBytes } from 'node:crypto';
import { maskEmail } from '@linktuno/core';
import { hashEmail } from '@linktuno/core/server';
import { schema, type Db } from '@linktuno/db';
import type { EnvelopeCipher } from '../infra/keys';
import type { AnalysisErrorCode, AnalysisStatusValue, AnalysisStep } from '@linktuno/shared-types';
import { and, asc, count, desc, eq, gt, gte, isNull, lt, lte, sql } from 'drizzle-orm';
import {
  CLAIM_TTL_MS,
  hashClaimToken,
  UNCLAIMED_RETENTION_MS,
  type AnalysisStore,
  type AnalysisSummary,
  type CachedAnalysis,
  type PurgeResult,
  type StoredAnalysis,
  type StoredTarget,
} from '../store';

const { analyses, targets, domainCache, campaigns, emailEvents } = schema;
type AnalysisRow = typeof analyses.$inferSelect;
type TargetRow = typeof targets.$inferSelect;
type TargetRowNoEnc = Omit<TargetRow, 'contactEmailEnc'>;
type NewTarget = Omit<StoredTarget, 'id' | 'analysisId'>;

const CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const DRAFT_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;
const EMAIL_EVENTS_RETENTION_MS = 90 * 24 * 60 * 60 * 1000;
/** Arbitrary constant: only one instance runs the retention job at a time. */
const PURGE_LOCK_ID = 727_001;

export interface PgStoreOptions {
  db: Db;
  /** Envelope cipher for contact emails at rest (KMS-wrapped data keys). */
  cipher: EnvelopeCipher;
  /** HMAC secret for contact_email_hash. */
  hashSecret: string;
}

export class PgAnalysisStore implements AnalysisStore {
  private readonly db: Db;
  private readonly cipher: EnvelopeCipher;
  private readonly hashSecret: string;

  constructor(opts: PgStoreOptions) {
    this.db = opts.db;
    this.cipher = opts.cipher;
    this.hashSecret = opts.hashSecret;
  }

  async create(input: { inputUrl: string; analysedDomain: string; ipHash: string | null; userId?: string | null; fresh?: boolean }) {
    const claimToken = randomBytes(32).toString('base64url');
    const anonymous = !input.userId;
    const [row] = await this.db
      .insert(analyses)
      .values({
        userId: input.userId ?? null,
        claimTokenHash: anonymous ? hashClaimToken(claimToken) : null,
        claimExpiresAt: anonymous ? new Date(Date.now() + CLAIM_TTL_MS) : null,
        inputUrl: input.inputUrl,
        analysedDomain: input.analysedDomain,
        ipHash: input.ipHash,
        ...(input.fresh ? { state: { fresh: true } } : {}),
      })
      .returning();
    if (!row) throw new Error('insert failed');
    return { analysis: await this.toAnalysis(row, []), claimToken };
  }

  async get(id: string, opts?: { decryptContacts?: boolean }) {
    const [row] = await this.db.select().from(analyses).where(eq(analyses.id, id)).limit(1);
    if (!row) return null;
    const decrypt = opts?.decryptContacts !== false;
    if (!decrypt) {
      // ADR-006: API reads never select or decrypt `contact_email_enc`.
      const trows = await this.db
        .select({
          id: targets.id,
          analysisId: targets.analysisId,
          position: targets.position,
          domain: targets.domain,
          title: targets.title,
          nicheLabel: targets.nicheLabel,
          category: targets.category,
          metrics: targets.metrics,
          details: targets.details,
          contactEmailHash: targets.contactEmailHash,
          hashKid: targets.hashKid,
          contactStatus: targets.contactStatus,
          contactSource: targets.contactSource,
          acceptsGuestPosts: targets.acceptsGuestPosts,
        })
        .from(targets)
        .where(eq(targets.analysisId, id))
        .orderBy(asc(targets.position));
      return this.toAnalysisWithoutDecryption(row, trows);
    }
    const trows = await this.db.select().from(targets).where(eq(targets.analysisId, id)).orderBy(asc(targets.position));
    return await this.toAnalysis(row, trows);
  }

  async update(id: string, patch: Partial<Omit<StoredAnalysis, 'id' | 'targets'>>) {
    const set: Partial<typeof analyses.$inferInsert> = {};
    if (patch.status !== undefined) set.status = patch.status;
    if (patch.step !== undefined) set.step = patch.step;
    if (patch.error !== undefined) set.error = patch.error;
    if (patch.niche !== undefined) set.niche = patch.niche;
    if (patch.category !== undefined) set.category = patch.category;
    if (patch.redirectedFrom !== undefined) set.redirectedFrom = patch.redirectedFrom;
    if (patch.analysedDomain !== undefined) set.analysedDomain = patch.analysedDomain;
    if (patch.ownRank !== undefined || patch.keywords !== undefined) {
      const statePatch: Record<string, unknown> = {};
      if (patch.ownRank !== undefined) statePatch['ownRank'] = patch.ownRank;
      if (patch.keywords !== undefined) statePatch['keywords'] = patch.keywords;
      set.state = sql`coalesce(${analyses.state}, '{}'::jsonb) || ${JSON.stringify(statePatch)}::jsonb`;
    }
    if (Object.keys(set).length === 0) return;
    await this.db.update(analyses).set(set).where(eq(analyses.id, id));
  }

  async setTargets(id: string, list: NewTarget[]) {
    await this.db.transaction(async (tx) => {
      await tx.delete(targets).where(eq(targets.analysisId, id));
      if (list.length === 0) return;
      await tx.insert(targets).values(await Promise.all(list.map((t, i) => this.toInsert(id, t, i))));
    });
  }

  async updateTargetContact(
    analysisId: string,
    targetId: string,
    patch: Pick<StoredTarget, 'contactEmail' | 'contactSource' | 'contactStatus'>,
  ) {
    const mask = maskEmail(patch.contactEmail);
    await this.db
      .update(targets)
      .set({
        ...(await this.contactColumns(patch.contactEmail)),
        contactSource: patch.contactSource,
        contactStatus: patch.contactStatus,
        details: mask
          ? sql`jsonb_set(coalesce(${targets.details}, '{}'::jsonb), '{contactMask}', to_jsonb(${mask}::text), true)`
          : sql`coalesce(${targets.details}, '{}'::jsonb) - 'contactMask'`,
      })
      .where(and(eq(targets.id, targetId), eq(targets.analysisId, analysisId)));
  }

  async claim(id: string, userId: string, claimTokenHash: string) {
    // One statement: concurrent callers race on the row lock and exactly one matches the WHERE clause.
    const res = await this.db
      .update(analyses)
      .set({ userId, claimTokenHash: null, claimExpiresAt: null })
      .where(
        and(
          eq(analyses.id, id),
          isNull(analyses.userId),
          eq(analyses.claimTokenHash, claimTokenHash),
          gt(analyses.claimExpiresAt, sql`now()`),
        ),
      )
      .returning({ id: analyses.id });
    return res.length === 1;
  }

  async setCategoryIfAwaiting(id: string, category: string) {
    const res = await this.db
      .update(analyses)
      .set({ category, status: 'running' })
      .where(and(eq(analyses.id, id), eq(analyses.status, 'needs_category')))
      .returning({ id: analyses.id });
    return res.length === 1;
  }

  async listByUser(userId: string, limit = 50): Promise<AnalysisSummary[]> {
    const rows = await this.db
      .select({
        id: analyses.id,
        analysedDomain: analyses.analysedDomain,
        niche: analyses.niche,
        category: analyses.category,
        status: analyses.status,
        createdAt: analyses.createdAt,
        targetCount: count(targets.id),
      })
      .from(analyses)
      .leftJoin(targets, eq(targets.analysisId, analyses.id))
      .where(eq(analyses.userId, userId))
      .groupBy(analyses.id)
      .orderBy(desc(analyses.createdAt))
      .limit(limit);
    return rows.map((r) => ({ ...r, status: r.status as AnalysisStatusValue }));
  }

  async countCreatedSince(userId: string, since: Date) {
    const [row] = await this.db
      .select({ n: count() })
      .from(analyses)
      .where(and(eq(analyses.userId, userId), gte(analyses.createdAt, since)));
    return row?.n ?? 0;
  }

  async getCache(domain: string): Promise<CachedAnalysis | null> {
    const [row] = await this.db.select().from(domainCache).where(eq(domainCache.domain, domain)).limit(1);
    if (!row) return null;
    if (row.expiresAt.getTime() <= Date.now()) return null;
    const p = row.payload as {
      niche: string;
      category: string;
      ownRank?: number | null;
      keywords?: string[];
      targets: Array<NewTarget & { contactEmailEnc?: string | null }>;
    };
    return {
      niche: p.niche,
      category: p.category,
      ownRank: p.ownRank ?? null,
      ...(Array.isArray(p.keywords) ? { keywords: p.keywords } : {}),
      expiresAt: row.expiresAt.getTime(),
      targets: await Promise.all(
        p.targets.map(async ({ contactEmailEnc, ...t }) => {
          const email = contactEmailEnc ? await this.cipher.decrypt(Buffer.from(contactEmailEnc, 'base64')) : null;
          return {
            ...t,
            contactEmail: email,
            contactMask: maskEmail(email),
          };
        }),
      ),
    };
  }

  async putCache(domain: string, value: Omit<CachedAnalysis, 'expiresAt'>, ttlMs: number = CACHE_TTL_MS) {
    if (ttlMs <= 0) {
      await this.db.delete(domainCache).where(eq(domainCache.domain, domain));
      return;
    }
    // Contact emails inside the cached payload are encrypted too (and no `@` hints stored in plaintext cache JSON).
    const payload = {
      niche: value.niche,
      category: value.category,
      ownRank: value.ownRank ?? null,
      ...(value.keywords ? { keywords: value.keywords } : {}),
      targets: await Promise.all(
        value.targets.map(async ({ contactEmail, contactMask: _m, details, ...t }) => {
          const cleanDetails = details ? { ...details } : undefined;
          if (cleanDetails) delete cleanDetails.contactMask;
          return {
            ...t,
            ...(cleanDetails ? { details: cleanDetails } : {}),
            contactEmailEnc: contactEmail ? (await this.cipher.encrypt(contactEmail)).toString('base64') : null,
          };
        }),
      ),
    };
    const expiresAt = new Date(Date.now() + ttlMs);
    await this.db
      .insert(domainCache)
      .values({ domain, payload, expiresAt })
      .onConflictDoUpdate({ target: domainCache.domain, set: { payload, expiresAt } });
  }

  async purgeStaleCache(keepScope?: string): Promise<number> {
    if (!keepScope) {
      const removed = await this.db.delete(domainCache).returning({ d: domainCache.domain });
      return removed.length;
    }
    const pattern = `%#${keepScope}`;
    const removed = await this.db
      .delete(domainCache)
      .where(sql`${domainCache.domain} not like ${pattern}`)
      .returning({ d: domainCache.domain });
    return removed.length;
  }

  async purgeExpired(now: Date = new Date()): Promise<PurgeResult> {
    return this.db.transaction(async (tx) => {
      const lock = await tx.execute(sql`select pg_try_advisory_xact_lock(${PURGE_LOCK_ID}) as locked`);
      if (!(lock.rows[0] as { locked: boolean } | undefined)?.locked) return { analyses: 0, cache: 0, drafts: 0 };

      const a = await tx
        .delete(analyses)
        .where(and(isNull(analyses.userId), lt(analyses.createdAt, new Date(now.getTime() - UNCLAIMED_RETENTION_MS))))
        .returning({ id: analyses.id });
      const c = await tx.delete(domainCache).where(lte(domainCache.expiresAt, now)).returning({ d: domainCache.domain });
      const d = await tx
        .delete(campaigns)
        .where(and(eq(campaigns.status, 'draft'), lt(campaigns.createdAt, new Date(now.getTime() - DRAFT_RETENTION_MS))))
        .returning({ id: campaigns.id });
      await tx.delete(emailEvents).where(lt(emailEvents.receivedAt, new Date(now.getTime() - EMAIL_EVENTS_RETENTION_MS)));
      return { analyses: a.length, cache: c.length, drafts: d.length };
    });
  }

  // ───────── mapping ─────────

  private async contactColumns(email: string | null) {
    if (!email) return { contactEmailEnc: null, contactEmailHash: null, hashKid: null };
    const { hash, kid } = hashEmail(email, this.hashSecret);
    return { contactEmailEnc: await this.cipher.encrypt(email), contactEmailHash: hash, hashKid: kid };
  }

  private async toInsert(analysisId: string, t: NewTarget, position: number): Promise<typeof targets.$inferInsert> {
    const mask = t.contactMask ?? maskEmail(t.contactEmail);
    const details: TargetDetails = { ...(t.details ?? {}), ...(mask ? { contactMask: mask } : {}) };
    return {
      analysisId,
      position,
      domain: t.domain,
      title: t.title,
      nicheLabel: t.nicheLabel,
      category: t.category,
      metrics: t.metrics,
      details,
      acceptsGuestPosts: t.acceptsGuestPosts,
      contactSource: t.contactSource,
      contactStatus: t.contactStatus,
      ...(await this.contactColumns(t.contactEmail)),
    };
  }

  private toTargetWithoutDecryption(r: TargetRowNoEnc): StoredTarget {
    const details = (r.details ?? {}) as TargetDetails;
    return {
      id: r.id,
      analysisId: r.analysisId,
      domain: r.domain,
      title: r.title,
      nicheLabel: r.nicheLabel,
      category: r.category,
      metrics: (r.metrics ?? {}) as Record<string, number | string>,
      details,
      acceptsGuestPosts: r.acceptsGuestPosts,
      contactEmail: null,
      contactMask: details.contactMask ?? null,
      contactEmailHash: r.contactEmailHash,
      hashKid: r.hashKid,
      contactSource: r.contactSource,
      contactStatus: r.contactStatus,
    };
  }

  private async toTarget(r: TargetRow): Promise<StoredTarget> {
    const details = (r.details ?? {}) as TargetDetails;
    const contactEmail = r.contactEmailEnc ? await this.cipher.decrypt(r.contactEmailEnc) : null;
    return {
      id: r.id,
      analysisId: r.analysisId,
      domain: r.domain,
      title: r.title,
      nicheLabel: r.nicheLabel,
      category: r.category,
      metrics: (r.metrics ?? {}) as Record<string, number | string>,
      details,
      acceptsGuestPosts: r.acceptsGuestPosts,
      contactEmail,
      contactMask: details.contactMask ?? maskEmail(contactEmail),
      contactEmailHash: r.contactEmailHash,
      hashKid: r.hashKid,
      contactSource: r.contactSource,
      contactStatus: r.contactStatus,
    };
  }

  private readOwnRank(r: AnalysisRow): number | null {
    const st = r.state as { ownRank?: unknown } | null;
    return typeof st?.ownRank === 'number' && Number.isFinite(st.ownRank) ? st.ownRank : null;
  }

  private readFresh(r: AnalysisRow): boolean {
    const st = r.state as { fresh?: unknown } | null;
    return st?.fresh === true;
  }

  private readKeywords(r: AnalysisRow): string[] {
    const st = r.state as { keywords?: unknown } | null;
    return Array.isArray(st?.keywords) ? st.keywords.filter((k): k is string => typeof k === 'string') : [];
  }

  private toAnalysisWithoutDecryption(r: AnalysisRow, trows: TargetRowNoEnc[]): StoredAnalysis {
    return {
      id: r.id,
      userId: r.userId,
      claimTokenHash: r.claimTokenHash,
      claimExpiresAt: r.claimExpiresAt,
      inputUrl: r.inputUrl,
      analysedDomain: r.analysedDomain,
      redirectedFrom: r.redirectedFrom,
      niche: r.niche,
      category: r.category,
      ownRank: this.readOwnRank(r),
      keywords: this.readKeywords(r),
      fresh: this.readFresh(r),
      status: r.status as AnalysisStatusValue,
      step: (r.step ?? null) as AnalysisStep | null,
      error: (r.error ?? null) as { code: AnalysisErrorCode; message: string } | null,
      ipHash: r.ipHash,
      createdAt: r.createdAt,
      targets: trows.map((t) => this.toTargetWithoutDecryption(t)),
    };
  }

  private async toAnalysis(r: AnalysisRow, trows: TargetRow[]): Promise<StoredAnalysis> {
    return {
      id: r.id,
      userId: r.userId,
      claimTokenHash: r.claimTokenHash,
      claimExpiresAt: r.claimExpiresAt,
      inputUrl: r.inputUrl,
      analysedDomain: r.analysedDomain,
      redirectedFrom: r.redirectedFrom,
      niche: r.niche,
      category: r.category,
      ownRank: this.readOwnRank(r),
      keywords: this.readKeywords(r),
      fresh: this.readFresh(r),
      status: r.status as AnalysisStatusValue,
      step: (r.step ?? null) as AnalysisStep | null,
      error: (r.error ?? null) as { code: AnalysisErrorCode; message: string } | null,
      ipHash: r.ipHash,
      createdAt: r.createdAt,
      targets: await Promise.all(trows.map((t) => this.toTarget(t))),
    };
  }
}

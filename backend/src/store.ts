import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { maskEmail } from '@linktuno/core';
import { hashEmail } from '@linktuno/core/server';
import type { AnalysisErrorCode, AnalysisStatusValue, AnalysisStep } from '@linktuno/shared-types';

import type { TargetDetails } from '@linktuno/providers';

export interface StoredTarget {
  id: string;
  analysisId: string;
  domain: string;
  title: string;
  nicheLabel: string;
  category: string;
  metrics: Record<string, number | string>;
  details?: TargetDetails;
  acceptsGuestPosts: boolean | null;
  /** Never leaves the backend. Encrypted at rest in Postgres; omitted (`null`) when `decryptContacts: false`. */
  contactEmail: string | null;
  /** Masked preview (`ed***@domain.com`), safe to read in the API without decrypting `contactEmailEnc`. */
  contactMask?: string | null;
  /** Precomputed HMAC of `contactEmail`, so API campaign creation never needs to decrypt `contactEmailEnc`. */
  contactEmailHash?: string | null;
  hashKid?: number | null;
  contactSource: string | null;
  contactStatus: 'pending' | 'found' | 'none' | 'error';
}

export interface StoredAnalysis {
  id: string;
  userId: string | null;
  claimTokenHash: string | null;
  claimExpiresAt: Date | null;
  inputUrl: string;
  analysedDomain: string;
  redirectedFrom: string | null;
  niche: string | null;
  category: string | null;
  ownRank?: number | null;
  /** Google search keywords checked during target discovery. */
  keywords?: string[];
  /** When true, bypasses the 24h domain cache and refreshes it with live results. */
  fresh?: boolean;
  status: AnalysisStatusValue;
  step: AnalysisStep | null;
  error: { code: AnalysisErrorCode; message: string } | null;
  ipHash: string | null;
  createdAt: Date;
  targets: StoredTarget[];
}

export interface CachedAnalysis {
  niche: string;
  category: string;
  ownRank?: number | null;
  keywords?: string[];
  targets: Omit<StoredTarget, 'id' | 'analysisId'>[];
  expiresAt: number;
}

/** Persistence port. The in-memory version below is for dev/tests; Postgres implements the same interface. */
export interface AnalysisSummary {
  id: string;
  analysedDomain: string;
  niche: string | null;
  category: string | null;
  status: AnalysisStatusValue;
  createdAt: Date;
  targetCount: number;
}

export interface AnalysisStore {
  /** The user's own analyses, newest first (dashboard). Never includes contact data. */
  listByUser(userId: string, limit?: number): Promise<AnalysisSummary[]>;
  create(
    input: Pick<StoredAnalysis, 'inputUrl' | 'analysedDomain' | 'ipHash'> & { userId?: string | null; fresh?: boolean },
  ): Promise<{ analysis: StoredAnalysis; claimToken: string }>;
  /** Pass `{ decryptContacts: false }` in HTTP API routes so `contact_email_enc` is only decrypted inside workers (ADR-006). */
  get(id: string, opts?: { decryptContacts?: boolean }): Promise<StoredAnalysis | null>;
  update(id: string, patch: Partial<Omit<StoredAnalysis, 'id' | 'targets'>>): Promise<void>;
  setTargets(id: string, targets: Omit<StoredTarget, 'id' | 'analysisId'>[]): Promise<void>;
  updateTargetContact(
    analysisId: string,
    targetId: string,
    patch: Pick<StoredTarget, 'contactEmail' | 'contactSource' | 'contactStatus'>,
  ): Promise<void>;
  /**
   * Atomic: only succeeds while the analysis is unclaimed, the token hash matches and it has not expired.
   * Clears claimTokenHash + claimExpiresAt. Exactly one concurrent caller can win.
   */
  claim(id: string, userId: string, claimTokenHash: string): Promise<boolean>;
  /** Analyses created by a user since `since` (logged-in daily limit). */
  countCreatedSince(userId: string, since: Date): Promise<number>;
  /** Retention: unclaimed anonymous analyses > 7 days, expired cache rows, stale drafts. Returns rows removed. */
  purgeExpired(now?: Date): Promise<PurgeResult>;
  /** Atomic: only succeeds while status === 'needs_category'. */
  setCategoryIfAwaiting(id: string, category: string): Promise<boolean>;
  getCache(domain: string): Promise<CachedAnalysis | null>;
  putCache(domain: string, value: Omit<CachedAnalysis, 'expiresAt'>, ttlMs?: number): Promise<void>;
  /** Deletes all cached rows (when `keepScope` is omitted) or rows not matching `#${keepScope}`. */
  purgeStaleCache?(keepScope?: string): Promise<number>;
}

export interface PurgeResult {
  analyses: number;
  cache: number;
  drafts: number;
}

export const UNCLAIMED_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;
export const CLAIM_TTL_MS = 24 * 60 * 60 * 1000;
export const CACHE_TTL_MS = 24 * 60 * 60 * 1000;

export function hashClaimToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

export function claimTokenMatches(analysis: StoredAnalysis, token: string | undefined): boolean {
  if (!token || !analysis.claimTokenHash || !analysis.claimExpiresAt) return false;
  if (analysis.claimExpiresAt.getTime() <= Date.now()) return false;
  const a = Buffer.from(hashClaimToken(token), 'hex');
  const b = Buffer.from(analysis.claimTokenHash, 'hex');
  return a.length === b.length && timingSafeEqual(a, b);
}

export class InMemoryAnalysisStore implements AnalysisStore {
  private readonly analyses = new Map<string, StoredAnalysis>();
  private readonly cache = new Map<string, CachedAnalysis>();

  constructor(private readonly hashSecret = 'dev-only-change-me-dev-only-change-me') {}

  async create(input: Pick<StoredAnalysis, 'inputUrl' | 'analysedDomain' | 'ipHash'> & { userId?: string | null; fresh?: boolean }) {
    const claimToken = randomBytes(32).toString('base64url');
    const analysis: StoredAnalysis = {
      id: randomUUID(),
      userId: input.userId ?? null,
      claimTokenHash: input.userId ? null : hashClaimToken(claimToken),
      claimExpiresAt: input.userId ? null : new Date(Date.now() + CLAIM_TTL_MS),
      inputUrl: input.inputUrl,
      analysedDomain: input.analysedDomain,
      redirectedFrom: null,
      niche: null,
      category: null,
      fresh: Boolean(input.fresh),
      status: 'queued',
      step: null,
      error: null,
      ipHash: input.ipHash,
      createdAt: new Date(),
      targets: [],
    };
    this.analyses.set(analysis.id, analysis);
    return { analysis, claimToken };
  }

  async get(id: string, opts?: { decryptContacts?: boolean }) {
    const a = this.analyses.get(id);
    if (!a) return null;
    if (opts?.decryptContacts === false) {
      return {
        ...a,
        targets: a.targets.map((t) => {
          const hashed = t.contactEmail ? hashEmail(t.contactEmail, this.hashSecret) : null;
          return {
            ...t,
            contactEmail: null,
            contactMask: t.contactMask ?? maskEmail(t.contactEmail),
            contactEmailHash: t.contactEmailHash ?? hashed?.hash ?? null,
            hashKid: t.hashKid ?? hashed?.kid ?? null,
          };
        }),
      };
    }
    return a;
  }

  async update(id: string, patch: Partial<Omit<StoredAnalysis, 'id' | 'targets'>>) {
    const a = this.analyses.get(id);
    if (a) Object.assign(a, patch);
  }

  async setTargets(id: string, targets: Omit<StoredTarget, 'id' | 'analysisId'>[]) {
    const a = this.analyses.get(id);
    if (a) {
      a.targets = targets.map((t) => ({
        ...t,
        id: randomUUID(),
        analysisId: id,
        contactMask: t.contactMask ?? maskEmail(t.contactEmail),
      }));
    }
  }

  async updateTargetContact(
    analysisId: string,
    targetId: string,
    patch: Pick<StoredTarget, 'contactEmail' | 'contactSource' | 'contactStatus'>,
  ) {
    const a = this.analyses.get(analysisId);
    const t = a?.targets.find((item) => item.id === targetId);
    if (t) {
      Object.assign(t, {
        ...patch,
        contactMask: maskEmail(patch.contactEmail),
      });
    }
  }

  async claim(id: string, userId: string, claimTokenHash: string) {
    const a = this.analyses.get(id);
    if (!a || a.userId !== null) return false;
    if (a.claimTokenHash !== claimTokenHash) return false;
    if (!a.claimExpiresAt || a.claimExpiresAt.getTime() <= Date.now()) return false;
    a.userId = userId;
    a.claimTokenHash = null;
    a.claimExpiresAt = null;
    return true;
  }

  async setCategoryIfAwaiting(id: string, category: string) {
    const a = this.analyses.get(id);
    if (!a || a.status !== 'needs_category') return false;
    a.category = category;
    a.status = 'running';
    return true;
  }

  async listByUser(userId: string, limit = 50): Promise<AnalysisSummary[]> {
    return [...this.analyses.values()]
      .filter((a) => a.userId === userId)
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
      .slice(0, limit)
      .map((a) => ({
        id: a.id,
        analysedDomain: a.analysedDomain,
        niche: a.niche,
        category: a.category,
        status: a.status,
        createdAt: a.createdAt,
        targetCount: a.targets.length,
      }));
  }

  async countCreatedSince(userId: string, since: Date) {
    let n = 0;
    for (const a of this.analyses.values()) if (a.userId === userId && a.createdAt >= since) n += 1;
    return n;
  }

  async purgeExpired(now: Date = new Date()): Promise<PurgeResult> {
    let analyses = 0;
    for (const [id, a] of this.analyses) {
      if (a.userId === null && now.getTime() - a.createdAt.getTime() > UNCLAIMED_RETENTION_MS) {
        this.analyses.delete(id);
        analyses += 1;
      }
    }
    let cache = 0;
    for (const [d, c] of this.cache) {
      if (c.expiresAt <= now.getTime()) {
        this.cache.delete(d);
        cache += 1;
      }
    }
    return { analyses, cache, drafts: 0 };
  }

  async getCache(domain: string) {
    const hit = this.cache.get(domain);
    if (!hit) return null;
    if (hit.expiresAt <= Date.now()) {
      this.cache.delete(domain);
      return null;
    }
    return hit;
  }

  async putCache(domain: string, value: Omit<CachedAnalysis, 'expiresAt'>, ttlMs: number = CACHE_TTL_MS) {
    if (ttlMs <= 0) {
      this.cache.delete(domain);
      return;
    }
    this.cache.set(domain, { ...value, expiresAt: Date.now() + ttlMs });
  }

  async purgeStaleCache(keepScope?: string): Promise<number> {
    let removed = 0;
    const suffix = keepScope ? `#${keepScope}` : null;
    for (const key of [...this.cache.keys()]) {
      if (!suffix || !key.endsWith(suffix)) {
        this.cache.delete(key);
        removed += 1;
      }
    }
    return removed;
  }
}

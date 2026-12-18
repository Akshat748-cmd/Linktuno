import { randomUUID } from 'node:crypto';

export interface Profile {
  senderName: string | null;
  senderAddress: string | null;
  plan?: 'free' | 'pro';
}

export interface UserDomain {
  id: string;
  userId: string;
  domain: string;
  verifyToken: string;
  verifiedAt: Date | null;
  lastCheckedAt: Date | null;
}

export type CheckResult = 'verified' | 'missing' | 'unreachable';

/** Profile + domain ownership. Domains are keyed by registrable domain per user. */
export interface AccountStore {
  getProfile(userId: string): Promise<Profile>;
  updateProfile(userId: string, patch: Partial<Profile>): Promise<Profile>;
  /** Idempotent: returns the existing row when this user already registered the domain (token unchanged). */
  addDomain(userId: string, domain: string, verifyToken: string): Promise<UserDomain>;
  listDomains(userId: string): Promise<UserDomain[]>;
  getDomain(id: string): Promise<UserDomain | null>;
  /** True when a DIFFERENT user already holds a verified claim on this domain. */
  verifiedByOther(userId: string, domain: string): Promise<boolean>;
  /**
   * Records a check. 'verified' sets verifiedAt; 'missing' clears it (token gone from the site);
   * 'unreachable' is inconclusive and only touches lastCheckedAt so a transient outage never un-verifies.
   */
  recordCheck(id: string, result: CheckResult, at: Date): Promise<UserDomain | null>;
  isSendingSuspended(userId: string): Promise<boolean>;
  suspendSending(userId: string, at: Date): Promise<void>;
  /** Verified domains not checked since `before` (never-checked first), for the nightly recheck. */
  listDueForRecheck(before: Date, limit: number): Promise<UserDomain[]>;
}

export class InMemoryAccountStore implements AccountStore {
  private profiles = new Map<string, Profile>();
  private domains = new Map<string, UserDomain>();
  private suspended = new Set<string>();

  async getProfile(userId: string): Promise<Profile> {
    return { plan: 'free', ...(this.profiles.get(userId) ?? { senderName: null, senderAddress: null }) };
  }
  async updateProfile(userId: string, patch: Partial<Profile>): Promise<Profile> {
    const next = { ...(await this.getProfile(userId)), ...patch };
    this.profiles.set(userId, next);
    return { ...next };
  }
  async addDomain(userId: string, domain: string, verifyToken: string): Promise<UserDomain> {
    const existing = [...this.domains.values()].find((d) => d.userId === userId && d.domain === domain);
    if (existing) return { ...existing };
    const row: UserDomain = { id: randomUUID(), userId, domain, verifyToken, verifiedAt: null, lastCheckedAt: null };
    this.domains.set(row.id, row);
    return { ...row };
  }
  async listDomains(userId: string): Promise<UserDomain[]> {
    return [...this.domains.values()].filter((d) => d.userId === userId).map((d) => ({ ...d }));
  }
  async getDomain(id: string): Promise<UserDomain | null> {
    const d = this.domains.get(id);
    return d ? { ...d } : null;
  }
  async verifiedByOther(userId: string, domain: string): Promise<boolean> {
    return [...this.domains.values()].some((d) => d.domain === domain && d.userId !== userId && d.verifiedAt !== null);
  }
  async isSendingSuspended(userId: string): Promise<boolean> {
    return this.suspended.has(userId);
  }
  async suspendSending(userId: string): Promise<void> {
    this.suspended.add(userId);
  }
  async listDueForRecheck(before: Date, limit: number): Promise<UserDomain[]> {
    return [...this.domains.values()]
      .filter((d) => d.verifiedAt !== null && (d.lastCheckedAt === null || d.lastCheckedAt < before))
      .sort((a, b) => (a.lastCheckedAt?.getTime() ?? 0) - (b.lastCheckedAt?.getTime() ?? 0))
      .slice(0, limit)
      .map((d) => ({ ...d }));
  }
  async recordCheck(id: string, result: CheckResult, at: Date): Promise<UserDomain | null> {
    const d = this.domains.get(id);
    if (!d) return null;
    d.lastCheckedAt = at;
    if (result === 'verified') d.verifiedAt = at;
    else if (result === 'missing') d.verifiedAt = null;
    return { ...d };
  }
}

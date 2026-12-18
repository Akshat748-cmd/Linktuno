import { schema, type Db } from '@linktuno/db';
import { and, asc, eq, isNotNull, isNull, lt, ne, or } from 'drizzle-orm';
import type { AccountStore, CheckResult, Profile, UserDomain } from '../account-store';

const { users, userDomains } = schema;

export class PgAccountStore implements AccountStore {
  constructor(private readonly db: Db) {}

  async getProfile(userId: string): Promise<Profile> {
    const [row] = await this.db
      .select({ senderName: users.senderName, senderAddress: users.senderAddress, plan: users.plan })
      .from(users)
      .where(eq(users.id, userId));
    if (!row) return { senderName: null, senderAddress: null, plan: 'free' };
    return {
      senderName: row.senderName,
      senderAddress: row.senderAddress,
      plan: row.plan === 'pro' ? 'pro' : 'free',
    };
  }

  async updateProfile(userId: string, patch: Partial<Profile>): Promise<Profile> {
    if (Object.keys(patch).length > 0) {
      await this.db.update(users).set({ ...patch, updatedAt: new Date() }).where(eq(users.id, userId));
    }
    return this.getProfile(userId);
  }

  async addDomain(userId: string, domain: string, verifyToken: string): Promise<UserDomain> {
    // Concurrent double-submit: the unique index makes the loser a no-op, then we read the winner.
    await this.db.insert(userDomains).values({ userId, domain, verifyToken }).onConflictDoNothing();
    const [row] = await this.db
      .select()
      .from(userDomains)
      .where(and(eq(userDomains.userId, userId), eq(userDomains.domain, domain)));
    if (!row) throw new Error('domain row missing after insert');
    return row;
  }

  listDomains(userId: string): Promise<UserDomain[]> {
    return this.db.select().from(userDomains).where(eq(userDomains.userId, userId)).orderBy(userDomains.domain);
  }

  async getDomain(id: string): Promise<UserDomain | null> {
    const [row] = await this.db.select().from(userDomains).where(eq(userDomains.id, id));
    return row ?? null;
  }

  async verifiedByOther(userId: string, domain: string): Promise<boolean> {
    const rows = await this.db
      .select({ id: userDomains.id })
      .from(userDomains)
      .where(and(eq(userDomains.domain, domain), ne(userDomains.userId, userId), isNotNull(userDomains.verifiedAt)))
      .limit(1);
    return rows.length > 0;
  }

  async isSendingSuspended(userId: string): Promise<boolean> {
    const [row] = await this.db.select({ at: users.sendingSuspendedAt }).from(users).where(eq(users.id, userId));
    return Boolean(row?.at);
  }

  async suspendSending(userId: string, at: Date): Promise<void> {
    await this.db.update(users).set({ sendingSuspendedAt: at }).where(eq(users.id, userId));
  }

  listDueForRecheck(before: Date, limit: number): Promise<UserDomain[]> {
    return this.db
      .select()
      .from(userDomains)
      .where(and(isNotNull(userDomains.verifiedAt), or(isNull(userDomains.lastCheckedAt), lt(userDomains.lastCheckedAt, before))))
      .orderBy(asc(userDomains.lastCheckedAt))
      .limit(limit);
  }

  async recordCheck(id: string, result: CheckResult, at: Date): Promise<UserDomain | null> {
    const set =
      result === 'verified'
        ? { lastCheckedAt: at, verifiedAt: at }
        : result === 'missing'
          ? { lastCheckedAt: at, verifiedAt: null }
          : { lastCheckedAt: at };
    const [row] = await this.db.update(userDomains).set(set).where(eq(userDomains.id, id)).returning();
    return row ?? null;
  }
}

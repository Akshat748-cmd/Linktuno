import { InMemoryLedgerRepo, computeQuote, hold, publisherPayable, release, topUp, userAvailable, userHeld, LedgerError } from '@linktuno/core';
import { describe, expect, it } from 'vitest';
import { postgresAvailable, setup } from '../testing/harness';
import { PgLedgerRepo } from './pg-ledger-repo';

const q = computeQuote(1_000_000, { feeBps: 1500, minFee: 20_000 });

describe.skipIf(!postgresAvailable())('PgLedgerRepo', () => {
  async function repo() {
    const h = await setup('postgres');
    return new PgLedgerRepo((h.db as NonNullable<typeof h.db>).pool);
  }
  const uid = () => `u${Math.random().toString(36).slice(2)}`;

  it('behaves like the in-memory reference for the full flow', async () => {
    const pg = await repo();
    const mem = new InMemoryLedgerRepo();
    const u = uid();
    const ids = { userId: u, publisherId: `p${u}`, orderId: crypto.randomUUID(), quote: q, currency: 'INR' as const };
    for (const r of [pg, mem]) {
      await r.append(topUp({ userId: u, amount: 2_000_000, currency: 'INR', reference: `ref-${u}` }));
      await r.append(hold(ids));
      await r.append(release(ids));
    }
    for (const a of [userAvailable(u), userHeld(u), publisherPayable(ids.publisherId)] as const) expect(await pg.balance(a)).toBe(await mem.balance(a));
    expect(await pg.balance(publisherPayable(ids.publisherId))).toBe(1_000_000);
  });

  it('is idempotent and rejects a reused key with different content', async () => {
    const pg = await repo();
    const u = uid();
    const t = topUp({ userId: u, amount: 500, currency: 'INR', reference: `r-${u}` });
    expect(await pg.append(t)).toEqual({ applied: true });
    expect(await pg.append(t)).toEqual({ applied: false });
    expect(await pg.balance(userAvailable(u))).toBe(500);
    await expect(pg.append(topUp({ userId: u, amount: 900, currency: 'INR', reference: `r-${u}` }))).rejects.toBeInstanceOf(LedgerError);
  });

  it('concurrent holds cannot overspend, and a failed hold leaves no trace', async () => {
    const pg = await repo();
    const u = uid();
    await pg.append(topUp({ userId: u, amount: q.total + 10, currency: 'INR', reference: `r-${u}` }));
    const mk = () => hold({ userId: u, orderId: crypto.randomUUID(), quote: q, currency: 'INR' });
    const results = await Promise.allSettled(Array.from({ length: 6 }, () => pg.append(mk())));
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(results.filter((r) => r.status === 'rejected' && (r.reason as LedgerError).code === 'INSUFFICIENT_FUNDS')).toHaveLength(5);
    expect(await pg.balance(userAvailable(u))).toBe(10);
    expect(await pg.balance(userHeld(u))).toBe(q.total);
  });

  it('the database itself refuses an overdrawn customer account', async () => {
    const h = await setup('postgres');
    const pool = (h.db as NonNullable<typeof h.db>).pool;
    await expect(pool.query("insert into ledger_balances (account, currency, balance) values ('user:zzz:available','INR',-1)")).rejects.toThrow(/ledger_user_accounts_nonneg/);
  });
});

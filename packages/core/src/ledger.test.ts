import { describe, expect, it } from 'vitest';
import {
  InMemoryLedgerRepo, LedgerError, buildTx, computeQuote, hold, payout, publisherPayable, refundHold, refundReleased, refundToSource, release, topUp, userAvailable, userHeld,
  type LedgerTx,
} from './ledger';
import { ORDER_TRANSITIONS, canOrderTransition, isTerminalOrderStatus, MONEY_HELD_STATES, type OrderStatus } from './orders';

const policy = { feeBps: 1500, minFee: 20000 };

describe('computeQuote', () => {
  it('adds a percentage fee, rounded half-up, with a floor', () => {
    expect(computeQuote(1_000_000, policy)).toEqual({ publisherPrice: 1_000_000, fee: 150_000, total: 1_150_000 });
    expect(computeQuote(50_000, policy)).toMatchObject({ fee: 20_000, total: 70_000 }); // floor
    expect(computeQuote(333, { feeBps: 1500, minFee: 0 }).fee).toBe(50); // 49.95 -> 50
    expect(computeQuote(10, { feeBps: 500, minFee: 0 }).fee).toBe(1); // 0.5 -> 1 (half-up)
  });
  it('a free (exchange) placement costs nothing', () => {
    expect(computeQuote(0, policy)).toEqual({ publisherPrice: 0, fee: 0, total: 0 });
  });
  it('rejects non-integer, negative and out-of-range input', () => {
    expect(() => computeQuote(10.5, policy)).toThrow(LedgerError);
    expect(() => computeQuote(-1, policy)).toThrow(LedgerError);
    expect(() => computeQuote(100, { feeBps: 10_001, minFee: 0 })).toThrow(LedgerError);
  });
  it('total always equals price + fee', () => {
    for (let p = 1; p < 5000; p += 37) {
      const q = computeQuote(p, { feeBps: 1234, minFee: 7 });
      expect(q.total).toBe(q.publisherPrice + q.fee);
    }
  });
  it('supports currency-specific floors (USD $5 vs INR ₹200) and high-ticket caps', () => {
    const multi: Parameters<typeof computeQuote>[1] = {
      feeBps: 2000,
      minFee: 20_000,
      minFeeByCurrency: { INR: 20_000, USD: 500 },
      maxFeeByCurrency: { INR: 500_000, USD: 10_000 },
    };
    // Small USD order ($10 = 1000 cents) uses the $5 floor (500 cents), NOT $200 (20000 cents)
    expect(computeQuote(1_000, multi, 'USD')).toEqual({ publisherPrice: 1_000, fee: 500, total: 1_500 });
    // Large USD order ($1,000 = 100000 cents) caps fee at $100 (10000 cents)
    expect(computeQuote(100_000, multi, 'USD')).toEqual({ publisherPrice: 100_000, fee: 10_000, total: 110_000 });
    // Small INR order (₹500 = 50000 paise) still uses ₹200 floor (20000 paise)
    expect(computeQuote(50_000, multi, 'INR')).toEqual({ publisherPrice: 50_000, fee: 20_000, total: 70_000 });
    // Large INR order (₹50,000 = 5000000 paise) caps fee at ₹5,000 (500000 paise)
    expect(computeQuote(5_000_000, multi, 'INR')).toEqual({ publisherPrice: 5_000_000, fee: 500_000, total: 5_500_000 });
    expect(() => computeQuote(1_000, { feeBps: 2000, minFee: 500, maxFeeByCurrency: { INR: 100 } }, 'INR')).toThrow(LedgerError);
  });
});

describe('buildTx', () => {
  it('rejects unbalanced, empty and fractional transactions', () => {
    const base: LedgerTx = { idempotencyKey: 'k', kind: 'top_up', currency: 'INR', entries: [] };
    expect(() => buildTx(base)).toThrow(/at least one/);
    expect(() => buildTx({ ...base, entries: [{ account: 'platform:fees', amount: 5 }] })).toThrow(/sum/);
    expect(() => buildTx({ ...base, entries: [{ account: 'platform:fees', amount: 0.5 }, { account: 'external:funding', amount: -0.5 }] })).toThrow(LedgerError);
  });
});

describe('ledger flow', () => {
  const q = computeQuote(1_000_000, policy);
  const ids = { userId: 'u1', publisherId: 'p1', orderId: 'o1', quote: q, currency: 'INR' as const };

  async function funded(amount = 2_000_000) {
    const repo = new InMemoryLedgerRepo();
    await repo.append(topUp({ userId: 'u1', amount, currency: 'INR', reference: 'pay_1' }));
    return repo;
  }
  const bal = (r: InMemoryLedgerRepo, a: Parameters<InMemoryLedgerRepo['balance']>[0]) => r.balance(a);

  it('top up, hold, release moves money to publisher and platform and conserves the total', async () => {
    const r = await funded();
    await r.append(hold(ids));
    expect(await bal(r, userAvailable('u1'))).toBe(2_000_000 - q.total);
    expect(await bal(r, userHeld('u1'))).toBe(q.total);
    await r.append(release(ids));
    expect(await bal(r, userHeld('u1'))).toBe(0);
    expect(await bal(r, publisherPayable('p1'))).toBe(1_000_000);
    expect(await bal(r, 'platform:fees')).toBe(150_000);
    expect(await bal(r, 'external:funding')).toBe(-2_000_000);
    const all = (await Promise.all([userAvailable('u1'), userHeld('u1'), publisherPayable('p1'), 'platform:fees', 'external:funding'].map((a) => bal(r, a as never)))).reduce((s, n) => s + n, 0);
    expect(all).toBe(0);
  });

  it('cannot hold more than the available balance', async () => {
    const r = await funded(500_000);
    await expect(r.append(hold(ids))).rejects.toMatchObject({ code: 'INSUFFICIENT_FUNDS' });
    expect(await bal(r, userAvailable('u1'))).toBe(500_000); // nothing moved
  });

  it('is idempotent: replaying a transaction changes nothing', async () => {
    const r = await funded();
    expect(await r.append(hold(ids))).toEqual({ applied: true });
    expect(await r.append(hold(ids))).toEqual({ applied: false });
    expect(await r.append(topUp({ userId: 'u1', amount: 2_000_000, currency: 'INR', reference: 'pay_1' }))).toEqual({ applied: false });
    expect(await bal(r, userHeld('u1'))).toBe(q.total);
    expect(await bal(r, userAvailable('u1'))).toBe(2_000_000 - q.total);
  });

  it('refunds a hold in full', async () => {
    const r = await funded();
    await r.append(hold(ids));
    await r.append(refundHold(ids));
    expect(await bal(r, userAvailable('u1'))).toBe(2_000_000);
    expect(await bal(r, userHeld('u1'))).toBe(0);
  });

  it('refunds available balance back to external funding source (per-order flow)', async () => {
    const r = new InMemoryLedgerRepo();
    await r.append(topUp({ userId: 'u1', amount: q.total, currency: 'INR', reference: 'payment:p1' }));
    await r.append(hold(ids));
    expect(await bal(r, userAvailable('u1'))).toBe(0);
    expect(await bal(r, userHeld('u1'))).toBe(q.total);

    await r.append(refundHold(ids));
    await r.append(refundToSource({ userId: 'u1', amount: q.total, currency: 'INR', reference: 'payment:p1' }));
    expect(await bal(r, userAvailable('u1'))).toBe(0);
    expect(await bal(r, userHeld('u1'))).toBe(0);
    expect(await bal(r, 'external:funding')).toBe(0);
    // Idempotent replay
    expect(await r.append(refundToSource({ userId: 'u1', amount: q.total, currency: 'INR', reference: 'payment:p1' }))).toEqual({ applied: false });
    // Over-refund rejected
    await expect(r.append(refundToSource({ userId: 'u1', amount: 100, currency: 'INR', reference: 'payment:p2' }))).rejects.toMatchObject({ code: 'INSUFFICIENT_FUNDS' });
  });

  it('cannot release or refund money that was never held', async () => {
    const r = await funded();
    await expect(r.append(release(ids))).rejects.toMatchObject({ code: 'INSUFFICIENT_FUNDS' });
    await expect(r.append(refundHold(ids))).rejects.toMatchObject({ code: 'INSUFFICIENT_FUNDS' });
  });

  it('reverses a release; the publisher goes into debt if already paid out', async () => {
    const r = await funded();
    await r.append(hold(ids));
    await r.append(release(ids));
    await r.append(payout({ publisherId: 'p1', amount: 1_000_000, currency: 'INR', reference: 'po_1' }));
    await r.append(refundReleased(ids));
    expect(await bal(r, userAvailable('u1'))).toBe(2_000_000);
    expect(await bal(r, publisherPayable('p1'))).toBe(-1_000_000);
    expect(await bal(r, 'platform:fees')).toBe(0);
  });

  it('refuses mixed currencies on one account', async () => {
    const r = await funded();
    await expect(r.append(topUp({ userId: 'u1', amount: 100, currency: 'USD', reference: 'pay_2' }))).rejects.toMatchObject({ code: 'CURRENCY_MISMATCH' });
  });

  it('concurrent holds cannot overspend', async () => {
    const r = await funded(1_200_000);
    const results = await Promise.allSettled([
      r.append(hold({ ...ids, orderId: 'a' })),
      r.append(hold({ ...ids, orderId: 'b' })),
    ]);
    expect(results.filter((x) => x.status === 'fulfilled')).toHaveLength(1);
    expect(await bal(r, userAvailable('u1'))).toBeGreaterThanOrEqual(0);
  });
});

describe('order state machine', () => {
  const all = Object.keys(ORDER_TRANSITIONS) as OrderStatus[];
  it('money is released only from verified', () => {
    for (const s of all) expect(canOrderTransition(s, 'released')).toBe(s === 'verified');
  });
  it('no way back from a terminal state, and every target state exists', () => {
    for (const s of all) for (const t of ORDER_TRANSITIONS[s]) expect(all).toContain(t);
    for (const s of ['declined', 'expired', 'cancelled', 'failed_verification', 'refunded'] as const) expect(isTerminalOrderStatus(s)).toBe(true);
  });
  it('nothing is held before approval and held states are all reachable only after approval', () => {
    for (const s of ['matched', 'contacted', 'quoted'] as const) expect(MONEY_HELD_STATES).not.toContain(s);
    expect(canOrderTransition('quoted', 'held')).toBe(false);
    expect(canOrderTransition('approved', 'held')).toBe(true);
  });
  it('published cannot be paid out without verification', () => {
    expect(canOrderTransition('published', 'released')).toBe(false);
    expect(canOrderTransition('published', 'verified')).toBe(true);
  });
});

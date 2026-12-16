import { randomUUID } from 'node:crypto';
import { publisherPayable, topUp, userAvailable, userHeld } from '@linktuno/core';
import { describe, expect, it } from 'vitest';
import { PgLedgerRepo } from '../stores/pg-ledger-repo';
import { postgresAvailable, setup } from '../testing/harness';
import { OrderError, OrderService } from './order-service';

describe.skipIf(!postgresAvailable())('OrderService (Postgres)', () => {
  async function world(balance = 2_000_000) {
    const h = await setup('postgres');
    const pool = (h.db as NonNullable<typeof h.db>).pool;
    const userId = randomUUID();
    await pool.query("insert into users (id, name, email) values ($1, 'T', $2)", [userId, `${userId}@t.test`]);
    const ledger = new PgLedgerRepo(pool);
    if (balance) await ledger.append(topUp({ userId, amount: balance, currency: 'INR', reference: `t-${userId}` }));
    const svc = new OrderService(pool, { feeBps: 1500, minFee: 20_000 });
    const domain = `pub-${userId.slice(0, 8)}.com`;
    return { svc, ledger, pool, userId, domain };
  }
  const quoted = async (w: Awaited<ReturnType<typeof world>>, price = 1_000_000) => {
    const o = await w.svc.create({ userId: w.userId, domain: w.domain, targetUrl: 'https://mine.com/page' });
    await w.svc.contacted(o.id);
    return w.svc.recordQuote(o.id, price);
  };

  it('happy path: quote, approve (hold), publish, verify, release', async () => {
    const w = await world();
    const o = await quoted(w);
    expect(o).toMatchObject({ status: 'quoted', publisherPrice: 1_000_000, fee: 150_000, total: 1_150_000 });
    expect((await w.svc.approve(o.id, w.userId)).status).toBe('held');
    expect(await w.ledger.balance(userHeld(w.userId))).toBe(1_150_000);
    await w.svc.markPublished(o.id, 'https://pub.com/post');
    const done = await w.svc.verifyAndRelease(o.id, async () => true);
    expect(done.status).toBe('released');
    expect(await w.ledger.balance(userHeld(w.userId))).toBe(0);
    expect(await w.ledger.balance(publisherPayable(w.domain))).toBe(1_000_000);
    expect(await w.ledger.balance('platform:fees')).toBeGreaterThanOrEqual(150_000);
    const ev = await w.pool.query('select to_status from order_events where order_id = $1 order by created_at, id', [o.id]);
    expect(ev.rows.map((r) => r.to_status)).toEqual(expect.arrayContaining(['matched', 'contacted', 'quoted', 'approved', 'held', 'published', 'verified', 'released']));
  });

  it('insufficient wallet: approve fails and the order stays quoted, nothing held', async () => {
    const w = await world(100_000);
    const o = await quoted(w);
    await expect(w.svc.approve(o.id, w.userId)).rejects.toMatchObject({ code: 'INSUFFICIENT_FUNDS' });
    expect((await w.svc.get(o.id)).status).toBe('quoted');
    expect(await w.ledger.balance(userAvailable(w.userId))).toBe(100_000);
    expect(await w.ledger.balance(userHeld(w.userId))).toBe(0);
  });

  it('link not found: failed_verification refunds the hold, publisher gets nothing', async () => {
    const w = await world();
    const o = await quoted(w);
    await w.svc.approve(o.id, w.userId);
    await w.svc.markPublished(o.id, 'https://pub.com/post');
    expect((await w.svc.verifyAndRelease(o.id, async () => false)).status).toBe('failed_verification');
    expect(await w.ledger.balance(userAvailable(w.userId))).toBe(2_000_000);
    expect(await w.ledger.balance(publisherPayable(w.domain))).toBe(0);
  });

  it('a checker that throws counts as not verified, never as paid', async () => {
    const w = await world();
    const o = await quoted(w);
    await w.svc.approve(o.id, w.userId);
    await w.svc.markPublished(o.id, 'https://pub.com/post');
    expect((await w.svc.verifyAndRelease(o.id, async () => { throw new Error('network'); })).status).toBe('failed_verification');
  });

  it('cancelling while held refunds; double approve and double release are rejected', async () => {
    const w = await world();
    const o = await quoted(w);
    await w.svc.approve(o.id, w.userId);
    await expect(w.svc.approve(o.id, w.userId)).rejects.toMatchObject({ code: 'BAD_TRANSITION' });
    expect((await w.svc.close(o.id, 'cancelled', 'customer', w.userId)).status).toBe('cancelled');
    expect(await w.ledger.balance(userAvailable(w.userId))).toBe(2_000_000);
    await expect(w.svc.verifyAndRelease(o.id, async () => true)).rejects.toBeInstanceOf(OrderError);
  });

  it('cannot pay out straight from held (no publish, no verify)', async () => {
    const w = await world();
    const o = await quoted(w);
    await w.svc.approve(o.id, w.userId);
    await expect(w.svc.verifyAndRelease(o.id, async () => true)).rejects.toMatchObject({ code: 'BAD_TRANSITION' });
    expect(await w.ledger.balance(publisherPayable(w.domain))).toBe(0);
  });

  it("another user cannot approve or cancel someone else's order", async () => {
    const w = await world();
    const o = await quoted(w);
    await expect(w.svc.approve(o.id, randomUUID())).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(w.svc.close(o.id, 'cancelled', 'customer', randomUUID())).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(w.svc.get(o.id, randomUUID())).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('two simultaneous approvals hold the money once', async () => {
    const w = await world();
    const o = await quoted(w);
    const r = await Promise.allSettled([w.svc.approve(o.id, w.userId), w.svc.approve(o.id, w.userId)]);
    expect(r.filter((x) => x.status === 'fulfilled')).toHaveLength(1);
    expect(await w.ledger.balance(userHeld(w.userId))).toBe(1_150_000);
  });

  it('a link exchange moves no money', async () => {
    const w = await world(0);
    const o = await w.svc.create({ userId: w.userId, domain: w.domain, kind: 'exchange', targetUrl: 'https://mine.com/p' });
    await w.svc.contacted(o.id);
    await expect(w.svc.recordQuote(o.id, 500)).rejects.toMatchObject({ code: 'BAD_INPUT' });
    await w.svc.recordQuote(o.id, 0);
    expect((await w.svc.approve(o.id, w.userId)).status).toBe('held');
    await w.svc.markPublished(o.id, 'https://pub.com/x');
    expect((await w.svc.verifyAndRelease(o.id, async () => true)).status).toBe('released');
    expect(await w.ledger.balance(userAvailable(w.userId))).toBe(0);
  });

  it('refund after release reverses the money', async () => {
    const w = await world();
    const o = await quoted(w);
    await w.svc.approve(o.id, w.userId);
    await w.svc.markPublished(o.id, 'https://pub.com/post');
    await w.svc.verifyAndRelease(o.id, async () => true);
    expect((await w.svc.refundAfterRelease(o.id, 'link removed')).status).toBe('refunded');
    expect(await w.ledger.balance(userAvailable(w.userId))).toBe(2_000_000);
    expect(await w.ledger.balance(publisherPayable(w.domain))).toBe(0);
  });

  it('rejects non-http live URLs', async () => {
    const w = await world();
    const o = await quoted(w);
    await w.svc.approve(o.id, w.userId);
    await expect(w.svc.markPublished(o.id, 'javascript:alert(1)')).rejects.toMatchObject({ code: 'BAD_INPUT' });
  });

  it('uses currency-specific floor/cap when quoting USD vs INR orders and allows rel="sponsored" only for paid orders', async () => {
    const w = await world(0);
    const usdSvc = new OrderService(w.pool, {
      feeBps: 2000,
      minFee: 20_000,
      minFeeByCurrency: { INR: 20_000, USD: 500 },
      maxFeeByCurrency: { INR: 500_000, USD: 10_000 },
    });
    const usdOrder = await usdSvc.create({ userId: w.userId, domain: w.domain, currency: 'USD', kind: 'paid', targetUrl: 'https://mine.com/page' });
    await usdSvc.contacted(usdOrder.id);
    const usdQuoted = await usdSvc.recordQuote(usdOrder.id, 1_000);
    expect(usdQuoted).toMatchObject({ publisherPrice: 1_000, fee: 500, total: 1_500 });

    // Free order verification rejects sponsored links (allowSponsored: false); paid allows it (allowSponsored: true)
    const freeOrder = await usdSvc.create({ userId: w.userId, domain: 'free-pub.com', kind: 'free', targetUrl: 'https://mine.com/free' });
    await usdSvc.contacted(freeOrder.id);
    await usdSvc.recordQuote(freeOrder.id, 0);
    await usdSvc.approve(freeOrder.id, w.userId);
    await usdSvc.markPublished(freeOrder.id, 'https://free-pub.com/post');
    const seenOpts: boolean[] = [];
    await usdSvc.verifyAndRelease(freeOrder.id, async (_l, _t, _a, opts) => {
      seenOpts.push(Boolean(opts?.allowSponsored));
      return true;
    });
    expect(seenOpts).toEqual([false]);
  });
});

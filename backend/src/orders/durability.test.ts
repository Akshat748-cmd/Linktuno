import { randomUUID } from 'node:crypto';
import { topUp } from '@linktuno/core';
import { describe, expect, it } from 'vitest';
import { PgLedgerRepo } from '../stores/pg-ledger-repo';
import { postgresAvailable, setup } from '../testing/harness';
import { recheckReleasedOrders } from './durability';
import { OrderService } from './order-service';

describe.skipIf(!postgresAvailable())('released link durability monitor (Postgres)', () => {
  const silentLog = { info: () => undefined, warn: () => undefined };

  it('flags released placements whose live link disappears or returns noindex, deduplicates same-day alerts, and skips transient fetch errors', async () => {
    const h = await setup('postgres');
    const pool = (h.db as NonNullable<typeof h.db>).pool;
    const userId = randomUUID();
    await pool.query("insert into users (id, name, email) values ($1, 'Durability', $2)", [userId, `${userId}@t.test`]);
    const ledger = new PgLedgerRepo(pool);
    await ledger.append(topUp({ userId, amount: 2_000_000, currency: 'INR', reference: `dur-${userId}` }));
    const orders = new OrderService(pool, { feeBps: 2000, minFee: 20_000 });

    const makeReleased = async (domain: string, liveUrl: string) => {
      const o = await orders.create({ userId, domain, kind: 'paid', targetUrl: 'https://buyer.test/target' });
      await orders.contacted(o.id);
      await orders.recordQuote(o.id, 100_000);
      await orders.approve(o.id, userId);
      await orders.markPublished(o.id, liveUrl);
      return orders.verifyAndRelease(o.id, async () => true);
    };

    const stillLive = await makeReleased(`live-${userId.slice(0, 6)}.com`, 'https://live.example/post');
    const removed = await makeReleased(`removed-${userId.slice(0, 6)}.com`, 'https://removed.example/post');
    const flaky = await makeReleased(`flaky-${userId.slice(0, 6)}.com`, 'https://flaky.example/post');

    const res = await recheckReleasedOrders({
      pool,
      log: silentLog,
      linkChecker: async (liveUrl) => {
        if (liveUrl.includes('flaky.example')) throw new Error('timeout');
        return liveUrl.includes('live.example');
      },
    });
    expect(res).toEqual({ checked: 3, missing: 1 });

    // Running again within 24h does not re-emit duplicate durability alerts for the already-flagged order.
    const second = await recheckReleasedOrders({
      pool,
      log: silentLog,
      linkChecker: async () => false,
    });
    const removedAlerts = await pool.query("select count(*)::int as c from order_events where order_id = $1 and note like 'durability_check_failed:%'", [removed.id]);
    const liveAlerts = await pool.query("select count(*)::int as c from order_events where order_id = $1 and note like 'durability_check_failed:%'", [stillLive.id]);
    const flakyAlerts = await pool.query("select count(*)::int as c from order_events where order_id = $1 and note like 'durability_check_failed:%'", [flaky.id]);

    expect((removedAlerts.rows[0] as { c: number }).c).toBe(1);
    expect((liveAlerts.rows[0] as { c: number }).c).toBe(1); // flagged only on the second pass
    expect((flakyAlerts.rows[0] as { c: number }).c).toBe(1); // failed on the second pass, NOT on the timeout pass
    expect(second.checked).toBe(2); // stillLive + flaky (removed skipped by 24h dedupe)
  });
});

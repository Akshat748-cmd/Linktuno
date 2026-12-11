import { createHash } from 'node:crypto';
import { LedgerError, buildTx, mustStayNonNegative, type AccountKey, type LedgerRepo, type LedgerTx, type Money } from '@linktuno/core';
import type { Pool, PoolClient } from 'pg';

type Queryable = Pick<PoolClient, 'query'>;

const fingerprintOf = (tx: LedgerTx) => createHash('sha256').update(JSON.stringify([tx.kind, tx.currency, tx.orderId ?? null, tx.entries])).digest('hex');

/**
 * Postgres ledger. Each account has one `ledger_balances` row that is locked (FOR UPDATE, in sorted order so two
 * writers cannot deadlock) while a transaction is applied, so concurrent holds can never overspend. The same
 * transaction inserts the audit entries; a CHECK constraint on the table is the last line of defence.
 */
export class PgLedgerRepo implements LedgerRepo {
  constructor(private readonly pool: Pool) {}

  async append(tx: LedgerTx): Promise<{ applied: boolean }> {
    const client = await this.pool.connect();
    try {
      await client.query('begin');
      const res = await this.appendOn(client, tx);
      await client.query('commit');
      return res;
    } catch (err) {
      await client.query('rollback').catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }

  /** Same as `append` but inside the caller's transaction (so an order state change and its money move commit together). */
  async appendOn(q: Queryable, raw: LedgerTx): Promise<{ applied: boolean }> {
    const tx = buildTx(raw);
    const fingerprint = fingerprintOf(tx);
    const ins = await q.query<{ id: string }>(
      'insert into ledger_transactions (idempotency_key, kind, currency, order_id, fingerprint) values ($1,$2,$3,$4,$5) on conflict (idempotency_key) do nothing returning id',
      [tx.idempotencyKey, tx.kind, tx.currency, tx.orderId ?? null, fingerprint],
    );
    if (ins.rowCount === 0) {
      const prior = await q.query<{ fingerprint: string }>('select fingerprint from ledger_transactions where idempotency_key = $1', [tx.idempotencyKey]);
      if (prior.rows[0]?.fingerprint !== fingerprint) throw new LedgerError('UNBALANCED', 'Idempotency key reused with different content');
      return { applied: false };
    }
    const txId = (ins.rows[0] as { id: string }).id;

    const deltas = new Map<AccountKey, number>();
    for (const e of tx.entries) deltas.set(e.account, (deltas.get(e.account) ?? 0) + e.amount);
    const accounts = [...deltas.keys()].sort();
    for (const account of accounts) {
      await q.query('insert into ledger_balances (account, currency, balance) values ($1,$2,0) on conflict (account) do nothing', [account, tx.currency]);
    }
    const locked = await q.query<{ account: string; currency: string; balance: string }>(
      'select account, currency, balance from ledger_balances where account = any($1::text[]) order by account for update',
      [accounts],
    );
    for (const row of locked.rows) {
      if (row.currency !== tx.currency) throw new LedgerError('CURRENCY_MISMATCH', `${row.account} holds ${row.currency}`);
      const next = Number(row.balance) + (deltas.get(row.account as AccountKey) as number);
      if (mustStayNonNegative(row.account as AccountKey) && next < 0) throw new LedgerError('INSUFFICIENT_FUNDS', `Insufficient funds in ${row.account}`);
      await q.query('update ledger_balances set balance = $2, updated_at = now() where account = $1', [row.account, next]);
    }
    for (const e of tx.entries) {
      await q.query('insert into ledger_entries (tx_id, account, amount) values ($1,$2,$3)', [txId, e.account, e.amount]);
    }
    return { applied: true };
  }

  async balance(account: AccountKey): Promise<Money> {
    const r = await this.pool.query<{ balance: string }>('select balance from ledger_balances where account = $1', [account]);
    return Number(r.rows[0]?.balance ?? 0);
  }
}

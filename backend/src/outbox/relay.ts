import type { Db } from '@linktuno/db';
import { sql } from 'drizzle-orm';

export interface OutboxRow {
  id: string;
  topic: string;
  dedupeKey: string;
  payload: unknown;
}

/**
 * Publishes unpublished outbox rows (written in the same transaction as the state change that caused them).
 * Safe to run on many workers at once: rows are claimed with FOR UPDATE SKIP LOCKED, and publishing uses the
 * dedupe key as the BullMQ jobId, so a crash between "published" and "marked" only causes a harmless re-add.
 * If `publish` throws, the transaction rolls back and the rows are retried on the next tick (nothing is lost).
 */
export async function relayOutbox(db: Db, publish: (row: OutboxRow) => Promise<void>, limit = 100): Promise<number> {
  return db.transaction(async (tx) => {
    const res = await tx.execute(sql`
      select id, topic, dedupe_key as "dedupeKey", payload
      from outbox
      where published_at is null
      order by created_at
      limit ${limit}
      for update skip locked`);
    const rows = res.rows as unknown as OutboxRow[];
    for (const row of rows) await publish(row);
    if (rows.length > 0) {
      await tx.execute(sql`update outbox set published_at = now() where id in (${sql.join(rows.map((r) => sql`${r.id}::uuid`), sql`, `)})`);
    }
    return rows.length;
  });
}

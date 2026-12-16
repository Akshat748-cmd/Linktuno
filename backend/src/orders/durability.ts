import type { Pool } from 'pg';
import type { LinkChecker, OrderKind } from './order-service';

type Log = { info: (o: unknown, m?: string) => void; warn: (o: unknown, m?: string) => void };

const DURABILITY_MARKER = 'durability_check_failed:';

/**
 * Nightly post-release durability monitor (guarantee window default 90 days):
 * re-checks released orders via `safeFetch` to catch silent link removals or `noindex` changes early.
 * Network timeouts/errors are skipped safely; definitive missing/noindexed placements log a deduped `order_events` alert for operator action.
 */
export async function recheckReleasedOrders(
  deps: { pool: Pool; linkChecker: LinkChecker; guaranteeDays?: number; log: Log },
  now = new Date(),
  batch = 100,
): Promise<{ checked: number; missing: number }> {
  const guaranteeDays = deps.guaranteeDays ?? 90;
  const since = new Date(now.getTime() - guaranteeDays * 86_400_000);
  const res = await deps.pool.query<{
    id: string;
    domain: string;
    kind: OrderKind;
    live_url: string;
    target_url: string;
    anchor_text: string | null;
  }>(
    `select id, domain, kind, live_url, target_url, anchor_text
       from orders
      where status = 'released'
        and live_url is not null
        and target_url is not null
        and updated_at >= $1
        and not exists (
          select 1 from order_events oe
           where oe.order_id = orders.id
             and oe.note like $2
             and oe.created_at > now() - interval '24 hours'
        )
      order by updated_at asc
      limit $3`,
    [since, `${DURABILITY_MARKER}%`, batch],
  );

  let checked = 0;
  let missing = 0;
  for (const row of res.rows) {
    checked += 1;
    let ok: boolean;
    try {
      ok = await deps.linkChecker(row.live_url, row.target_url, row.anchor_text, { allowSponsored: row.kind === 'paid' });
    } catch {
      // Transient fetch error should not raise a false missing-link alert.
      continue;
    }
    if (!ok) {
      missing += 1;
      deps.log.warn({ orderId: row.id, domain: row.domain, liveUrl: row.live_url }, 'released placement failed link durability recheck');
      await deps.pool.query(
        `insert into order_events (order_id, from_status, to_status, actor, note)
         values ($1, 'released', 'released', 'system', $2)`,
        [row.id, `${DURABILITY_MARKER} link missing or noindexed on re-check`],
      );
    }
  }
  return { checked, missing };
}

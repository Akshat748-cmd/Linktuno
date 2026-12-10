export const DAILY_SEND_CAP = 50;

/** Calendar day in UTC, e.g. "2026-12-10". */
export function utcDay(now: Date = new Date()): string {
  return now.toISOString().slice(0, 10);
}

export function remainingQuota(reservedToday: number, cap: number = DAILY_SEND_CAP): number {
  return Math.max(0, cap - reservedToday);
}

export type ReserveResult = { ok: true; reserved: number } | { ok: false; remaining: number };

/** Whole send is rejected when the selection exceeds the remaining daily quota. */
export function tryReserve(reservedToday: number, requested: number, cap: number = DAILY_SEND_CAP): ReserveResult {
  const remaining = remainingQuota(reservedToday, cap);
  if (requested > remaining) return { ok: false, remaining };
  return { ok: true, reserved: reservedToday + requested };
}

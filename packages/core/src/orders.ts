/**
 * Order lifecycle for the managed marketplace. An order = one customer, one publisher site, one placement.
 *
 *   matched -> contacted -> quoted -> approved -> held -> published -> verified -> released
 *
 * Money rules tied to the states (the service layer must follow them, tests pin them):
 *  - nothing is held before `approved`; `held` is entered together with the ledger `hold`;
 *  - `released` is reachable ONLY from `verified` (link confirmed live by our own check), never straight from `published`;
 *  - leaving `held`/`published`/`verified` for `declined`/`expired`/`cancelled`/`failed_verification` refunds the hold;
 *  - after `released`, only `refunded` (link removed) is possible.
 */
export type OrderStatus =
  | 'matched'
  | 'contacted'
  | 'quoted'
  | 'approved'
  | 'held'
  | 'published'
  | 'verified'
  | 'released'
  | 'declined'
  | 'expired'
  | 'cancelled'
  | 'failed_verification'
  | 'refunded';

export const ORDER_TRANSITIONS: Record<OrderStatus, readonly OrderStatus[]> = {
  matched: ['contacted', 'cancelled'],
  contacted: ['quoted', 'declined', 'expired', 'cancelled'],
  quoted: ['approved', 'declined', 'expired', 'cancelled'],
  approved: ['held', 'cancelled'],
  held: ['published', 'expired', 'cancelled', 'declined'],
  published: ['verified', 'failed_verification', 'cancelled'],
  verified: ['released'],
  released: ['refunded'],
  declined: [],
  expired: [],
  cancelled: [],
  failed_verification: [],
  refunded: [],
};

export function canOrderTransition(from: OrderStatus, to: OrderStatus): boolean {
  return ORDER_TRANSITIONS[from].includes(to);
}

/** States in which the customer's money is sitting in escrow. */
export const MONEY_HELD_STATES: readonly OrderStatus[] = ['held', 'published', 'verified'];

/** States that end with the hold going back to the customer. */
export const REFUND_HOLD_ON_ENTER: readonly OrderStatus[] = ['declined', 'expired', 'cancelled', 'failed_verification'];

export function isTerminalOrderStatus(s: OrderStatus): boolean {
  return ORDER_TRANSITIONS[s].length === 0;
}

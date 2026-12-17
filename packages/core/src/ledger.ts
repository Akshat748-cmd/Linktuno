/**
 * Double-entry money ledger for the managed marketplace. Pure and storage-agnostic.
 *
 * Rules (each one is enforced by `buildTx` / `LedgerRepo`, and covered by tests):
 *  - amounts are integers in minor units (paise / cents); never floats;
 *  - every transaction's entries sum to exactly zero, in one currency;
 *  - a transaction is applied once: the idempotency key makes retries (webhooks, queue redelivery) harmless;
 *  - customer accounts (available, held) can never go negative;
 *  - money held for an order is only released after the link has been verified live (enforced in the order flow, see orders.ts).
 */
export type Money = number;

export type LedgerCurrency = 'INR' | 'USD';

export type AccountKey =
  | `user:${string}:available`
  | `user:${string}:held`
  | `publisher:${string}:payable`
  | 'platform:fees'
  | 'external:funding'
  | 'external:payouts';

export interface LedgerEntry {
  account: AccountKey;
  /** Signed, non-zero. */
  amount: Money;
}

export type LedgerKind = 'top_up' | 'hold' | 'release' | 'refund_hold' | 'refund_released' | 'refund_to_source' | 'payout';

export interface LedgerTx {
  idempotencyKey: string;
  kind: LedgerKind;
  currency: LedgerCurrency;
  orderId?: string;
  entries: LedgerEntry[];
}

export class LedgerError extends Error {
  constructor(
    readonly code: 'INVALID_AMOUNT' | 'UNBALANCED' | 'INSUFFICIENT_FUNDS' | 'CURRENCY_MISMATCH' | 'EMPTY',
    message: string,
  ) {
    super(message);
  }
}

export const userAvailable = (userId: string): AccountKey => `user:${userId}:available`;
export const userHeld = (userId: string): AccountKey => `user:${userId}:held`;
export const publisherPayable = (publisherId: string): AccountKey => `publisher:${publisherId}:payable`;

/** Accounts that may never end below zero. (A publisher's payable may: a clawback after payout is a debt.) */
export function mustStayNonNegative(account: AccountKey): boolean {
  return account.startsWith('user:');
}

function positive(n: number, what: string): void {
  if (!Number.isSafeInteger(n) || n <= 0) throw new LedgerError('INVALID_AMOUNT', `${what} must be a positive whole number of minor units`);
}
function nonNegative(n: number, what: string): void {
  if (!Number.isSafeInteger(n) || n < 0) throw new LedgerError('INVALID_AMOUNT', `${what} must be a non-negative whole number of minor units`);
}

/** Validates and normalises a transaction (drops zero-value lines). Throws LedgerError. */
export function buildTx(tx: LedgerTx): LedgerTx {
  const entries = tx.entries.filter((e) => e.amount !== 0);
  if (entries.length === 0) throw new LedgerError('EMPTY', 'A transaction needs at least one non-zero entry');
  let sum = 0;
  for (const e of entries) {
    if (!Number.isSafeInteger(e.amount)) throw new LedgerError('INVALID_AMOUNT', 'Entry amounts must be whole numbers');
    sum += e.amount;
  }
  if (sum !== 0) throw new LedgerError('UNBALANCED', `Entries sum to ${sum}, expected 0`);
  return { ...tx, entries };
}

// ───────────────────────── fees and quotes ─────────────────────────

export interface FeePolicy {
  /** Fee in basis points of the publisher's price (1000 = 10 %). */
  feeBps: number;
  /** Default floor for a paid placement in minor units when `minFeeByCurrency` has no override. */
  minFee: Money;
  /** Optional per-currency fee floors in minor units (e.g. INR: 20000 = ₹200, USD: 500 = $5). */
  minFeeByCurrency?: Partial<Record<LedgerCurrency, Money>>;
  /** Optional per-currency maximum fee caps in minor units (0 / undefined = uncapped). */
  maxFeeByCurrency?: Partial<Record<LedgerCurrency, Money>>;
}

export interface Quote {
  /** What the publisher receives. 0 = a link exchange (no money moves). */
  publisherPrice: Money;
  fee: Money;
  /** What the customer pays and what is held: publisherPrice + fee. */
  total: Money;
}

/** Fee is rounded half-up, clamped between currency floor and optional cap, and zero for free/exchange placements. */
export function computeQuote(publisherPrice: Money, policy: FeePolicy, currency: LedgerCurrency = 'INR'): Quote {
  nonNegative(publisherPrice, 'Price');
  if (!Number.isInteger(policy.feeBps) || policy.feeBps < 0 || policy.feeBps > 10_000) throw new LedgerError('INVALID_AMOUNT', 'feeBps must be 0-10000');
  const floor = policy.minFeeByCurrency?.[currency] ?? policy.minFee;
  nonNegative(floor, 'Minimum fee');
  const rawCap = policy.maxFeeByCurrency?.[currency];
  if (rawCap !== undefined) nonNegative(rawCap, 'Maximum fee');
  const cap = rawCap && rawCap > 0 ? rawCap : undefined;
  if (cap !== undefined && cap < floor) throw new LedgerError('INVALID_AMOUNT', 'Maximum fee cannot be less than minimum fee');
  if (publisherPrice === 0) return { publisherPrice: 0, fee: 0, total: 0 };
  const pct = Math.floor((publisherPrice * policy.feeBps + 5_000) / 10_000);
  let fee = Math.max(floor, pct);
  if (cap !== undefined) fee = Math.min(fee, cap);
  return { publisherPrice, fee, total: publisherPrice + fee };
}

// ───────────────────────── transaction builders ─────────────────────────

export function topUp(a: { userId: string; amount: Money; currency: LedgerCurrency; reference: string }): LedgerTx {
  positive(a.amount, 'Top-up');
  return buildTx({
    idempotencyKey: `top_up:${a.reference}`,
    kind: 'top_up',
    currency: a.currency,
    entries: [
      { account: 'external:funding', amount: -a.amount },
      { account: userAvailable(a.userId), amount: a.amount },
    ],
  });
}

/**
 * Returns funds from a buyer's available balance back to the external payment source (e.g. direct PayPal refund).
 * Keeps user:available = 0 for per-order checkouts instead of leaving credit in an internal wallet.
 */
export function refundToSource(a: { userId: string; amount: Money; currency: LedgerCurrency; reference: string }): LedgerTx {
  positive(a.amount, 'Source refund');
  return buildTx({
    idempotencyKey: `refund_to_source:${a.reference}`,
    kind: 'refund_to_source',
    currency: a.currency,
    entries: [
      { account: userAvailable(a.userId), amount: -a.amount },
      { account: 'external:funding', amount: a.amount },
    ],
  });
}

export function hold(a: { userId: string; orderId: string; quote: Quote; currency: LedgerCurrency }): LedgerTx {
  positive(a.quote.total, 'Held amount');
  return buildTx({
    idempotencyKey: `hold:${a.orderId}`,
    kind: 'hold',
    orderId: a.orderId,
    currency: a.currency,
    entries: [
      { account: userAvailable(a.userId), amount: -a.quote.total },
      { account: userHeld(a.userId), amount: a.quote.total },
    ],
  });
}

/** Link verified live: the publisher is credited, Linktuno keeps its fee. */
export function release(a: { userId: string; publisherId: string; orderId: string; quote: Quote; currency: LedgerCurrency }): LedgerTx {
  positive(a.quote.total, 'Released amount');
  return buildTx({
    idempotencyKey: `release:${a.orderId}`,
    kind: 'release',
    orderId: a.orderId,
    currency: a.currency,
    entries: [
      { account: userHeld(a.userId), amount: -a.quote.total },
      { account: publisherPayable(a.publisherId), amount: a.quote.publisherPrice },
      { account: 'platform:fees', amount: a.quote.fee },
    ],
  });
}

/** Order declined, expired or cancelled before release: the held money goes back to the customer in full. */
export function refundHold(a: { userId: string; orderId: string; quote: Quote; currency: LedgerCurrency }): LedgerTx {
  positive(a.quote.total, 'Refunded amount');
  return buildTx({
    idempotencyKey: `refund_hold:${a.orderId}`,
    kind: 'refund_hold',
    orderId: a.orderId,
    currency: a.currency,
    entries: [
      { account: userHeld(a.userId), amount: -a.quote.total },
      { account: userAvailable(a.userId), amount: a.quote.total },
    ],
  });
}

/** Link removed after release: reverse the release. The publisher's payable may go negative (a debt) if they were already paid out. */
export function refundReleased(a: { userId: string; publisherId: string; orderId: string; quote: Quote; currency: LedgerCurrency }): LedgerTx {
  positive(a.quote.total, 'Refunded amount');
  return buildTx({
    idempotencyKey: `refund_released:${a.orderId}`,
    kind: 'refund_released',
    orderId: a.orderId,
    currency: a.currency,
    entries: [
      { account: publisherPayable(a.publisherId), amount: -a.quote.publisherPrice },
      { account: 'platform:fees', amount: -a.quote.fee },
      { account: userAvailable(a.userId), amount: a.quote.total },
    ],
  });
}

/** Money actually sent to a publisher (manual at first, a payment provider later). */
export function payout(a: { publisherId: string; amount: Money; currency: LedgerCurrency; reference: string }): LedgerTx {
  positive(a.amount, 'Payout');
  return buildTx({
    idempotencyKey: `payout:${a.reference}`,
    kind: 'payout',
    currency: a.currency,
    entries: [
      { account: publisherPayable(a.publisherId), amount: -a.amount },
      { account: 'external:payouts', amount: a.amount },
    ],
  });
}

// ───────────────────────── repository contract + in-memory implementation ─────────────────────────

export interface LedgerRepo {
  /**
   * Applies `tx` atomically, once. A repeated idempotency key returns `{ applied: false }` and changes nothing
   * (a repeat with different content is a bug and throws). Must reject a tx that would push a `mustStayNonNegative`
   * account below zero with INSUFFICIENT_FUNDS, and must serialise concurrent writers touching the same account.
   */
  append(tx: LedgerTx): Promise<{ applied: boolean }>;
  balance(account: AccountKey): Promise<Money>;
}

export class InMemoryLedgerRepo implements LedgerRepo {
  private readonly balances = new Map<AccountKey, number>();
  private readonly seen = new Map<string, string>();
  private readonly currencies = new Map<AccountKey, LedgerCurrency>();

  async append(raw: LedgerTx): Promise<{ applied: boolean }> {
    const tx = buildTx(raw);
    const fingerprint = JSON.stringify([tx.kind, tx.currency, tx.orderId ?? null, tx.entries]);
    const prior = this.seen.get(tx.idempotencyKey);
    if (prior !== undefined) {
      if (prior !== fingerprint) throw new LedgerError('UNBALANCED', 'Idempotency key reused with different content');
      return { applied: false };
    }
    for (const e of tx.entries) {
      const cur = this.currencies.get(e.account);
      if (cur && cur !== tx.currency) throw new LedgerError('CURRENCY_MISMATCH', `${e.account} holds ${cur}`);
    }
    for (const e of tx.entries) {
      if (mustStayNonNegative(e.account) && (this.balances.get(e.account) ?? 0) + e.amount < 0) {
        throw new LedgerError('INSUFFICIENT_FUNDS', `Insufficient funds in ${e.account}`);
      }
    }
    for (const e of tx.entries) {
      this.balances.set(e.account, (this.balances.get(e.account) ?? 0) + e.amount);
      this.currencies.set(e.account, tx.currency);
    }
    this.seen.set(tx.idempotencyKey, fingerprint);
    return { applied: true };
  }

  async balance(account: AccountKey): Promise<Money> {
    return this.balances.get(account) ?? 0;
  }
}

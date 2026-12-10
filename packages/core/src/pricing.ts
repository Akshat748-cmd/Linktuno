export type Currency = 'INR' | 'USD';

export const MAX_PRICE_MINOR = 1_000_000 * 100;

export type PriceParse = { ok: true; minor: number } | { ok: false; reason: 'INVALID' | 'OUT_OF_RANGE' };

/** Parse a user-entered price into integer minor units (paise/cents). 0 <= price <= 1,000,000, 2 decimals. */
export function parsePriceToMinor(input: string | number): PriceParse {
  let minor: number;
  if (typeof input === 'number') {
    if (!Number.isFinite(input)) return { ok: false, reason: 'INVALID' };
    const scaled = input * 100;
    if (Math.abs(scaled - Math.round(scaled)) > 1e-6) return { ok: false, reason: 'INVALID' };
    minor = Math.round(scaled);
  } else {
    const s = input.trim();
    const m = /^(\d+)(?:\.(\d{1,2}))?$/.exec(s);
    if (!m) return { ok: false, reason: 'INVALID' };
    minor = Number(m[1]) * 100 + Number((m[2] ?? '').padEnd(2, '0') || '0');
  }
  if (minor < 0 || minor > MAX_PRICE_MINOR) return { ok: false, reason: 'OUT_OF_RANGE' };
  return { ok: true, minor };
}

/** Effective price = target price if set, else the category default, else null (blocks send). */
export function effectivePriceMinor(args: {
  targetPriceMinor: number | null | undefined;
  category: string;
  categoryDefaultsMinor: Record<string, number | undefined>;
}): number | null {
  if (args.targetPriceMinor !== null && args.targetPriceMinor !== undefined) return args.targetPriceMinor;
  const fallback = args.categoryDefaultsMinor[args.category];
  return fallback === undefined ? null : fallback;
}

export function formatPrice(minor: number, currency: Currency): string {
  if (minor === 0) return 'No fee / link exchange';
  const locale = currency === 'INR' ? 'en-IN' : 'en-US';
  return new Intl.NumberFormat(locale, { style: 'currency', currency, minimumFractionDigits: 2 }).format(minor / 100);
}

import { describe, expect, it } from 'vitest';
import { effectivePriceMinor, formatPrice, parsePriceToMinor } from './pricing';

describe('parsePriceToMinor', () => {
  it('parses valid prices to minor units', () => {
    expect(parsePriceToMinor('0')).toEqual({ ok: true, minor: 0 });
    expect(parsePriceToMinor('12.5')).toEqual({ ok: true, minor: 1250 });
    expect(parsePriceToMinor('1000000')).toEqual({ ok: true, minor: 100_000_000 });
    expect(parsePriceToMinor(19.99)).toEqual({ ok: true, minor: 1999 });
  });
  it('rejects bad precision, negatives and out of range', () => {
    expect(parsePriceToMinor('1.234').ok).toBe(false);
    expect(parsePriceToMinor('-1').ok).toBe(false);
    expect(parsePriceToMinor('abc').ok).toBe(false);
    expect(parsePriceToMinor(NaN).ok).toBe(false);
    expect(parsePriceToMinor('1000000.01')).toEqual({ ok: false, reason: 'OUT_OF_RANGE' });
  });
});

describe('effectivePriceMinor', () => {
  const defaults = { technology: 5000 };
  it('prefers the target price, including an explicit 0', () => {
    expect(effectivePriceMinor({ targetPriceMinor: 0, category: 'technology', categoryDefaultsMinor: defaults })).toBe(0);
    expect(effectivePriceMinor({ targetPriceMinor: 700, category: 'technology', categoryDefaultsMinor: defaults })).toBe(700);
  });
  it('falls back to the category default, else null', () => {
    expect(effectivePriceMinor({ targetPriceMinor: null, category: 'technology', categoryDefaultsMinor: defaults })).toBe(5000);
    expect(effectivePriceMinor({ targetPriceMinor: null, category: 'pets', categoryDefaultsMinor: defaults })).toBeNull();
  });
});

describe('formatPrice', () => {
  it('renders zero as link exchange', () => {
    expect(formatPrice(0, 'INR')).toBe('No fee / link exchange');
    expect(formatPrice(150000, 'USD')).toBe('$1,500.00');
  });
});

// C0/C1 controls, line/paragraph separators, zero-width and bidi override characters.
const CONTROL_CHARS = new RegExp(
  [
    '[',
    '\\u0000-\\u001F',
    '\\u007F-\\u009F',
    '\\u2028\\u2029',
    '\\u200B-\\u200F',
    '\\u202A-\\u202E',
    '\\u2066-\\u2069',
    ']',
  ].join(''),
  'g',
);

/** Scraped fields: strip control/bidi chars, collapse whitespace, cap length (default 200). */
export function sanitizeScraped(value: unknown, max = 200): string {
  if (typeof value !== 'string') return '';
  const cleaned = value.replace(CONTROL_CHARS, ' ').replace(/\s+/g, ' ').trim();
  return cleaned.length > max ? cleaned.slice(0, max - 1).trimEnd() + '…' : cleaned;
}

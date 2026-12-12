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

/**
 * Masks an email address for UI trust previews (e.g. `editor@site.com` -> `ed***@site.com`)
 * so visitors can verify a real domain-matched mailbox was found without exposing the address to scraping or fee bypass.
 */
export function maskEmail(email: string | null | undefined): string | null {
  if (!email || typeof email !== 'string') return null;
  const trimmed = email.trim().toLowerCase();
  const at = trimmed.indexOf('@');
  if (at <= 0 || at === trimmed.length - 1) return null;
  const local = trimmed.slice(0, at);
  const domain = trimmed.slice(at + 1);
  if (!domain.includes('.') || /\s/.test(trimmed)) return null;
  const keep = local.length >= 3 ? 2 : 1;
  const prefix = local.slice(0, keep).replace(/[^a-z0-9]/g, '') || local[0] || 'c';
  return `${prefix}***@${domain}`;
}

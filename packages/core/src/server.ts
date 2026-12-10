import { createHmac } from 'node:crypto';

export interface EmailHash {
  hash: string;
  kid: number;
}

/** Trim + lowercase. */
export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

/**
 * HMAC-SHA256 of the normalised email. `kid` identifies the key so the secret
 * can be rotated by explicit migration without losing the suppression list.
 */
export function hashEmail(email: string, secret: string, kid = 1): EmailHash {
  if (secret.length < 16) throw new Error('HASH_SECRET too short');
  return { hash: createHmac('sha256', secret).update(normalizeEmail(email)).digest('hex'), kid };
}

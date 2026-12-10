import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

const VERSION = 1;

/** Parses a base64 or hex 32-byte key. */
export function parseDataKey(raw: string): Buffer {
  const asB64 = Buffer.from(raw, 'base64');
  if (asB64.length === 32) return asB64;
  const asHex = Buffer.from(raw, 'hex');
  if (asHex.length === 32) return asHex;
  throw new Error('DATA_ENCRYPTION_KEY must be 32 bytes, base64 or hex encoded.');
}

/**
 * AES-256-GCM field encryption. Layout: [version(1) | iv(12) | tag(16) | ciphertext].
 * Phase 3 wraps this key with a KMS-managed key (envelope); the stored format already carries a version byte.
 */
export function encryptField(plain: string, key: Buffer): Buffer {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const ct = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  return Buffer.concat([Buffer.from([VERSION]), iv, cipher.getAuthTag(), ct]);
}

export function decryptField(blob: Buffer, key: Buffer): string {
  if (blob.length < 1 + 12 + 16 || blob[0] !== VERSION) throw new Error('Unsupported ciphertext');
  const iv = blob.subarray(1, 13);
  const tag = blob.subarray(13, 29);
  const ct = blob.subarray(29);
  const decipher = createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ct), decipher.final()]).toString('utf8');
}

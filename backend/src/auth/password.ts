import { randomBytes, scrypt, timingSafeEqual, type ScryptOptions } from 'node:crypto';

/**
 * scrypt at N=2^15, r=8, p=1 (~32 MiB) so password hashing fits comfortably within 512 MB cloud containers.
 * Parameters are embedded in the hash, so existing hashes (e.g. N=2^17) keep verifying cleanly.
 * Format: scrypt$N$r$p$saltHex$hashHex
 */
const N = 2 ** 15;
const R = 8;
const P = 1;
const KEYLEN = 64;
const MAXMEM = 256 * 1024 * 1024;

function derive(password: string, salt: Buffer, n: number, r: number, p: number): Promise<Buffer> {
  const opts: ScryptOptions = { N: n, r, p, maxmem: MAXMEM };
  return new Promise((resolve, reject) => {
    scrypt(password.normalize('NFKC'), salt, KEYLEN, opts, (err, key) => (err ? reject(err) : resolve(key)));
  });
}

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const key = await derive(password, salt, N, R, P);
  return `scrypt$${N}$${R}$${P}$${salt.toString('hex')}$${key.toString('hex')}`;
}

export async function verifyPassword({ hash, password }: { hash: string; password: string }): Promise<boolean> {
  const parts = hash.split('$');
  if (parts.length !== 6 || parts[0] !== 'scrypt') return false;
  const [, n, r, p, saltHex, keyHex] = parts as [string, string, string, string, string, string];
  const params = [Number(n), Number(r), Number(p)];
  if (params.some((v) => !Number.isInteger(v) || v < 1) || (params[0] as number) > 2 ** 20) return false;
  const expected = Buffer.from(keyHex, 'hex');
  if (expected.length === 0) return false;
  const actual = await derive(password, Buffer.from(saltHex, 'hex'), params[0] as number, params[1] as number, params[2] as number);
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

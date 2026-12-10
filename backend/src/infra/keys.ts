import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { DecryptCommand, GenerateDataKeyCommand, KMSClient } from '@aws-sdk/client-kms';
import { decryptField, parseDataKey } from '@linktuno/db';

/**
 * Envelope encryption (ADR-006): records are encrypted with a data key (DEK); the DEK is stored next to the
 * record only in WRAPPED form, wrapped by a key-encryption key that never leaves the KMS (or, in dev, a local KEK).
 */
export interface KeyManager {
  /** A fresh DEK: plaintext for immediate use, wrapped form for storage. */
  generateDataKey(): Promise<{ plaintext: Buffer; wrapped: Buffer }>;
  unwrap(wrapped: Buffer): Promise<Buffer>;
}

/** KEK held in the process (dev/test, or a deliberately accepted fallback). Wrapped = iv(12) | tag(16) | encrypted DEK. */
export class LocalKeyManager implements KeyManager {
  constructor(private readonly kek: Buffer) {
    if (kek.length !== 32) throw new Error('KEK must be 32 bytes');
  }
  async generateDataKey() {
    const plaintext = randomBytes(32);
    const iv = randomBytes(12);
    const c = createCipheriv('aes-256-gcm', this.kek, iv);
    const ct = Buffer.concat([c.update(plaintext), c.final()]);
    return { plaintext, wrapped: Buffer.concat([iv, c.getAuthTag(), ct]) };
  }
  async unwrap(wrapped: Buffer) {
    if (wrapped.length !== 12 + 16 + 32) throw new Error('Bad wrapped key');
    const d = createDecipheriv('aes-256-gcm', this.kek, wrapped.subarray(0, 12));
    d.setAuthTag(wrapped.subarray(12, 28));
    return Buffer.concat([d.update(wrapped.subarray(28)), d.final()]);
  }
}

const CONTEXT = { app: 'linktuno', purpose: 'contact-email' };

/** AWS KMS: GenerateDataKey / Decrypt with an encryption context, so a wrapped key is useless outside this purpose. */
export class AwsKmsKeyManager implements KeyManager {
  constructor(
    private readonly client: Pick<KMSClient, 'send'>,
    private readonly keyId: string,
  ) {}
  async generateDataKey() {
    const res = await this.client.send(new GenerateDataKeyCommand({ KeyId: this.keyId, KeySpec: 'AES_256', EncryptionContext: CONTEXT }));
    if (!res.Plaintext || !res.CiphertextBlob) throw new Error('KMS returned no data key');
    return { plaintext: Buffer.from(res.Plaintext), wrapped: Buffer.from(res.CiphertextBlob) };
  }
  async unwrap(wrapped: Buffer) {
    const res = await this.client.send(new DecryptCommand({ CiphertextBlob: wrapped, KeyId: this.keyId, EncryptionContext: CONTEXT }));
    if (!res.Plaintext) throw new Error('KMS returned no plaintext');
    return Buffer.from(res.Plaintext);
  }
}

const V2 = 2;

export interface CipherOptions {
  keys: KeyManager;
  /** Pre-envelope (v1) records were encrypted directly with this key. Kept so old rows stay readable. */
  legacyKey?: Buffer | undefined;
  /** A DEK encrypts at most this many records before a new one is generated (default 5000). */
  maxUses?: number;
  /** Cache lifetime for unwrapped DEKs, ms (default 5 minutes): bounds KMS calls without keeping keys forever. */
  dekTtlMs?: number;
}

/**
 * Format v2: [0x02 | wrappedLen(2) | wrapped DEK | iv(12) | tag(16) | ciphertext].
 * Format v1 (legacy): [0x01 | iv | tag | ciphertext] under a single process key.
 */
export class EnvelopeCipher {
  private current: { plaintext: Buffer; wrapped: Buffer; uses: number; expires: number } | null = null;
  private generating: Promise<void> | null = null;
  private readonly cache = new Map<string, { key: Buffer; expires: number }>();
  private readonly maxUses: number;
  private readonly ttl: number;

  constructor(private readonly opts: CipherOptions) {
    this.maxUses = opts.maxUses ?? 5000;
    this.ttl = opts.dekTtlMs ?? 5 * 60_000;
  }

  private async currentDek() {
    const now = Date.now();
    if (!this.current || this.current.uses >= this.maxUses || this.current.expires < now) {
      // Single-flight: concurrent encrypts share one GenerateDataKey call.
      this.generating ??= this.opts.keys
        .generateDataKey()
        .then((k) => {
          this.current = { ...k, uses: 0, expires: Date.now() + this.ttl };
          this.cache.set(k.wrapped.toString('base64'), { key: k.plaintext, expires: this.current.expires });
        })
        .finally(() => {
          this.generating = null;
        });
      await this.generating;
    }
    const cur = this.current as NonNullable<typeof this.current>;
    cur.uses += 1;
    return cur;
  }

  async encrypt(plain: string): Promise<Buffer> {
    const dek = await this.currentDek();
    const iv = randomBytes(12);
    const c = createCipheriv('aes-256-gcm', dek.plaintext, iv);
    const ct = Buffer.concat([c.update(plain, 'utf8'), c.final()]);
    const len = Buffer.alloc(2);
    len.writeUInt16BE(dek.wrapped.length);
    return Buffer.concat([Buffer.from([V2]), len, dek.wrapped, iv, c.getAuthTag(), ct]);
  }

  async decrypt(blob: Buffer): Promise<string> {
    if (blob[0] === 1) {
      if (!this.opts.legacyKey) throw new Error('Legacy ciphertext but no legacy key configured');
      return decryptField(blob, this.opts.legacyKey);
    }
    if (blob[0] !== V2 || blob.length < 3) throw new Error('Unsupported ciphertext');
    const wLen = blob.readUInt16BE(1);
    const wrapped = blob.subarray(3, 3 + wLen);
    const rest = blob.subarray(3 + wLen);
    if (rest.length < 12 + 16) throw new Error('Truncated ciphertext');
    const key = await this.unwrapCached(wrapped);
    const d = createDecipheriv('aes-256-gcm', key, rest.subarray(0, 12));
    d.setAuthTag(rest.subarray(12, 28));
    return Buffer.concat([d.update(rest.subarray(28)), d.final()]).toString('utf8');
  }

  private async unwrapCached(wrapped: Buffer): Promise<Buffer> {
    const id = wrapped.toString('base64');
    const hit = this.cache.get(id);
    if (hit && hit.expires > Date.now()) return hit.key;
    const key = await this.opts.keys.unwrap(wrapped);
    this.cache.set(id, { key, expires: Date.now() + this.ttl });
    if (this.cache.size > 1000) for (const [k, v] of this.cache) if (v.expires < Date.now()) this.cache.delete(k);
    return key;
  }
}

/** KMS when KMS_KEY_ID is set, otherwise a local KEK from DATA_ENCRYPTION_KEY (dev/test). */
export function createCipher(cfg: { KMS_KEY_ID?: string | undefined; AWS_REGION?: string | undefined; DATA_ENCRYPTION_KEY: string }): EnvelopeCipher {
  const legacyKey = parseDataKey(cfg.DATA_ENCRYPTION_KEY);
  const keys: KeyManager = cfg.KMS_KEY_ID
    ? new AwsKmsKeyManager(new KMSClient(cfg.AWS_REGION ? { region: cfg.AWS_REGION } : {}), cfg.KMS_KEY_ID)
    : new LocalKeyManager(legacyKey);
  return new EnvelopeCipher({ keys, legacyKey });
}

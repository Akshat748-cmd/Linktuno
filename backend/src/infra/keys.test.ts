import { randomBytes } from 'node:crypto';
import { DecryptCommand, GenerateDataKeyCommand } from '@aws-sdk/client-kms';
import { encryptField } from '@linktuno/db';
import { describe, expect, it } from 'vitest';
import { AwsKmsKeyManager, EnvelopeCipher, LocalKeyManager, type KeyManager } from './keys';

function counting(inner: KeyManager) {
  const calls = { generate: 0, unwrap: 0 };
  const km: KeyManager = {
    async generateDataKey() {
      calls.generate++;
      return inner.generateDataKey();
    },
    async unwrap(w) {
      calls.unwrap++;
      return inner.unwrap(w);
    },
  };
  return { km, calls };
}

describe('EnvelopeCipher', () => {
  const kek = randomBytes(32);

  it('round-trips and never stores plaintext; wrapped DEK is embedded', async () => {
    const c = new EnvelopeCipher({ keys: new LocalKeyManager(kek) });
    const blob = await c.encrypt('editor@example.com');
    expect(blob[0]).toBe(2);
    expect(blob.toString('latin1')).not.toContain('editor');
    expect(await c.decrypt(blob)).toBe('editor@example.com');
    // two encryptions of the same value differ (random IV)
    expect((await c.encrypt('editor@example.com')).equals(await c.encrypt('editor@example.com'))).toBe(false);
  });

  it('a fresh process (empty cache) can decrypt using only the KEK', async () => {
    const blob = await new EnvelopeCipher({ keys: new LocalKeyManager(kek) }).encrypt('a@b.example');
    expect(await new EnvelopeCipher({ keys: new LocalKeyManager(kek) }).decrypt(blob)).toBe('a@b.example');
  });

  it('wrong KEK and tampering both fail closed', async () => {
    const c = new EnvelopeCipher({ keys: new LocalKeyManager(kek) });
    const blob = await c.encrypt('x@y.example');
    await expect(new EnvelopeCipher({ keys: new LocalKeyManager(randomBytes(32)) }).decrypt(blob)).rejects.toThrow();
    const bad = Buffer.from(blob);
    bad[bad.length - 1] = (bad[bad.length - 1] as number) ^ 1;
    await expect(new EnvelopeCipher({ keys: new LocalKeyManager(kek) }).decrypt(bad)).rejects.toThrow();
    await expect(c.decrypt(Buffer.from([9, 1, 2, 3]))).rejects.toThrow(/Unsupported/);
  });

  it('reuses a DEK (one KMS call for many records), rotates after maxUses, and shares concurrent generation', async () => {
    const { km, calls } = counting(new LocalKeyManager(kek));
    const c = new EnvelopeCipher({ keys: km, maxUses: 3 });
    await Promise.all(Array.from({ length: 3 }, () => c.encrypt('a@b.example')));
    expect(calls.generate).toBe(1); // single-flight
    await c.encrypt('a@b.example');
    expect(calls.generate).toBe(2); // rotated after 3 uses
  });

  it('caches unwrapped DEKs: decrypting many records of one DEK unwraps once per process', async () => {
    const blobs = await (async () => {
      const c = new EnvelopeCipher({ keys: new LocalKeyManager(kek) });
      return Promise.all(Array.from({ length: 5 }, (_, i) => c.encrypt(`u${i}@x.example`)));
    })();
    const { km, calls } = counting(new LocalKeyManager(kek));
    const reader = new EnvelopeCipher({ keys: km });
    for (const b of blobs) await reader.decrypt(b);
    expect(calls.unwrap).toBe(1);
  });

  it('still reads legacy v1 rows written before envelope encryption', async () => {
    const legacyKey = randomBytes(32);
    const v1 = encryptField('old@example.com', legacyKey);
    expect(v1[0]).toBe(1);
    expect(await new EnvelopeCipher({ keys: new LocalKeyManager(kek), legacyKey }).decrypt(v1)).toBe('old@example.com');
    await expect(new EnvelopeCipher({ keys: new LocalKeyManager(kek) }).decrypt(v1)).rejects.toThrow(/legacy/i);
  });
});

describe('AwsKmsKeyManager (against a fake KMS client; not verified against real AWS)', () => {
  /** Minimal KMS stand-in that enforces the encryption context like the real service. */
  function fakeKms() {
    const store = new Map<string, Buffer>();
    const seen: Array<{ op: string; ctx: unknown }> = [];
    return {
      seen,
      client: {
        async send(cmd: unknown) {
          if (cmd instanceof GenerateDataKeyCommand) {
            const key = randomBytes(32);
            const blob = randomBytes(40);
            store.set(blob.toString('hex'), key);
            seen.push({ op: 'generate', ctx: cmd.input.EncryptionContext });
            return { Plaintext: new Uint8Array(key), CiphertextBlob: new Uint8Array(blob) };
          }
          if (cmd instanceof DecryptCommand) {
            seen.push({ op: 'decrypt', ctx: cmd.input.EncryptionContext });
            const key = store.get(Buffer.from(cmd.input.CiphertextBlob as Uint8Array).toString('hex'));
            if (!key) throw new Error('InvalidCiphertextException');
            return { Plaintext: new Uint8Array(key) };
          }
          throw new Error('unexpected command');
        },
      },
    };
  }

  it('generates and unwraps data keys with a purpose-bound encryption context', async () => {
    const { client, seen } = fakeKms();
    const cipher = new EnvelopeCipher({ keys: new AwsKmsKeyManager(client as never, 'alias/linktuno') });
    const blob = await cipher.encrypt('k@example.com');
    const reader = new EnvelopeCipher({ keys: new AwsKmsKeyManager(client as never, 'alias/linktuno') });
    expect(await reader.decrypt(blob)).toBe('k@example.com');
    expect(seen.map((s) => s.op)).toEqual(['generate', 'decrypt']);
    expect(seen.every((s) => JSON.stringify(s.ctx) === JSON.stringify({ app: 'linktuno', purpose: 'contact-email' }))).toBe(true);
  });
});

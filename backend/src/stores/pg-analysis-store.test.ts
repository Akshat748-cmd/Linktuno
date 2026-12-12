import { randomUUID } from 'node:crypto';
import { encryptField, parseDataKey, schema } from '@linktuno/db';
import { getTableName, is } from 'drizzle-orm';
import { PgTable } from 'drizzle-orm/pg-core';
import { describe, expect, it } from 'vitest';
import { hashClaimToken } from '../store';
import { postgresAvailable, setup } from '../testing/harness';
import type { Pool } from 'pg';

describe.skipIf(!postgresAvailable())('Postgres integration', () => {
  async function insertUser(pool: Pool, email: string): Promise<string> {
    const id = randomUUID();
    await pool.query("insert into users (id, name, email) values ($1, 'T', $2)", [id, email]);
    return id;
  }

  it('database contains every table defined in schema.ts (no drift)', async () => {
    const h = await setup('postgres');
    const expected = (Object.values(schema) as unknown[])
      .filter((v) => is(v, PgTable))
      .map((t) => getTableName(t as PgTable));
    const { rows } = await (h.db as NonNullable<typeof h.db>).pool.query<{ table_name: string }>(
      "select table_name from information_schema.tables where table_schema = 'public'",
    );
    const actual = new Set(rows.map((r) => r.table_name));
    expect(expected.length).toBeGreaterThanOrEqual(16);
    expect(expected.filter((t) => !actual.has(t))).toEqual([]);
  });

  it('contact emails are encrypted at rest (table AND cache) but decrypt through the store', async () => {
    const h = await setup('postgres');
    const pool = (h.db as NonNullable<typeof h.db>).pool;
    const anon = h.newClient();
    const { analysisId, claimToken } = await h.create(anon, 'mysite.com');
    await h.waitFor(anon, analysisId, (v) => v.status === 'done', claimToken);

    const raw = await pool.query<{ enc: Buffer | null; hash: string | null; kid: number | null }>(
      'select contact_email_enc as enc, contact_email_hash as hash, hash_kid as kid from targets where analysis_id = $1 and contact_email_enc is not null',
      [analysisId],
    );
    expect(raw.rows.length).toBeGreaterThan(0);
    for (const row of raw.rows) {
      expect(row.enc?.toString('utf8')).not.toContain('editor@');
      expect(row.enc?.[0]).toBe(2); // envelope format: wrapped DEK is embedded, KEK is never in the DB
      expect(row.enc?.length).toBeGreaterThan(100);
      expect(row.hash).toMatch(/^[0-9a-f]{64}$/);
      expect(row.kid).toBe(1);
    }
    const cache = await pool.query<{ payload: string }>('select payload::text as payload from domain_cache');
    expect(cache.rows.length).toBe(1);
    expect(cache.rows[0]?.payload).not.toContain('@');

    const viaStore = await h.store.get(analysisId);
    expect(viaStore?.targets.find((t) => t.contactEmail)?.contactEmail).toMatch(/^editor@.+\.example$/);

    // ADR-006: API reads (`decryptContacts: false`) never select/decrypt `contact_email_enc`, yet expose hash + mask.
    const forApi = await h.store.get(analysisId, { decryptContacts: false });
    expect(forApi?.targets.every((t) => t.contactEmail === null)).toBe(true);
    const maskedTarget = forApi?.targets.find((t) => t.contactEmailHash);
    expect(maskedTarget?.contactMask).toMatch(/^ed\*\*\*@.+\.example$/);
  });

  it('claim is atomic at the SQL level: 20 concurrent claimers, exactly one wins', async () => {
    const h = await setup('postgres');
    const pool = (h.db as NonNullable<typeof h.db>).pool;
    const { analysis, claimToken } = await h.store.create({ inputUrl: 'https://x.com', analysedDomain: 'x.com', ipHash: null });
    const users = await Promise.all(Array.from({ length: 20 }, (_, i) => insertUser(pool, `u${i}@example.com`)));
    const hash = hashClaimToken(claimToken);

    const results = await Promise.all(users.map((u) => h.store.claim(analysis.id, u, hash)));
    expect(results.filter(Boolean)).toHaveLength(1);

    const stored = await h.store.get(analysis.id);
    expect(users).toContain(stored?.userId);
    expect(stored?.claimTokenHash).toBeNull();
    expect(stored?.claimExpiresAt).toBeNull();
  });

  it('claim fails for a wrong hash and for an expired token', async () => {
    const h = await setup('postgres');
    const pool = (h.db as NonNullable<typeof h.db>).pool;
    const user = await insertUser(pool, 'c@example.com');
    const { analysis, claimToken } = await h.store.create({ inputUrl: 'https://x.com', analysedDomain: 'x.com', ipHash: null });
    expect(await h.store.claim(analysis.id, user, hashClaimToken('wrong'))).toBe(false);
    await h.expireClaim(analysis.id);
    expect(await h.store.claim(analysis.id, user, hashClaimToken(claimToken))).toBe(false);
  });

  it('setTargets replaces (never duplicates) and keeps ranking order', async () => {
    const h = await setup('postgres');
    const { analysis } = await h.store.create({ inputUrl: 'https://x.com', analysedDomain: 'x.com', ipHash: null });
    const t = (domain: string) => ({
      domain,
      title: domain,
      nicheLabel: 'Tech',
      category: 'technology',
      metrics: { authority: 1 },
      acceptsGuestPosts: true,
      contactEmail: null,
      contactSource: null,
      contactStatus: 'pending' as const,
    });
    await h.store.setTargets(analysis.id, [t('a.example'), t('b.example'), t('c.example')]);
    await h.store.setTargets(analysis.id, [t('z.example'), t('y.example')]);
    const got = await h.store.get(analysis.id);
    expect(got?.targets.map((x) => x.domain)).toEqual(['z.example', 'y.example']);
  });

  it('deleting a user cascades to sessions, accounts and analyses', async () => {
    const h = await setup('postgres');
    const pool = (h.db as NonNullable<typeof h.db>).pool;
    const u = await h.signup('gone@example.com');
    const { analysisId } = await h.create(u, 'mysite.com');
    await h.waitFor(u, analysisId, (v) => v.status === 'done');

    const count = async (table: string) => Number((await pool.query(`select count(*)::int as n from ${table}`)).rows[0].n);
    expect(await count('sessions')).toBeGreaterThan(0);
    expect(await count('accounts')).toBeGreaterThan(0);
    expect(await count('analyses')).toBeGreaterThan(0);

    await pool.query("delete from users where email = 'gone@example.com'");
    expect(await count('sessions')).toBe(0);
    expect(await count('accounts')).toBe(0);
    expect(await count('analyses')).toBe(0);
    expect(await count('targets')).toBe(0);
  });

  it('stores password hashes in scrypt format only (never plaintext)', async () => {
    const h = await setup('postgres');
    const pool = (h.db as NonNullable<typeof h.db>).pool;
    await h.signup('hash@example.com', 'a-very-secret-pass');
    const { rows } = await pool.query<{ password: string }>("select password from accounts where provider_id = 'credential'");
    expect(rows[0]?.password).toMatch(/^scrypt\$131072\$8\$1\$/);
    expect(rows[0]?.password).not.toContain('a-very-secret-pass');
  });

  it('still reads rows written before envelope encryption (v1, direct key)', async () => {
    const h = await setup('postgres');
    const pool = (h.db as NonNullable<typeof h.db>).pool;
    const anon = h.newClient();
    const { analysisId, claimToken } = await h.create(anon, 'mysite.com');
    await h.waitFor(anon, analysisId, (v) => v.status === 'done', claimToken);
    const legacy = encryptField('legacy@old.example', parseDataKey(h.config.DATA_ENCRYPTION_KEY));
    await pool.query(
      'update targets set contact_email_enc = $2 where id = (select id from targets where analysis_id = $1 and contact_email_enc is not null limit 1)',
      [analysisId, legacy],
    );
    const got = await h.store.get(analysisId);
    expect(got?.targets.some((t) => t.contactEmail === 'legacy@old.example')).toBe(true);
  });
});

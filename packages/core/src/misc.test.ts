import { describe, expect, it } from 'vitest';
import { CATEGORIES, detectCategory } from './categories';
import { maskEmail, sanitizeScraped } from './sanitize';
import { CAMPAIGN_TARGET_TRANSITIONS, canTransition } from './state-machines';
import { tryReserve, utcDay } from './quota';
import { hashEmail, normalizeEmail } from './server';

describe('categories', () => {
  it('has ~25 categories plus Uncategorised', () => {
    expect(CATEGORIES.length).toBe(26);
    expect(CATEGORIES.at(-1)?.id).toBe('uncategorised');
  });
  it('detects clear signal and returns null when ambiguous/weak', () => {
    expect(detectCategory('A SaaS platform with an API for developers building cloud software')).toBe('technology');
    expect(detectCategory('Welcome to our website')).toBeNull();
  });
});

describe('sanitizeScraped', () => {
  it('strips control chars, collapses whitespace, caps length', () => {
    expect(sanitizeScraped('a\u0000b\n\n c‮')).toBe('a b c');
    expect(sanitizeScraped('x'.repeat(500)).length).toBe(200);
    expect(sanitizeScraped(42)).toBe('');
  });
});

describe('maskEmail', () => {
  it('masks local-part while preserving domain for UI trust previews', () => {
    expect(maskEmail('Editor@NorthJournal.example')).toBe('ed***@northjournal.example');
    expect(maskEmail('hi@blog.io')).toBe('h***@blog.io');
    expect(maskEmail('a@blog.io')).toBe('a***@blog.io');
    expect(maskEmail(null)).toBeNull();
    expect(maskEmail('not-an-email')).toBeNull();
  });
});

describe('state machines', () => {
  it('is monotonic for campaign targets', () => {
    expect(canTransition(CAMPAIGN_TARGET_TRANSITIONS, 'queued', 'sending')).toBe(true);
    expect(canTransition(CAMPAIGN_TARGET_TRANSITIONS, 'sent', 'bounced')).toBe(true);
    expect(canTransition(CAMPAIGN_TARGET_TRANSITIONS, 'bounced', 'sent')).toBe(false);
    expect(canTransition(CAMPAIGN_TARGET_TRANSITIONS, 'queued', 'sent')).toBe(false);
  });
});

describe('quota', () => {
  it('rejects the whole send when over remaining', () => {
    expect(tryReserve(40, 10)).toEqual({ ok: true, reserved: 50 });
    expect(tryReserve(40, 11)).toEqual({ ok: false, remaining: 10 });
    expect(utcDay(new Date('2026-12-10T23:59:59Z'))).toBe('2026-12-10');
  });
});

describe('email hashing', () => {
  const secret = 'a-long-enough-test-secret';
  it('normalises before hashing', () => {
    expect(normalizeEmail('  Foo@Bar.COM ')).toBe('foo@bar.com');
    expect(hashEmail('  Foo@Bar.COM ', secret).hash).toBe(hashEmail('foo@bar.com', secret).hash);
  });
  it('depends on the secret and carries a key id', () => {
    const a = hashEmail('a@b.com', secret, 1);
    expect(a.kid).toBe(1);
    expect(a.hash).not.toBe(hashEmail('a@b.com', 'another-long-enough-secret').hash);
    expect(() => hashEmail('a@b.com', 'short')).toThrow();
  });
});

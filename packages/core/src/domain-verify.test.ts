import { describe, expect, it } from 'vitest';
import { fileHasVerifyToken, htmlHasVerifyMeta, isVerificationStale, verificationMethods } from './domain-verify';

const T = 'abc123token';
describe('domain verification helpers', () => {
  it('finds the meta tag regardless of quote style or attribute order', () => {
    expect(htmlHasVerifyMeta(`<head><meta name="linktuno-verify" content="${T}"></head>`, T)).toBe(true);
    expect(htmlHasVerifyMeta(`<META CONTENT='${T}' NAME='Linktuno-Verify' />`, T)).toBe(true);
    expect(htmlHasVerifyMeta(`<meta content=${T} name=linktuno-verify>`, T)).toBe(true);
  });
  it('rejects wrong token, wrong name, or token outside a meta tag', () => {
    expect(htmlHasVerifyMeta(`<meta name="linktuno-verify" content="other">`, T)).toBe(false);
    expect(htmlHasVerifyMeta(`<meta name="description" content="${T}">`, T)).toBe(false);
    expect(htmlHasVerifyMeta(`<p>linktuno-verify ${T}</p>`, T)).toBe(false);
    expect(htmlHasVerifyMeta(`<!-- <meta name="x"> --> ${T}`, T)).toBe(false);
  });
  it('file must contain exactly the token', () => {
    expect(fileHasVerifyToken(`  ${T}\n`, T)).toBe(true);
    expect(fileHasVerifyToken(`${T} extra`, T)).toBe(false);
    expect(fileHasVerifyToken('', T)).toBe(false);
  });
  it('staleness after 30 days', () => {
    const now = new Date('2026-12-10T00:00:00Z');
    expect(isVerificationStale(null, now)).toBe(true);
    expect(isVerificationStale(new Date('2026-11-20T00:00:00Z'), now)).toBe(false);
    expect(isVerificationStale(new Date('2026-11-01T00:00:00Z'), now)).toBe(true);
  });
  it('methods include token', () => {
    const m = verificationMethods(T);
    expect(m.metaTag).toContain(T);
    expect(m.wellKnown.content).toBe(T);
  });
});

describe('dns verification', () => {
  it('matches the TXT value, including records split into several strings', async () => {
    const { dnsRecordsHaveToken, verificationMethods } = await import('./domain-verify');
    expect(verificationMethods(T).dns).toEqual({ type: 'TXT', name: '_linktuno-verify', value: `linktuno-verify=${T}` });
    expect(dnsRecordsHaveToken([['v=spf1 -all'], [`linktuno-verify=${T}`]], T)).toBe(true);
    expect(dnsRecordsHaveToken([['linktuno-verify=', T]], T)).toBe(true);
    expect(dnsRecordsHaveToken([[`linktuno-verify=other`]], T)).toBe(false);
    expect(dnsRecordsHaveToken([], T)).toBe(false);
  });
});

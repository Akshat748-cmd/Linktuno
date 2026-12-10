import { describe, expect, it } from 'vitest';
import { normalizeUrl, registrableDomain, sameRegistrableDomain } from './url';

function ok(input: string) {
  const r = normalizeUrl(input);
  if (!r.ok) throw new Error(`expected ok for ${input}, got ${r.reason}`);
  return r;
}
function reason(input: string) {
  const r = normalizeUrl(input);
  if (r.ok) throw new Error(`expected rejection for ${input}`);
  return r.reason;
}

describe('normalizeUrl', () => {
  it('adds https and strips www, trailing dot, case', () => {
    const r = ok('  WWW.Example.COM. ');
    expect(r.normalizedUrl).toBe('https://example.com');
    expect(r.analysedDomain).toBe('example.com');
  });

  it('keeps path and query, drops hash', () => {
    expect(ok('https://example.com/blog?a=1#top').normalizedUrl).toBe('https://example.com/blog?a=1');
  });

  it('converts IDN to punycode', () => {
    const r = ok('bücher.de');
    expect(r.host).toBe('xn--bcher-kva.de');
  });

  it('uses registrable domain including the PSL private section', () => {
    expect(ok('foo.blogspot.com').analysedDomain).toBe('foo.blogspot.com');
    expect(ok('https://x.github.io/repo').analysedDomain).toBe('x.github.io');
    expect(ok('shop.example.co.uk').analysedDomain).toBe('example.co.uk');
  });

  it('allows ports 80/443 only', () => {
    expect(ok('https://example.com:443').host).toBe('example.com');
    expect(ok('http://example.com:80').host).toBe('example.com');
    expect(reason('https://example.com:8080')).toBe('PORT_NOT_ALLOWED');
  });

  it('rejects bad schemes, credentials, IPs, localhost, no public suffix, huge input', () => {
    expect(reason('ftp://example.com')).toBe('UNSUPPORTED_SCHEME');
    expect(reason('javascript:alert(1)')).toBe('INVALID');
    expect(reason('https://user:pw@example.com')).toBe('CREDENTIALS');
    expect(reason('https://user@example.com')).toBe('CREDENTIALS');
    expect(reason('http://127.0.0.1')).toBe('IP_HOST');
    expect(reason('http://0x7f.1')).toBe('IP_HOST');
    expect(reason('http://[::1]/')).toBe('IP_HOST');
    expect(reason('localhost')).toBe('LOCALHOST');
    expect(reason('app.localhost')).toBe('LOCALHOST');
    expect(reason('intranet')).toBe('NO_PUBLIC_SUFFIX');
    expect(reason('foo.notarealtld')).toBe('NO_PUBLIC_SUFFIX');
    expect(reason('')).toBe('EMPTY');
    expect(reason(`https://example.com/${'a'.repeat(2100)}`)).toBe('TOO_LONG');
  });
});

describe('registrable domain helpers', () => {
  it('compares by registrable domain', () => {
    expect(sameRegistrableDomain('blog.example.com', 'www.example.com')).toBe(true);
    expect(sameRegistrableDomain('a.blogspot.com', 'b.blogspot.com')).toBe(false);
    expect(registrableDomain('10.0.0.1')).toBeNull();
  });
});

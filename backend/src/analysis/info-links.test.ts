import { describe, expect, it } from 'vitest';
import { mergeSignals, pickInfoLinks, type SiteSignals } from './extract';

const page = (links: string) => `<html><body>${links}</body></html>`;

describe('pickInfoLinks', () => {
  it('picks services and about pages on the same site, services first', () => {
    const html = page(`
      <a href="/about-us">About us</a>
      <a href="/services">Our services</a>
      <a href="/blog/post-1">Blog</a>
      <a href="https://other.example/services">Elsewhere</a>
      <a href="/contact">Contact</a>
      <a href="/products?id=3">Product</a>
      <a href="/solutions/ai">AI solutions</a>`);
    expect(pickInfoLinks(html, 'https://www.acme.example/', 2)).toEqual(['https://www.acme.example/services', 'https://www.acme.example/solutions/ai']);
  });
  it('returns nothing for bad base URLs or pages without such links', () => {
    expect(pickInfoLinks(page('<a href="/x">x</a>'), 'not a url')).toEqual([]);
    expect(pickInfoLinks(page('<a href="/x">x</a>'), 'https://a.example/')).toEqual([]);
  });
});

describe('mergeSignals', () => {
  const home: SiteSignals = { title: 'T', description: 'D', headings: ['H'], text: 'home '.repeat(60), scriptCount: 1 };
  it('merges readable pages and ignores near-empty ones', () => {
    const extra: SiteSignals = { title: 'S', description: '', headings: ['Services'], text: 'mobile app development '.repeat(20), scriptCount: 1 };
    const empty: SiteSignals = { ...extra, text: 'x' };
    const merged = mergeSignals(home, [extra, empty]);
    expect(merged.text).toContain('mobile app development');
    expect(merged.headings).toEqual(['H', 'Services']);
    expect(mergeSignals(home, [empty])).toBe(home);
  });
});

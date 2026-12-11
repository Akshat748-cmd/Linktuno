import { describe, expect, it } from 'vitest';
import { fakeFetcher } from '../testing/harness';
import { createLinkChecker } from './link-check';

const check = (body: string, status = 200) => createLinkChecker(fakeFetcher({ status, body }))('https://pub.com/post', 'https://mine.com/page');
const page = (inner: string, head = '') => `<html><head>${head}</head><body>${inner}</body></html>`;

describe('link checker', () => {
  it('accepts a plain link, tolerating www, trailing slash and relative-free variants', async () => {
    expect(await check(page('<a href="https://mine.com/page">x</a>'))).toBe(true);
    expect(await check(page('<a href="https://www.mine.com/page/">x</a>'))).toBe(true);
    expect(await check(page('<a href="https://MINE.com/page?utm=1#top">x</a>'))).toBe(true);
  });
  it('rejects missing, wrong-page, nofollow, sponsored and ugc links', async () => {
    expect(await check(page('<p>nothing</p>'))).toBe(false);
    expect(await check(page('<a href="https://mine.com/other">x</a>'))).toBe(false);
    expect(await check(page('<a rel="nofollow" href="https://mine.com/page">x</a>'))).toBe(false);
    expect(await check(page('<a rel="noopener sponsored" href="https://mine.com/page">x</a>'))).toBe(false);
    expect(await check(page('<a rel="ugc" href="https://mine.com/page">x</a>'))).toBe(false);
    expect(await check(page('<a href="https://evilmine.com/page">x</a>'))).toBe(false);
  });
  it('rejects noindex pages and non-200 responses', async () => {
    expect(await check(page('<a href="https://mine.com/page">x</a>', '<meta name="robots" content="noindex, follow">'))).toBe(false);
    expect(await check(page('<a href="https://mine.com/page">x</a>'), 404)).toBe(false);
  });
  it('a nofollow link next to a normal one still passes', async () => {
    expect(await check(page('<a rel="nofollow" href="https://mine.com/page">a</a><a href="https://mine.com/page">b</a>'))).toBe(true);
  });
});

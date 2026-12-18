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

  it('when an anchor text is required, only a link with that text counts', async () => {
    const withAnchor = (body: string, anchor: string) =>
      createLinkChecker(fakeFetcher({ status: 200, body }))('https://pub.com/post', 'https://mine.com/page', anchor);
    expect(await withAnchor(page('<a href="https://mine.com/page">Best  Mobile App tool</a>'), 'mobile app')).toBe(true);
    expect(await withAnchor(page('<a href="https://mine.com/page">click here</a>'), 'mobile app')).toBe(false);
    expect(await withAnchor(page('<a href="https://mine.com/page">click here</a>'), '')).toBe(true);
  });

  it('allows rel="sponsored" for paid placements when allowSponsored is true, while still blocking nofollow/ugc/noindex', async () => {
    const checkPaid = (body: string) =>
      createLinkChecker(fakeFetcher({ status: 200, body }))('https://pub.com/post', 'https://mine.com/page', null, { allowSponsored: true });
    expect(await checkPaid(page('<a rel="sponsored" href="https://mine.com/page">x</a>'))).toBe(true);
    expect(await checkPaid(page('<a rel="noopener sponsored" href="https://mine.com/page">x</a>'))).toBe(true);
    expect(await checkPaid(page('<a rel="nofollow" href="https://mine.com/page">x</a>'))).toBe(false);
    expect(await checkPaid(page('<a rel="ugc" href="https://mine.com/page">x</a>'))).toBe(false);
    expect(await checkPaid(page('<a rel="sponsored" href="https://mine.com/page">x</a>', '<meta name="robots" content="noindex">'))).toBe(false);
  });

  it('rejects self-links and enforces expectedHost when configured', async () => {
    const html = page('<a href="https://mine.com/page">x</a>');
    expect(await createLinkChecker(fakeFetcher({ status: 200, body: html }))('https://mine.com/blog/post', 'https://mine.com/page')).toBe(false);

    const checkPub = (url: string, finalUrl = url) =>
      createLinkChecker(async () => ({
        status: 200,
        headers: { 'content-type': 'text/html' },
        body: Buffer.from(html),
        text: () => html,
        finalUrl,
        redirects: finalUrl === url ? 0 : 1,
      }))(url, 'https://mine.com/page', null, { expectedHost: 'pub.com' });

    expect(await checkPub('https://pub.com/post')).toBe(true);
    expect(await checkPub('https://www.pub.com/post')).toBe(true);
    expect(await checkPub('https://blog.pub.com/post')).toBe(true);
    expect(await checkPub('https://other-site.com/post')).toBe(false);
    expect(await checkPub('https://pub.com/redir', 'https://other-site.com/post')).toBe(false);
    expect(await checkPub('https://pub.com/redir', 'https://mine.com/post')).toBe(false);
  });
});

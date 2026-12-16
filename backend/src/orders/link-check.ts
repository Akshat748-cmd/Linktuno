import type { SafeFetcher } from '@linktuno/net';
import * as cheerio from 'cheerio';
import type { LinkChecker } from './order-service';

const normHost = (h: string) => h.toLowerCase().replace(/^www\./, '');
const normPath = (p: string) => (p.length > 1 ? p.replace(/\/+$/, '') : p);

function sameTarget(href: string, base: string, target: URL): boolean {
  try {
    const u = new URL(href, base);
    return normHost(u.hostname) === normHost(target.hostname) && normPath(u.pathname) === normPath(target.pathname);
  } catch {
    return false;
  }
}

/**
 * Our own proof that a placement is real: the publisher's live page must contain a followed link to the
 * customer's URL (with the requested anchor text, when one was set), and the page itself must be indexable.
 * `nofollow` and `ugc` never count; `rel="sponsored"` is allowed when `opts.allowSponsored` is true (paid placements per Google Spam Policies).
 * The page is fetched through the SSRF-safe fetcher; any error means "not verified".
 */
export function createLinkChecker(fetcher: SafeFetcher): LinkChecker {
  return async (liveUrl, targetUrl, anchorText, opts) => {
    let target: URL;
    try {
      target = new URL(targetUrl);
    } catch {
      return false;
    }
    const res = await fetcher(liveUrl, { acceptContentTypes: ['text/html', 'application/xhtml+xml'], timeoutMs: 10_000 });
    if (res.status !== 200) return false;
    const $ = cheerio.load(res.text());
    const robots = ($('meta[name="robots"]').attr('content') ?? '').toLowerCase();
    if (robots.includes('noindex')) return false;
    const wantAnchor = anchorText?.trim().toLowerCase().replace(/\s+/g, ' ');
    const allowSponsored = opts?.allowSponsored === true;
    let found = false;
    $('a[href]').each((_, el) => {
      const rel = ($(el).attr('rel') ?? '').toLowerCase().split(/\s+/);
      if (rel.includes('nofollow') || rel.includes('ugc')) return;
      if (rel.includes('sponsored') && !allowSponsored) return;
      if (!sameTarget($(el).attr('href') ?? '', res.finalUrl, target)) return;
      if (wantAnchor && !$(el).text().toLowerCase().replace(/\s+/g, ' ').includes(wantAnchor)) return;
      found = true;
    });
    return found;
  };
}

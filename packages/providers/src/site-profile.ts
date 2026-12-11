import { detectIndustries, sanitizeScraped } from '@linktuno/core';
import { SafeFetchError, type SafeFetcher } from '@linktuno/net';
import * as cheerio from 'cheerio';
import { RobotsRules } from './robots';

export interface SiteProfile {
  title: string;
  /** Industry ids the site says it works in. */
  industries: string[];
}

/**
 * Reads a target's homepage (robots.txt respected, SSRF-safe fetcher) and works out which industries it covers,
 * e.g. an agency listing "Travel, Fintech, Astrology" under "Industries we serve". Read-only; returns null when the page
 * cannot be read or is disallowed. Nothing is inferred from outside the page.
 */
export class SiteProfiler {
  constructor(private readonly opts: { fetcher: SafeFetcher; agentToken?: string; maxIndustries?: number }) {}

  async profile(domain: string): Promise<SiteProfile | null> {
    const { fetcher, agentToken = 'LinktunoBot', maxIndustries = 6 } = this.opts;
    const origin = `https://${domain}`;
    try {
      const robots = await fetcher(`${origin}/robots.txt`, { acceptContentTypes: ['text/plain', 'text/html'], maxBytes: 200_000, timeoutMs: 6000 }).catch(() => null);
      if (robots?.status === 200 && !new RobotsRules(robots.text(), agentToken).allows('/')) return null;
      const res = await fetcher(`${origin}/`, { acceptContentTypes: ['text/html', 'application/xhtml+xml'], timeoutMs: 8000 });
      if (res.status !== 200) return null;
      const $ = cheerio.load(res.text());
      $('script, style, noscript, svg, iframe').remove();
      const title = sanitizeScraped($('title').first().text() || $('meta[property="og:title"]').attr('content'), 120);
      const description = $('meta[name="description"]').attr('content') ?? '';
      const nav = $('nav a, header a, footer a').map((_, el) => $(el).text()).get().join(' ');
      const headings = $('h1, h2, h3').map((_, el) => $(el).text()).get().join(' ');
      const body = $('body').text().slice(0, 12_000);
      const industries = detectIndustries(`${title} ${description} ${nav} ${headings} ${body}`, { max: maxIndustries }).map((h) => h.id);
      return { title, industries };
    } catch (err) {
      if (err instanceof SafeFetchError) return null;
      return null;
    }
  }
}

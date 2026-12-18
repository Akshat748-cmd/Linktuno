import { detectIndustries, sanitizeScraped } from '@linktuno/core';
import { SafeFetchError, type SafeFetcher } from '@linktuno/net';
import * as cheerio from 'cheerio';
import { isTrainingInstitute } from './discovery';
import { RobotsRules } from './robots';

export interface SiteProfile {
  title: string;
  /** Industry ids the site says it works in. */
  industries: string[];
  /** True when the site's homepage identifies it as a coaching center or training institute. */
  isTraining?: boolean;
  /** True when the site's homepage/nav displays commercial service-agency signals. */
  isAgency?: boolean;
}

const INDUSTRIES_HEADING_RE = /\b(industries|sectors|verticals)\s+(we\s+)?(serve|work\s+in|cover|focus|transform)\b|^industries(\s+we\s+serve)?$/i;
const AGENCY_SIGNAL_RE =
  /\b(hire\s+(?:dedicated\s+)?developers|industries\s+we\s+serve|custom\s+software(?:\s+development)?|our\s+services|get\s+a\s+quote|request\s+a\s+quote|book\s+a\s+demo|software\s+development\s+(?:company|services|agency)|app\s+development\s+(?:company|services|agency)|web\s+development\s+(?:company|services|agency)|digital\s+agency|it\s+consulting|staff\s+augmentation|dedicated\s+development\s+team)\b/i;

/**
 * Reads a target's homepage (robots.txt respected, SSRF-safe fetcher) and determines its core industries.
 * - For normal blogs, SaaS products, and publications, classifies strictly from core identity signals
 *   (`<title>`, `<meta description>`, `<h1>`, and top `<h2>` headings) so random client testimonials,
 *   footer links, or legal/compliance paragraphs in the body do not attach unrelated industries.
 * - Only when the page explicitly has an "Industries we serve" heading does it read that vertical section.
 */
export class SiteProfiler {
  constructor(private readonly opts: { fetcher: SafeFetcher; agentToken?: string; maxIndustries?: number }) {}

  async profile(domain: string): Promise<SiteProfile | null> {
    const { fetcher, agentToken = 'LinktunoBot', maxIndustries = 3 } = this.opts;
    const origin = `https://${domain}`;
    try {
      const robots = await fetcher(`${origin}/robots.txt`, { acceptContentTypes: ['text/plain', 'text/html'], maxBytes: 200_000, timeoutMs: 6000 }).catch(() => null);
      if (robots?.status === 200 && !new RobotsRules(robots.text(), agentToken).allows('/')) return null;
      const res = await fetcher(`${origin}/`, { acceptContentTypes: ['text/html', 'application/xhtml+xml'], timeoutMs: 8000 });
      if (res.status !== 200) return null;
      const $ = cheerio.load(res.text());
      $('script, style, noscript, svg, iframe, footer, [role="contentinfo"]').remove();
      const title = sanitizeScraped($('title').first().text() || $('meta[property="og:title"]').attr('content'), 120);
      const description = ($('meta[name="description"]').attr('content') ?? $('meta[property="og:description"]').attr('content') ?? '').slice(0, 400);
      const h1 = $('h1').map((_, el) => $(el).text()).get().slice(0, 3).join(' ');
      const topH2 = $('h2').map((_, el) => $(el).text()).get().slice(0, 8).join(' ');
      const allHeadings = `${h1} ${topH2}`;
      const isTraining = isTrainingInstitute(domain, title, `${description} ${allHeadings}`);

      // Check if this is a multi-vertical service agency with an explicit "Industries we serve" section.
      let servedSection = '';
      $('h2, h3').each((_, el) => {
        const headingText = $(el).text().trim();
        if (INDUSTRIES_HEADING_RE.test(headingText)) {
          const sectionText = $(el).nextUntil('h1, h2').text().slice(0, 1500) || $(el).parent().text().slice(0, 1500);
          servedSection += ` ${sectionText}`;
        }
      });

      const nav = $('nav a, header a').map((_, el) => $(el).text()).get().slice(0, 30).join(' ');
      const bodySample = $('body').text().replace(/\s+/g, ' ').slice(0, 6000);
      const isAgency =
        servedSection.trim().length > 0 ||
        AGENCY_SIGNAL_RE.test(`${title} ${description} ${allHeadings} ${nav} ${bodySample}`);

      let industries: string[];
      if (servedSection.trim().length > 0) {
        industries = detectIndustries(`${servedSection} ${nav} ${title}`, { max: maxIndustries, minHits: 2 }).map((h) => h.id);
      } else {
        // Focus strictly on core identity (title + meta description + H1 weighted 2x + top H2s) — never 12KB of noisy body text.
        const coreHits = detectIndustries(`${title} ${title} ${h1} ${h1} ${description} ${topH2}`, {
          max: Math.min(2, maxIndustries),
          minHits: 2,
        });
        const topScore = coreHits[0]?.hits ?? 0;
        industries = coreHits.filter((h) => h.hits >= Math.ceil(topScore * 0.55)).map((h) => h.id);
      }

      return { title, industries, isTraining, isAgency };
    } catch (err) {
      if (err instanceof SafeFetchError) return null;
      return null;
    }
  }
}

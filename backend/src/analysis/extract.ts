import { sanitizeScraped } from '@linktuno/core';
import * as cheerio from 'cheerio';

export interface SiteSignals {
  title: string;
  description: string;
  headings: string[];
  text: string;
  scriptCount: number;
}

/** Extracts a few bounded, sanitised signals from untrusted HTML. Output is plain text only. */
export function extractSiteSignals(html: string): SiteSignals {
  const $ = cheerio.load(html);
  const scriptCount = $('script').length;
  $('script, style, noscript, svg, iframe').remove();
  const title = sanitizeScraped($('title').first().text() || $('meta[property="og:title"]').attr('content'));
  const description = sanitizeScraped(
    $('meta[name="description"]').attr('content') ?? $('meta[property="og:description"]').attr('content'),
    300,
  );
  const headings = $('h1, h2')
    .slice(0, 6)
    .map((_, el) => sanitizeScraped($(el).text(), 120))
    .get()
    .filter(Boolean);
  const text = sanitizeScraped($('body').text(), 4000);
  return { title, description, headings, text, scriptCount };
}

/** Pages that render everything with JS leave almost no readable text behind. */
export function looksJsOnly(s: SiteSignals): boolean {
  return s.text.length < 150 && s.scriptCount > 0;
}

const INFO_PAGE = /(service|solution|product|offering|what-we-do|expertise|capabilit|about)/i;
const SKIP_PAGE = /(blog|news|career|job|contact|privacy|terms|login|signin|sign-in|cart|checkout|policy|press|event|case-stud|portfolio)/i;

/**
 * Up to `max` links on the same site that describe what the business does (services, products, about).
 * Same host only, no query strings, short paths: these are read with the same safe fetcher as the homepage.
 */
export function pickInfoLinks(html: string, baseUrl: string, max = 2): string[] {
  let base: URL;
  try {
    base = new URL(baseUrl);
  } catch {
    return [];
  }
  const host = (h: string) => h.toLowerCase().replace(/^www\./, '');
  const $ = cheerio.load(html);
  const scored = new Map<string, number>();
  $('a[href]').each((_, el) => {
    const href = $(el).attr('href');
    if (!href || href.startsWith('#') || /^(mailto|tel|javascript):/i.test(href)) return;
    let u: URL;
    try {
      u = new URL(href, base);
    } catch {
      return;
    }
    if (!/^https?:$/.test(u.protocol) || host(u.hostname) !== host(base.hostname) || u.search) return;
    const path = u.pathname.replace(/\/+$/, '');
    if (path === '' || path.split('/').length > 3) return;
    const label = sanitizeScraped($(el).text(), 60);
    if (SKIP_PAGE.test(path) || SKIP_PAGE.test(label)) return;
    const hit = INFO_PAGE.test(path) || INFO_PAGE.test(label);
    if (!hit) return;
    // Services/products tell more about the business than the about page.
    const score = /service|solution|product|offering|what-we-do|expertise|capabilit/i.test(`${path} ${label}`) ? 2 : 1;
    const key = `${u.origin}${path}`;
    scored.set(key, Math.max(scored.get(key) ?? 0, score));
  });
  return [...scored.entries()].sort((a, b) => b[1] - a[1]).slice(0, max).map(([k]) => k);
}

/** Adds the text and headings of extra pages to the homepage signals, each part capped so the prompt stays small. */
export function mergeSignals(home: SiteSignals, extras: SiteSignals[]): SiteSignals {
  const readable = extras.filter((e) => e.text.length >= 150);
  if (readable.length === 0) return home;
  return {
    ...home,
    headings: [...home.headings, ...readable.flatMap((e) => e.headings)].slice(0, 12),
    text: [home.text.slice(0, 2500), ...readable.map((e) => e.text.slice(0, 2000))].join(' '),
  };
}

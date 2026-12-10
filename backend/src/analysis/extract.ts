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

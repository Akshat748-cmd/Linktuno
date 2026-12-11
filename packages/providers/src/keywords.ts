import type { SiteSummary } from './llm-tasks';

const STOP = new Set(['the', 'and', 'for', 'with', 'your', 'our', 'you', 'are', 'from', 'that', 'this', 'home', 'welcome', 'about', 'contact', 'best', 'top', 'services', 'service', 'company', 'solutions']);

/**
 * No-model fallback: short phrases from the page title and headings. Deliberately modest; the model path
 * (`extractKeywords`) produces far better search phrases when a key is configured.
 */
export function heuristicKeywords(site: SiteSummary, max = 10): string[] {
  const parts = [site.title, ...site.headings, site.description].flatMap((s) => s.split(/[|\-–—:·•,.!?()\n]+/));
  const out: string[] = [];
  const seen = new Set<string>();
  for (const part of parts) {
    const words = part.toLowerCase().replace(/[^\p{L}\p{N} ]/gu, ' ').split(/\s+/).filter(Boolean);
    while (words.length > 0 && STOP.has(words[0] as string)) words.shift();
    while (words.length > 0 && STOP.has(words[words.length - 1] as string)) words.pop();
    if (words.length < 2) continue;
    const phrase = words.slice(0, 4).join(' ');
    if (phrase.length < 6 || phrase.length > 50 || seen.has(phrase)) continue;
    seen.add(phrase);
    out.push(phrase);
    if (out.length >= max) break;
  }
  return out;
}

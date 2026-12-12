import type { SiteSummary } from './llm-tasks';

const STOP = new Set([
  'the', 'a', 'an', 'and', 'or', 'for', 'with', 'your', 'our', 'you', 'are', 'from', 'that', 'this',
  'in', 'on', 'at', 'to', 'of', 'by', 'as', 'home', 'welcome', 'about', 'contact', 'best', 'top',
  'leading', 'trusted', 'official', 'global', 'modern', 'empowering', 'unlock', 'get', 'start',
  'started', 'learn', 'more', 'read', 'view', 'all', 'why', 'choose', 'us', 'we', 'let', 'lets',
  'how', 'what', 'new',
  // Leading marketing verbs ("We engineer custom software...") that otherwise skew SERPs toward job/degree queries:
  'engineer', 'craft', 'crafting', 'deliver', 'delivering', 'build', 'building', 'built', 'create', 'creating',
  'empower', 'transform', 'accelerate', 'accelerating', 'help', 'helping', 'provide', 'providing',
  'offer', 'offering', 'enable', 'enabling', 'drive', 'driving', 'scale', 'scaling', 'turn', 'turning',
]);

/** Vague corporate buzzwords that produce noisy SERPs when paired into 2-word slogans (e.g. "engineering innovation"). */
const VAGUE_BUZZWORDS = new Set([
  'innovation', 'innovations', 'excellence', 'transformation', 'transforming', 'vision',
  'mission', 'journey', 'success', 'impact', 'future', 'possible', 'reality', 'ideas',
  'idea', 'working', 'world', 'digital', 'next', 'level', 'scalable', 'seamless',
  'driven', 'powered', 'solutions', 'solution', 'engineering', 'custom',
]);

/**
 * Conversational, stat-counter, or UI boilerplate words that appear in hero taglines / stat cards
 * ("200 projects", "not just demos", "standard of excellence") rather than real Google search queries.
 */
const NON_QUERY_WORDS = new Set([
  'not', 'just', 'only', 'never', 'always', 'every', 'each', 'some', 'any', 'many', 'much', 'most',
  'very', 'really', 'truly', 'simply', 'beyond', 'without', 'within', 'between', 'among', 'across',
  'through', 'into', 'onto', 'upon', 'against', 'during', 'before', 'after', 'under', 'over',
  'again', 'already', 'still', 'even', 'also', 'too', 'here', 'there', 'where', 'when', 'while',
  'which', 'who', 'whom', 'whose', 'these', 'those', 'they', 'them', 'their', 'ours', 'yours',
  'is', 'was', 'were', 'be', 'been', 'being', 'have', 'has', 'had', 'do', 'does', 'did',
  'will', 'would', 'shall', 'should', 'can', 'could', 'may', 'might', 'must', 'of', 'to',
  'demo', 'demos', 'standard', 'standards', 'excellence', 'proven', 'ready',
  'projects', 'clients', 'customers', 'partners', 'testimonials', 'testimonial',
  'portfolio', 'faq', 'faqs', 'privacy', 'policy', 'terms', 'conditions', 'copyright', 'rights',
  'reserved', 'cookie', 'cookies', 'login', 'signin', 'signup', 'register', 'subscribe',
  'newsletter', 'quote', 'touch', 'schedule', 'call', 'click', 'submit', 'menu', 'skip',
]);

function domainBrandTokens(ownDomain?: string): Set<string> {
  const out = new Set<string>();
  if (!ownDomain) return out;
  const stem = ownDomain.trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '').replace(/^www\./, '').split('.')[0] ?? '';
  if (stem.length >= 3) {
    out.add(stem);
    for (const part of stem.split(/[-_]+/)) {
      if (part.length >= 4) out.add(part);
    }
  }
  return out;
}

/**
 * No-model fallback: concrete 2-4 word search phrases from the page title, headings, and description.
 * Strips brand names, stat numbers ("200 projects"), conversational taglines ("not just demos",
 * "standard of excellence"), and vague 2-word corporate slogans so live SERP queries stay topical.
 */
export function heuristicKeywords(site: SiteSummary, max = 10, ownDomain?: string): string[] {
  const brand = domainBrandTokens(ownDomain);
  // Split both on punctuation AND list conjunctions ("Mobile Apps and AI Development" -> separate topical phrases).
  const parts = [site.title, ...site.headings, site.description]
    .flatMap((s) => s.split(/[|\-–—:·•,.!?()/\n+&]+|\s+(?:and|or|vs|versus)\s+/i));
  const out: string[] = [];
  const seen = new Set<string>();
  for (const part of parts) {
    const rawWords = part
      .toLowerCase()
      .replace(/[^\p{L}\p{N} ]/gu, ' ')
      .split(/\s+/)
      .filter((w) => w.length > 1 && !/^\d+$/.test(w) && !brand.has(w));
    while (rawWords.length > 0 && STOP.has(rawWords[0] as string)) rawWords.shift();
    while (rawWords.length > 0 && STOP.has(rawWords[rawWords.length - 1] as string)) rawWords.pop();
    if (rawWords.length < 2) continue;
    const slice = rawWords.slice(0, 4);
    if (slice.some((w) => NON_QUERY_WORDS.has(w))) continue;
    // Drop vague 2-word slogans like "engineering innovation" or "custom solutions" unless anchored by a concrete noun.
    if (slice.length === 2 && slice.every((w) => VAGUE_BUZZWORDS.has(w))) continue;
    if (slice.length === 2 && (slice.join(' ') === 'custom software' || VAGUE_BUZZWORDS.has(slice[1] as string))) continue;
    const phrase = slice.join(' ');
    if (phrase.length < 6 || phrase.length > 50 || seen.has(phrase)) continue;
    seen.add(phrase);
    out.push(phrase);
    if (out.length >= max) break;
  }
  return out;
}

/**
 * Turns raw "who ranks for these keywords" rows into target candidates:
 * drops the user's own site and giant platforms, works out on how many keywords each site
 * ranks ABOVE the user, and ranks the result. Pure functions, no I/O.
 */
export interface RankedSite {
  domain: string;
  avgPosition: number;
  keywordsCount: number;
  /** Best (lowest) position per keyword. */
  positions: Record<string, number>;
  visibility: number;
}

/** Sites that will never answer an outreach email or sell a placement. */
const PLATFORMS = new Set([
  'wikipedia.org', 'youtube.com', 'linkedin.com', 'facebook.com', 'instagram.com', 'x.com', 'twitter.com', 'pinterest.com',
  'reddit.com', 'quora.com', 'medium.com', 'amazon.com', 'amazon.in', 'ebay.com', 'flipkart.com', 'github.com', 'stackoverflow.com',
  'stackexchange.com', 'apple.com', 'google.com', 'play.google.com', 'microsoft.com', 'wordpress.com', 'blogspot.com', 'tiktok.com',
  'yelp.com', 'glassdoor.com', 'indeed.com', 'trustpilot.com', 'g2.com', 'capterra.com', 'upwork.com', 'fiverr.com', 'geeksforgeeks.org',
  'w3schools.com', 'britannica.com', 'forbes.com', 'nytimes.com', 'bbc.com', 'cnn.com', 'hindustantimes.com', 'timesofindia.indiatimes.com',
]);

export function normalizeDomain(host: string): string {
  return host.trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '').replace(/^www\./, '');
}

export function isPlatform(domain: string): boolean {
  const d = normalizeDomain(domain);
  for (const p of PLATFORMS) if (d === p || d.endsWith(`.${p}`)) return true;
  return false;
}

export interface RankOptions {
  ownDomain: string;
  limit: number;
  /** Only sites above the user on at least this many keywords. Default 1. */
  minAbove?: number;
}

export interface RankedCandidate extends RankedSite {
  /** Phrases this site ranks for, those where it is above the user first, then by position. */
  rankingKeywords: { keyword: string; position: number; yourPosition: number | null }[];
  /** On how many of the checked keywords this site ranks above the user (user not ranking counts as below). */
  keywordsAbove: number;
}

export function rankCandidates(rows: RankedSite[], opts: RankOptions): RankedCandidate[] {
  const own = normalizeDomain(opts.ownDomain);
  const ownRow = rows.find((r) => normalizeDomain(r.domain) === own);
  const ownPos = ownRow?.positions ?? {};
  const merged = new Map<string, RankedSite>();
  for (const r of rows) {
    const d = normalizeDomain(r.domain);
    if (!d || d === own || d.endsWith(`.${own}`) || isPlatform(d)) continue;
    const prev = merged.get(d);
    if (!prev) merged.set(d, { ...r, domain: d });
    else {
      for (const [k, p] of Object.entries(r.positions)) prev.positions[k] = Math.min(prev.positions[k] ?? Infinity, p);
      prev.keywordsCount = Object.keys(prev.positions).length;
      prev.visibility += r.visibility;
    }
  }
  const out: RankedCandidate[] = [];
  for (const r of merged.values()) {
    const keywordsAbove = Object.entries(r.positions).filter(([k, p]) => p < (ownPos[k] ?? Infinity)).length;
    const rankingKeywords = Object.entries(r.positions)
      .map(([keyword, position]) => ({ keyword, position, yourPosition: ownPos[keyword] ?? null }))
      .sort((a, b) => Number(b.position < (b.yourPosition ?? Infinity)) - Number(a.position < (a.yourPosition ?? Infinity)) || a.position - b.position || a.keyword.localeCompare(b.keyword))
      .slice(0, 12);
    if (keywordsAbove >= (opts.minAbove ?? 1)) out.push({ ...r, keywordsAbove, rankingKeywords });
  }
  out.sort((a, b) => b.keywordsAbove - a.keywordsAbove || b.visibility - a.visibility || a.avgPosition - b.avgPosition || a.domain.localeCompare(b.domain));
  return out.slice(0, opts.limit);
}

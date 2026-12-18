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
  'clutch.co', 'goodfirms.co', 'designrush.com', 'ambitionbox.com', 'crunchbase.com', 'zoominfo.com', 'justdial.com', 'indiamart.com',
  'sulekha.com', 'urbanpro.com', 'coursera.org', 'udemy.com', 'edx.org', 'tutorialspoint.com', 'javatpoint.com', 'simplilearn.com',
  'intellipaat.com', 'upgrad.com', 'edureka.co', 'mygreatlearning.com', 'greatlearning.in', 'scaler.com', 'codingninjas.com', 'guvi.in',
  'shiksha.com', 'collegedunia.com', 'careers360.com', 'byjus.com', 'unacademy.com', 'vedantu.com', 'npmjs.com', 'pypi.org',
  'scribd.com', 'slideshare.net', 'issuu.com', 'researchgate.net', 'dev.to', 'hashnode.com', 'substack.com', 'patreon.com',
  'behance.net', 'dribbble.com', 'vimeo.com', 'soundcloud.com', 'spotify.com', 'android.com', 'oracle.com', 'ibm.com',
  'salesforce.com', 'adobe.com', 'cloudflare.com', 'mozilla.org', 'digitalocean.com', 'docker.com', 'kubernetes.io',
  'openai.com', 'anthropic.com', 'huggingface.co', 'kaggle.com', 'leetcode.com', 'hackerrank.com', 'freecodecamp.org',
  'codecademy.com', 'pluralsight.com', 'datacamp.com',
]);

export function normalizeDomain(host: string): string {
  return host.trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '').replace(/^www\./, '');
}

/** Academic, government, and military domains never accept paid guest posts or B2B link exchanges. */
const NON_COMMERCIAL_TLD_RE = /\.(edu|gov|mil)$|\.(edu|ac|gov|mil|nic|sch)\.[a-z]{2,3}$/i;

/** Official vendor documentation/support portals (`developer.android.com`, `docs.python.org`, `support.apple.com`). */
const OFFICIAL_DOCS_SUBDOMAIN_RE = /^(developer|developers|docs|documentation|support|help|status)\.[a-z0-9.-]+\.[a-z]{2,}$/i;

export function isPlatform(domain: string): boolean {
  const d = normalizeDomain(domain);
  if (NON_COMMERCIAL_TLD_RE.test(d) || OFFICIAL_DOCS_SUBDOMAIN_RE.test(d)) return true;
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

const TRAINING_HOST_RE =
  /(?:^|[.-])(coaching|classes|tutorials?|institutes?|university|universities|college|colleges|varsity|gurukul|pathshala|shiksha|vidya)(?:[.-]|$)|(coaching|traininginstitute|ittraining|classes|university)\./i;

const TRAINING_TEXT_RE =
  /\b(training\s+institute|coaching\s+(?:center|centre|institute|classes)|certification\s+courses?|online\s+(?:training|certification)\s+courses?|placement\s+(?:training|assistance|guarantee)|job\s+oriented\s+courses?|classroom\s+training|industrial\s+training|summer\s+training|live\s+instructor|enroll\s+now|batch(?:es)?\s+starting|course\s+(?:fees?|curriculum|syllabus)|it\s+training\s+(?:in|center|centre|institute)|university|bachelor\s+of|master\s+of|degree\s+programs?|online\s+degrees?|admissions?\s+open)\b/i;

/**
 * True when a site is a coaching center, training institute, or course academy — irrelevant for B2B/SaaS/agency
 * guest-posting and link-exchange outreach unless the user's own analysed website is in the `education` category.
 */
export function isTrainingInstitute(domain: string, title = '', description = ''): boolean {
  const d = normalizeDomain(domain);
  if (TRAINING_HOST_RE.test(d)) return true;
  const hay = `${title} ${description}`;
  return TRAINING_TEXT_RE.test(hay);
}

/**
 * Rule-based site-type classifier (Phase A.5): identifies listicles, directories, blogs/publications,
 * and potential direct competitors from domain + title signals before optional LLM refinement.
 */
export function detectSiteType(
  domain: string,
  title: string,
): 'competitor' | 'blog' | 'listicle' | 'directory' | 'other' {
  const d = domain.toLowerCase();
  const t = title.toLowerCase();
  if (/\b(top\s+\d+|\d+\s+best\b|best\s+[a-z0-9]|roundup|alternatives|compared|comparison|vs\b|reviews?\s*&\s*guides|guides\s*&\s*reviews)\b/.test(t)) {
    return 'listicle';
  }
  if (/\b(directory|listings?|catalog|catalogue|index|find\s+a\s+|top\s+agencies|verified\s+agencies)\b/.test(t) || /(directory|index)\./.test(d)) {
    return 'directory';
  }
  if (
    /\b(hire\s+developers|software\s+development|app\s+development|web\s+development|development\s+company|development\s+services|software\s+company|digital\s+agency|consulting|it\s+services|custom\s+software|solutions?|get\s+a\s+quote|book\s+a\s+demo|platform|app\s+builder|website\s+builder|pricing|free\s+trial|sign\s+up|turn\s+an?\s+idea\s+into)\b/.test(t)
  ) {
    return 'competitor';
  }
  if (
    /\b(blog|journal|weekly|daily|digest|times|press|news|post|notes|magazine|stories|insights|advice|how-tos?|resource|guide|guides|tutorial|tutorials|handbook|editorial|articles?)\b/.test(t) ||
    /(blog|journal|review|weekly|notes|digest|press|guide|post|daily|times)/.test(d)
  ) {
    return 'blog';
  }
  return 'other';
}

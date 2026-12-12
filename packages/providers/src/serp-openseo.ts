import { isTrainingInstitute, normalizeDomain, rankCandidates, type RankedSite } from './discovery';
import type { OpenSeoClient } from './openseo';
import type { Candidate, SerpProvider } from './types';

interface CompetitorRow {
  domain?: unknown;
  avg_position?: unknown;
  keywords_count?: unknown;
  visibility?: unknown;
  keywords_positions?: unknown;
}

interface SerpItemRow {
  type?: unknown;
  position?: unknown;
  title?: unknown;
  url?: unknown;
  domain?: unknown;
  description?: unknown;
}

interface SerpKeywordResult {
  keyword?: unknown;
  ok?: unknown;
  items?: unknown;
}

const MAX_QUERIES_PER_CALL = 10;

function num(v: unknown): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : 0;
}

function hostFromUrl(raw: unknown): string {
  if (typeof raw !== 'string' || !raw) return '';
  try {
    const h = normalizeDomain(new URL(raw).hostname);
    if (!h || h === 'google.com' || h.startsWith('google.') || h.endsWith('.google.com')) return '';
    return h;
  } catch {
    return '';
  }
}

/** Validates one vendor row from `find_serp_competitors`; anything malformed is dropped rather than trusted. */
export function parseCompetitor(row: CompetitorRow): RankedSite | null {
  if (typeof row.domain !== 'string' || !row.domain) return null;
  const positions: Record<string, number> = {};
  if (row.keywords_positions && typeof row.keywords_positions === 'object') {
    for (const [k, v] of Object.entries(row.keywords_positions as Record<string, unknown>)) {
      const ps = Array.isArray(v) ? v.filter((x): x is number => typeof x === 'number' && x > 0) : [];
      if (ps.length) positions[k] = Math.min(...ps);
    }
  }
  return {
    domain: row.domain,
    avgPosition: num(row.avg_position),
    keywordsCount: Object.keys(positions).length || num(row.keywords_count),
    positions,
    visibility: num(row.visibility),
  };
}

/**
 * Aggregates live Google SERP rows (`get_serp_results`) into strictly organic per-domain rankings.
 * Paid ads, Maps/Local Pack, People Also Ask, AI Overviews, and other non-organic blocks are excluded.
 */
export function parseSerpResults(
  results: SerpKeywordResult[],
  opts: { excludeTraining?: boolean } = {},
): { sites: RankedSite[]; titles: Map<string, string> } {
  const byDomain = new Map<string, { positions: Record<string, number>; bestTitlePos: number; title: string }>();
  const trainingBlocked = new Set<string>();

  for (const res of results) {
    if (res.ok !== true || typeof res.keyword !== 'string' || !res.keyword.trim() || !Array.isArray(res.items)) continue;
    const keyword = res.keyword.trim();
    for (const raw of res.items as SerpItemRow[]) {
      if (!raw || typeof raw !== 'object') continue;
      // Keep ONLY true organic web results (`type` is 'organic' or omitted/null on plain organic rows).
      if (raw.type !== undefined && raw.type !== null && raw.type !== 'organic') continue;
      const pos = typeof raw.position === 'number' && Number.isFinite(raw.position) && raw.position > 0 ? Math.round(raw.position) : 0;
      if (pos <= 0) continue;
      const domain = typeof raw.domain === 'string' && raw.domain.trim() ? normalizeDomain(raw.domain) : hostFromUrl(raw.url);
      if (!domain || !domain.includes('.')) continue;

      const rawTitle = typeof raw.title === 'string' ? raw.title.trim() : '';
      const rawDesc = typeof raw.description === 'string' ? raw.description.trim() : '';
      if (opts.excludeTraining && (trainingBlocked.has(domain) || isTrainingInstitute(domain, rawTitle, rawDesc))) {
        trainingBlocked.add(domain);
        byDomain.delete(domain);
        continue;
      }

      let acc = byDomain.get(domain);
      if (!acc) {
        acc = { positions: {}, bestTitlePos: Infinity, title: '' };
        byDomain.set(domain, acc);
      }
      const prev = acc.positions[keyword];
      if (prev === undefined || pos < prev) acc.positions[keyword] = pos;

      if (rawTitle && pos < acc.bestTitlePos) {
        acc.bestTitlePos = pos;
        acc.title = rawTitle;
      }
    }
  }

  const sites: RankedSite[] = [];
  const titles = new Map<string, string>();
  for (const [domain, acc] of byDomain) {
    const vals = Object.values(acc.positions);
    if (vals.length === 0) continue;
    const avgPosition = vals.reduce((s, p) => s + p, 0) / vals.length;
    const visibility = vals.reduce((s, p) => s + 1 / p, 0);
    sites.push({
      domain,
      avgPosition,
      keywordsCount: vals.length,
      positions: acc.positions,
      visibility,
    });
    if (acc.title) titles.set(domain, acc.title);
  }
  return { sites, titles };
}

export interface OpenSeoSerpOptions {
  locationCode?: number;
  languageCode?: string;
  /** Organic results read per keyword (multiple of 10, 10..100). Default 20 (pages 1–2). */
  depth?: number;
}

/**
 * Live organic Google SERP discovery through OpenSEO's `get_serp_results` (with organic-only
 * `find_serp_competitors` fallback if live SERP returns empty). Excludes Paid Ads, Local Map Pack,
 * and People Also Ask boxes so positions match real Google organic search results.
 */
export class OpenSeoSerpProvider implements SerpProvider {
  readonly needsKeywords = true;

  constructor(
    private readonly client: Pick<OpenSeoClient, 'callTool'>,
    private readonly opts: OpenSeoSerpOptions = {},
  ) {}

  async findCompetitors(q: { niche: string; category: string; ownDomain: string; limit: number; keywords?: string[] }): Promise<Candidate[]> {
    const keywords = (q.keywords ?? []).map((k) => k.trim()).filter(Boolean).slice(0, 30);
    if (keywords.length === 0) return [];

    const locationCode = this.opts.locationCode ?? 2356;
    const languageCode = this.opts.languageCode ?? 'en';
    const depth = this.opts.depth ?? 20;

    const chunks: string[][] = [];
    for (let i = 0; i < keywords.length; i += MAX_QUERIES_PER_CALL) {
      chunks.push(keywords.slice(i, i + MAX_QUERIES_PER_CALL));
    }

    let rows: RankedSite[] = [];
    let titles = new Map<string, string>();

    try {
      const batches = await Promise.all(
        chunks.map((chunk) =>
          this.client.callTool<{ results?: SerpKeywordResult[] }>('get_serp_results', {
            queries: chunk.map((keyword) => ({ keyword, locationCode, languageCode, device: 'desktop' })),
            depth,
          }),
        ),
      );
      const allResults = batches.flatMap((b) => b.results ?? []);
      const parsed = parseSerpResults(allResults, { excludeTraining: q.category !== 'education' });
      rows = parsed.sites;
      titles = parsed.titles;
    } catch {
      rows = [];
    }

    // Resilient fallback if live SERP failed or returned no organic rows: query Labs strictly with `resultTypes: ['organic']`.
    if (rows.length === 0) {
      const res = await this.client.callTool<{ competitors?: CompetitorRow[] }>('find_serp_competitors', {
        keywords,
        locationCode,
        languageCode,
        resultTypes: ['organic'],
        sortBy: 'keyword_count',
        limit: Math.min(100, Math.max(50, q.limit * 2)),
      });
      rows = (res.competitors ?? [])
        .map(parseCompetitor)
        .filter((r): r is RankedSite => r !== null && (q.category === 'education' || !isTrainingInstitute(r.domain)));
    }

    return rankCandidates(rows, { ownDomain: q.ownDomain, limit: q.limit }).map((r) => ({
      domain: r.domain,
      title: titles.get(r.domain) || r.domain,
      nicheLabel: q.niche,
      category: q.category,
      metrics: {
        keywordsAbove: r.keywordsAbove,
        keywordsChecked: keywords.length,
        avgPosition: Math.round(r.avgPosition * 10) / 10,
        visibility: Math.round(r.visibility * 100) / 100,
      },
      acceptsGuestPosts: null,
      details: { rankingKeywords: r.rankingKeywords },
    }));
  }
}

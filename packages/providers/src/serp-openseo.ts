import { rankCandidates, type RankedSite } from './discovery';
import type { OpenSeoClient } from './openseo';
import type { Candidate, SerpProvider } from './types';

interface CompetitorRow {
  domain?: unknown;
  avg_position?: unknown;
  keywords_count?: unknown;
  visibility?: unknown;
  keywords_positions?: unknown;
}

function num(v: unknown): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : 0;
}

/** Validates one vendor row; anything malformed is dropped rather than trusted. */
export function parseCompetitor(row: CompetitorRow): RankedSite | null {
  if (typeof row.domain !== 'string' || !row.domain) return null;
  const positions: Record<string, number> = {};
  if (row.keywords_positions && typeof row.keywords_positions === 'object') {
    for (const [k, v] of Object.entries(row.keywords_positions as Record<string, unknown>)) {
      const ps = Array.isArray(v) ? v.filter((x): x is number => typeof x === 'number' && x > 0) : [];
      if (ps.length) positions[k] = Math.min(...ps);
    }
  }
  return { domain: row.domain, avgPosition: num(row.avg_position), keywordsCount: Object.keys(positions).length || num(row.keywords_count), positions, visibility: num(row.visibility) };
}

export interface OpenSeoSerpOptions {
  locationCode?: number;
  languageCode?: string;
}

/**
 * Real "who ranks above you" discovery through OpenSEO's `find_serp_competitors`.
 * Needs the user's keywords (from `extractKeywords`); the user's own site is included in the
 * same call so we can tell on which keywords a competitor really ranks above them.
 */
export class OpenSeoSerpProvider implements SerpProvider {
  readonly needsKeywords = true;

  constructor(
    private readonly client: Pick<OpenSeoClient, 'callTool'>,
    private readonly opts: OpenSeoSerpOptions = {},
  ) {}

  async findCompetitors(q: { niche: string; category: string; ownDomain: string; limit: number; keywords?: string[] }): Promise<Candidate[]> {
    const keywords = (q.keywords ?? []).map((k) => k.trim()).filter(Boolean).slice(0, 100);
    if (keywords.length === 0) return [];
    const res = await this.client.callTool<{ competitors?: CompetitorRow[] }>('find_serp_competitors', {
      keywords,
      locationCode: this.opts.locationCode ?? 2356,
      languageCode: this.opts.languageCode ?? 'en',
    });
    const rows = (res.competitors ?? []).map(parseCompetitor).filter((r): r is RankedSite => r !== null);
    return rankCandidates(rows, { ownDomain: q.ownDomain, limit: q.limit }).map((r) => ({
      domain: r.domain,
      title: r.domain,
      nicheLabel: q.niche,
      category: q.category,
      metrics: { keywordsAbove: r.keywordsAbove, keywordsChecked: keywords.length, avgPosition: Math.round(r.avgPosition * 10) / 10, visibility: Math.round(r.visibility * 100) / 100 },
      acceptsGuestPosts: null,
      details: { rankingKeywords: r.rankingKeywords },
    }));
  }
}

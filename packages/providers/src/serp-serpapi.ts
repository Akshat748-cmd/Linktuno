import { isTrainingInstitute, normalizeDomain, rankCandidates, type RankedSite } from './discovery';
import { parseSerpResults } from './serp-openseo';
import type { Candidate, SerpProvider } from './types';

/** Thrown when SerpApi refuses the request in a way that retrying will not fix (bad key, no searches left). */
export class SerpApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = 'SerpApiError';
  }
}

export type SerpApiFetch = (url: string, init: { signal: AbortSignal }) => Promise<{ ok: boolean; status: number; text(): Promise<string> }>;

export interface SerpApiOptions {
  apiKey: string;
  /** Google country code, e.g. "in" or "us". */
  gl?: string;
  /** Interface language, e.g. "en". */
  hl?: string;
  /** Parallel searches. SerpApi's free plan allows 50 per hour in total. */
  concurrency?: number;
  fetch?: SerpApiFetch;
}

const ENDPOINT = 'https://serpapi.com/search.json';
const ACCOUNT_ENDPOINT = 'https://serpapi.com/account.json';

export interface SerpApiAccountQuota {
  used: number;
  limit: number;
  remaining: number;
  planName?: string;
}

/**
 * Fetches live monthly search usage from SerpApi's free Account API (consumes 0 search credits).
 * Returns null cleanly if SerpApi is unreachable or returns an unexpected response.
 */
export async function fetchSerpApiAccount(
  apiKey: string,
  doFetch: SerpApiFetch = (url, init) => fetch(url, init),
): Promise<SerpApiAccountQuota | null> {
  if (!apiKey.trim()) return null;
  try {
    const params = new URLSearchParams({ api_key: apiKey });
    const res = await doFetch(`${ACCOUNT_ENDPOINT}?${params.toString()}`, { signal: AbortSignal.timeout(8_000) });
    if (!res.ok) return null;
    const body = JSON.parse(await res.text()) as {
      this_month_usage?: unknown;
      searches_per_month?: unknown;
      total_searches_left?: unknown;
      plan_searches_left?: unknown;
      plan_name?: unknown;
    };
    const used = typeof body.this_month_usage === 'number' && Number.isFinite(body.this_month_usage) ? Math.max(0, Math.round(body.this_month_usage)) : null;
    const limit = typeof body.searches_per_month === 'number' && Number.isFinite(body.searches_per_month) ? Math.max(0, Math.round(body.searches_per_month)) : null;
    if (used === null || limit === null || limit <= 0) return null;
    const leftRaw =
      typeof body.total_searches_left === 'number'
        ? body.total_searches_left
        : typeof body.plan_searches_left === 'number'
          ? body.plan_searches_left
          : Math.max(0, limit - used);
    const remaining = Math.max(0, Math.round(leftRaw));
    return {
      used,
      limit,
      remaining,
      ...(typeof body.plan_name === 'string' && body.plan_name ? { planName: body.plan_name } : {}),
    };
  } catch {
    return null;
  }
}

interface OrganicRow {
  position?: unknown;
  title?: unknown;
  link?: unknown;
  snippet?: unknown;
}

/**
 * Live organic Google results through SerpApi. One search per keyword, first results page only (about 10 sites):
 * Google no longer returns more than that per request, and every extra page would use another search from the plan.
 * Only `organic_results` are read, so ads, maps and answer boxes never count towards a position.
 */
export class SerpApiSerpProvider implements SerpProvider {
  readonly needsKeywords = true;
  private readonly doFetch: SerpApiFetch;

  constructor(private readonly opts: SerpApiOptions) {
    this.doFetch = opts.fetch ?? ((url, init) => fetch(url, init));
  }

  private async search(keyword: string): Promise<{ keyword: string; ok: boolean; items: unknown[] }> {
    const params = new URLSearchParams({ engine: 'google', q: keyword, gl: this.opts.gl ?? 'in', hl: this.opts.hl ?? 'en', api_key: this.opts.apiKey });
    const res = await this.doFetch(`${ENDPOINT}?${params.toString()}`, { signal: AbortSignal.timeout(20_000) });
    if (res.status === 401 || res.status === 403) throw new SerpApiError('SerpApi rejected the API key.', res.status);
    if (res.status === 429) throw new SerpApiError('SerpApi limit reached (searches per hour or per month).', res.status);
    if (!res.ok) return { keyword, ok: false, items: [] };
    let body: { organic_results?: unknown; error?: unknown };
    try {
      body = JSON.parse(await res.text()) as typeof body;
    } catch {
      return { keyword, ok: false, items: [] };
    }
    if (typeof body.error === 'string') {
      // "Google hasn't returned any results for this query." is a normal empty result, anything else is a real failure.
      if (/hasn't returned any results/i.test(body.error)) return { keyword, ok: true, items: [] };
      if (/run out of searches|invalid api key|account/i.test(body.error)) throw new SerpApiError(`SerpApi: ${body.error}`, 402);
      return { keyword, ok: false, items: [] };
    }
    const rows = Array.isArray(body.organic_results) ? (body.organic_results as OrganicRow[]) : [];
    const items = rows.map((r, i) => ({
      type: 'organic',
      position: typeof r.position === 'number' ? r.position : i + 1,
      title: r.title,
      url: r.link,
      description: r.snippet,
    }));
    return { keyword, ok: true, items };
  }

  async findCompetitors(q: { niche: string; category: string; ownDomain: string; limit: number; keywords?: string[] }): Promise<Candidate[]> {
    const keywords = (q.keywords ?? []).map((k) => k.trim()).filter(Boolean).slice(0, 30);
    if (keywords.length === 0) return [];

    const results: { keyword: string; ok: boolean; items: unknown[] }[] = [];
    const queue = [...keywords];
    const workers = Array.from({ length: Math.min(this.opts.concurrency ?? 3, keywords.length) }, async () => {
      for (let k = queue.shift(); k !== undefined; k = queue.shift()) results.push(await this.search(k));
    });
    await Promise.all(workers);

    // Every search failing is an outage, not "no competitors": surface it so the analysis does not cache an empty list.
    if (results.every((r) => !r.ok)) throw new SerpApiError('SerpApi returned no usable results.', 502);

    const parsed = parseSerpResults(results, { excludeTraining: q.category !== 'education' });
    const rows: RankedSite[] = parsed.sites.filter((r) => q.category === 'education' || !isTrainingInstitute(normalizeDomain(r.domain)));
    return rankCandidates(rows, { ownDomain: q.ownDomain, limit: q.limit }).map((r) => ({
      domain: r.domain,
      title: parsed.titles.get(r.domain) || r.domain,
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

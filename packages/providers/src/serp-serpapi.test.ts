import { describe, expect, it } from 'vitest';
import { fetchSerpApiAccount, SerpApiError, SerpApiSerpProvider, type SerpApiFetch } from './serp-serpapi';

const page = (rows: [string, string][]) => JSON.stringify({ organic_results: rows.map(([link, title], i) => ({ position: i + 1, link, title, snippet: title })) });
const reply = (status: number, body: string) => ({ ok: status < 400, status, text: async () => body });

describe('SerpApiSerpProvider', () => {
  it('turns organic results into ranked competitors with the own site position', async () => {
    const seen: string[] = [];
    const fetch: SerpApiFetch = async (url) => {
      seen.push(url);
      const q = new URL(url).searchParams.get('q');
      return reply(200, q === 'app development'
        ? page([['https://rival.example/a', 'Rival'], ['https://mysite.example/', 'Mine']])
        : page([['https://other.example/x', 'Other'], ['https://rival.example/b', 'Rival 2']]));
    };
    const p = new SerpApiSerpProvider({ apiKey: 'k', fetch });
    const out = await p.findCompetitors({ niche: 'apps', category: 'technology', ownDomain: 'mysite.example', limit: 10, keywords: ['app development', 'mobile apps'] });
    expect(seen).toHaveLength(2);
    expect(new URL(seen[0]!).searchParams.get('engine')).toBe('google');
    const rival = out.find((c) => c.domain === 'rival.example')!;
    expect(rival.details?.rankingKeywords?.find((k) => k.keyword === 'app development')).toMatchObject({ position: 1, yourPosition: 2 });
    expect(out.some((c) => c.domain === 'mysite.example')).toBe(false);
  });

  it('fails loudly on a bad key, an exhausted plan, or when every search failed', async () => {
    const p = (status: number, body = '{}') => new SerpApiSerpProvider({ apiKey: 'k', fetch: async () => reply(status, body) });
    const q = { niche: 'n', category: 'technology', ownDomain: 'a.example', limit: 5, keywords: ['x y'] };
    await expect(p(401).findCompetitors(q)).rejects.toBeInstanceOf(SerpApiError);
    await expect(p(429).findCompetitors(q)).rejects.toBeInstanceOf(SerpApiError);
    await expect(p(200, JSON.stringify({ error: 'Your account has run out of searches.' })).findCompetitors(q)).rejects.toBeInstanceOf(SerpApiError);
    await expect(p(500).findCompetitors(q)).rejects.toBeInstanceOf(SerpApiError);
  });

  it('fetches live SerpApi monthly usage cleanly without counting against quota', async () => {
    const out = await fetchSerpApiAccount('k', async () =>
      reply(200, JSON.stringify({ plan_name: 'Free Plan', searches_per_month: 250, this_month_usage: 16, plan_searches_left: 234 })),
    );
    expect(out).toEqual({ used: 16, limit: 250, remaining: 234, planName: 'Free Plan' });
    expect(await fetchSerpApiAccount('k', async () => reply(401, '{}'))).toBeNull();
  });
});

import { describe, expect, it } from 'vitest';
import { isPlatform, rankCandidates, type RankedSite } from './discovery';
import { OpenSeoClient, OpenSeoError, type FetchLike } from './openseo';
import { OpenSeoSerpProvider, parseCompetitor } from './serp-openseo';

const rows = [
  { domain: 'www.mine.com', avg_position: 8, keywords_count: 2, visibility: 0.5, keywords_positions: { a: [8], b: [9] } },
  { domain: 'www.better.com', avg_position: 2, keywords_count: 3, visibility: 2, keywords_positions: { a: [1], b: [3], c: [2] } },
  { domain: 'worse.com', avg_position: 12, keywords_count: 1, visibility: 0.1, keywords_positions: { a: [12] } },
  { domain: 'en.wikipedia.org', avg_position: 1, keywords_count: 3, visibility: 9, keywords_positions: { a: [1], b: [1], c: [1] } },
  { domain: 'blog.mine.com', avg_position: 1, keywords_count: 1, visibility: 1, keywords_positions: { a: [1] } },
  { domain: 'bad', avg_position: 'x' },
  { nope: true },
];

function fakeFetch(body: unknown, opts: { status?: number; sse?: boolean } = {}): { f: FetchLike; calls: { url: string; headers: Record<string, string>; body: string }[] } {
  const calls: { url: string; headers: Record<string, string>; body: string }[] = [];
  const f: FetchLike = async (url, init) => {
    calls.push({ url, headers: init.headers, body: init.body });
    const text = opts.sse ? `event: message\ndata: ${JSON.stringify(body)}\n\n` : JSON.stringify(body);
    return { ok: (opts.status ?? 200) < 400, status: opts.status ?? 200, text: async () => text };
  };
  return { f, calls };
}
const ok = (structuredContent: unknown) => ({ jsonrpc: '2.0', id: 1, result: { content: [{ type: 'text', text: 'x' }], structuredContent } });

describe('discovery', () => {
  it('keeps only sites above the user, drops own site, subdomains and platforms', () => {
    const flat = rows.map(parseCompetitor).filter((r): r is RankedSite => r !== null);
    const out = rankCandidates(flat, { ownDomain: 'mine.com', limit: 10 });
    expect(out.map((o) => o.domain)).toEqual(['better.com']);
    expect(out[0]?.keywordsAbove).toBe(3);
  });
  it('knows big platforms', () => {
    expect(isPlatform('en.wikipedia.org')).toBe(true);
    expect(isPlatform('www.youtube.com')).toBe(true);
    expect(isPlatform('smallblog.com')).toBe(false);
  });
});

describe('OpenSeoSerpProvider', () => {
  it('turns find_serp_competitors rows into ranked candidates', async () => {
    const { f, calls } = fakeFetch(ok({ competitors: rows }));
    const p = new OpenSeoSerpProvider(new OpenSeoClient({ apiKey: 'oseo_secret', projectId: 'proj', fetch: f }));
    const out = await p.findCompetitors({ niche: 'seo', category: 'marketing', ownDomain: 'mine.com', limit: 5, keywords: ['a', 'b', 'c'] });
    expect(out.map((c) => c.domain)).toEqual(['better.com']);
    expect(out[0]?.metrics).toMatchObject({ keywordsAbove: 3, keywordsChecked: 3 });
    const sent = JSON.parse(calls[0]!.body);
    expect(sent.params.name).toBe('find_serp_competitors');
    expect(sent.params.arguments).toMatchObject({ projectId: 'proj', keywords: ['a', 'b', 'c'], locationCode: 2356 });
  });
  it('sends the key only in the Authorization header', async () => {
    const { f, calls } = fakeFetch(ok({ competitors: [] }));
    await new OpenSeoSerpProvider(new OpenSeoClient({ apiKey: 'oseo_secret', projectId: 'p', fetch: f })).findCompetitors({ niche: 'n', category: 'c', ownDomain: 'x.com', limit: 3, keywords: ['k'] });
    expect(calls[0]!.headers.Authorization).toBe('Bearer oseo_secret');
    expect(calls[0]!.body).not.toContain('oseo_secret');
    expect(calls[0]!.url).not.toContain('oseo_secret');
  });
  it('makes no vendor call without keywords', async () => {
    const { f, calls } = fakeFetch(ok({ competitors: rows }));
    const out = await new OpenSeoSerpProvider(new OpenSeoClient({ apiKey: 'k', projectId: 'p', fetch: f })).findCompetitors({ niche: 'n', category: 'c', ownDomain: 'x.com', limit: 3 });
    expect(out).toEqual([]);
    expect(calls).toHaveLength(0);
  });
  it('reads SSE framed replies', async () => {
    const { f } = fakeFetch(ok({ competitors: rows }), { sse: true });
    const out = await new OpenSeoSerpProvider(new OpenSeoClient({ apiKey: 'k', projectId: 'p', fetch: f })).findCompetitors({ niche: 'n', category: 'c', ownDomain: 'mine.com', limit: 3, keywords: ['a'] });
    expect(out).toHaveLength(1);
  });
  it('surfaces HTTP failures and tool errors without leaking the key', async () => {
    const http = fakeFetch({}, { status: 401 });
    await expect(new OpenSeoClient({ apiKey: 'oseo_secret', projectId: 'p', fetch: http.f }).callTool('x', {})).rejects.toMatchObject({ code: 'REQUEST_FAILED' });
    const tool = fakeFetch({ jsonrpc: '2.0', id: 1, result: { isError: true, content: [{ type: 'text', text: 'Input validation error' }] } });
    const err = await new OpenSeoClient({ apiKey: 'oseo_secret', projectId: 'p', fetch: tool.f }).callTool('x', {}).catch((e) => e as OpenSeoError);
    expect(err).toBeInstanceOf(OpenSeoError);
    expect((err as OpenSeoError).message).not.toContain('oseo_secret');
  });
});

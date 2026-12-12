import { describe, expect, it } from 'vitest';
import { detectSiteType, isPlatform, isTrainingInstitute, rankCandidates, type RankedSite } from './discovery';
import { heuristicKeywords } from './keywords';
import { OpenSeoClient, OpenSeoError, type FetchLike } from './openseo';
import { OpenSeoSerpProvider, parseCompetitor, parseSerpResults } from './serp-openseo';

const rows = [
  { domain: 'www.mine.com', avg_position: 8, keywords_count: 2, visibility: 0.5, keywords_positions: { a: [8], b: [9] } },
  { domain: 'www.better.com', avg_position: 2, keywords_count: 3, visibility: 2, keywords_positions: { a: [1], b: [3], c: [2] } },
  { domain: 'worse.com', avg_position: 12, keywords_count: 1, visibility: 0.1, keywords_positions: { a: [12] } },
  { domain: 'en.wikipedia.org', avg_position: 1, keywords_count: 3, visibility: 9, keywords_positions: { a: [1], b: [1], c: [1] } },
  { domain: 'blog.mine.com', avg_position: 1, keywords_count: 1, visibility: 1, keywords_positions: { a: [1] } },
  { domain: 'bad', avg_position: 'x' },
  { nope: true },
];

const liveSerpResults = [
  {
    keyword: 'ai app development',
    ok: true,
    items: [
      // Paid ad and local pack items MUST be ignored even if position is 1
      { type: 'paid', position: 1, title: 'Sponsored AI Builder', url: 'https://ad-only.com', domain: 'ad-only.com', description: 'Ad' },
      { type: 'local_pack', position: 1, title: 'Local Shop', url: 'https://local-pack-fluke.in', domain: 'local-pack-fluke.in', description: 'Map' },
      { type: 'people_also_ask', position: 2, title: 'How to build an AI app?', url: 'https://paa-only.com', domain: 'paa-only.com', description: 'PAA' },
      // Real organic rankings
      { type: 'organic', position: 1, title: 'Top 10 AI App Development Guides & Blog', url: 'https://www.better.com/ai-guide', domain: 'www.better.com', description: 'Guide' },
      { type: null, position: 8, title: 'Mine AI Services', url: 'https://www.mine.com', domain: 'www.mine.com', description: 'Mine' },
      { type: 'organic', position: 12, title: 'Worse Blog', url: 'https://worse.com/post', domain: 'worse.com', description: 'Worse' },
      { type: 'organic', position: 2, title: 'Wikipedia AI', url: 'https://en.wikipedia.org/wiki/AI', domain: 'en.wikipedia.org', description: 'Wiki' },
    ],
  },
  {
    keyword: 'saas software guide',
    ok: true,
    items: [
      { type: 'organic', position: 3, title: 'SaaS Architecture Insights', url: 'https://www.better.com/saas', domain: 'better.com', description: 'SaaS' },
      { type: 'organic', position: 9, title: 'Mine SaaS', url: 'https://mine.com/saas', domain: 'mine.com', description: 'Mine' },
    ],
  },
];

function fakeFetch(body: unknown, opts: { status?: number; sse?: boolean } = {}): { f: FetchLike; calls: { url: string; headers: Record<string, string>; body: string }[] } {
  const calls: { url: string; headers: Record<string, string>; body: string }[] = [];
  const f: FetchLike = async (url, init) => {
    calls.push({ url, headers: init.headers, body: init.body });
    const payload = typeof body === 'function' ? (body as (reqBody: string, idx: number) => unknown)(init.body, calls.length - 1) : body;
    const text = opts.sse ? `event: message\ndata: ${JSON.stringify(payload)}\n\n` : JSON.stringify(payload);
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
  it('knows big platforms, course portals, and coaching/training institutes', () => {
    expect(isPlatform('en.wikipedia.org')).toBe(true);
    expect(isPlatform('www.youtube.com')).toBe(true);
    expect(isPlatform('clutch.co')).toBe(true);
    expect(isPlatform('simplilearn.com')).toBe(true);
    expect(isPlatform('tutorialspoint.com')).toBe(true);
    expect(isPlatform('wgu.edu')).toBe(true);
    expect(isPlatform('iitb.ac.in')).toBe(true);
    expect(isPlatform('india.gov.in')).toBe(true);
    expect(isPlatform('scribd.com')).toBe(true);
    expect(isPlatform('dev.to')).toBe(true);
    expect(isPlatform('developer.android.com')).toBe(true);
    expect(isPlatform('docs.python.org')).toBe(true);
    expect(isPlatform('smallblog.com')).toBe(false);

    expect(isTrainingInstitute('jaipurcoachingclasses.in', 'Java & AI Courses')).toBe(true);
    expect(isTrainingInstitute('ducatindia.com', 'Best IT Training Institute in Noida', '100% placement assistance & certification courses')).toBe(true);
    expect(isTrainingInstitute('better.com', 'Top 10 AI App Development Guides & Blog')).toBe(false);
  });
  it('classifies listicles, blogs, competitors, and unknown bare domains accurately', () => {
    expect(detectSiteType('base44.com', 'Turn an Idea Into a Working App or Website with AI | Base44')).toBe('competitor');
    expect(detectSiteType('techroundup.com', '12 Best Mobile App Tools Compared')).toBe('listicle');
    expect(detectSiteType('devnotes.io', 'Engineering Insights & Tutorials')).toBe('blog');
    expect(detectSiteType('wahdrobe.com', 'wahdrobe.com')).toBe('other');
  });
  it('filters brand names and vague 2-word corporate slogans from heuristic keywords', () => {
    const kws = heuristicKeywords(
      {
        title: 'Appic Softwares | Engineering Innovation | AI App Development Company',
        description: 'Custom Software and Mobile App Development Services for Fintech Startups.',
        headings: [
          'Engineering Innovation',
          'We engineer custom software',
          '200+ Projects',
          'Production-ready AI, not just demos',
          'A New Standard of Excellence',
          'Custom Software',
          'SaaS Product Development',
        ],
        text: '',
      },
      10,
      'appicsoftwares.com',
    );
    expect(kws).not.toContain('engineering innovation');
    expect(kws).not.toContain('engineer custom software');
    expect(kws).not.toContain('custom software');
    expect(kws).not.toContain('200 projects');
    expect(kws).not.toContain('not just demos');
    expect(kws).not.toContain('standard of excellence');
    expect(kws).toContain('ai app development company');
    expect(kws).toContain('mobile app development services');
    expect(kws).toContain('saas product development');
  });
});

describe('OpenSeoSerpProvider', () => {
  it('queries live Google organic SERPs via get_serp_results and excludes ads, local_pack, and PAA', async () => {
    const { f, calls } = fakeFetch(ok({ results: liveSerpResults }));
    const p = new OpenSeoSerpProvider(new OpenSeoClient({ apiKey: 'oseo_secret', projectId: 'proj', fetch: f }));
    const out = await p.findCompetitors({
      niche: 'software',
      category: 'technology',
      ownDomain: 'mine.com',
      limit: 5,
      keywords: ['ai app development', 'saas software guide'],
    });
    expect(out.map((c) => c.domain)).toEqual(['better.com']);
    expect(out[0]?.title).toBe('Top 10 AI App Development Guides & Blog');
    expect(out[0]?.metrics).toMatchObject({ keywordsAbove: 2, keywordsChecked: 2 });
    expect(out[0]?.details?.rankingKeywords).toEqual([
      { keyword: 'ai app development', position: 1, yourPosition: 8 },
      { keyword: 'saas software guide', position: 3, yourPosition: 9 },
    ]);
    const sent = JSON.parse(calls[0]!.body);
    expect(sent.params.name).toBe('get_serp_results');
    expect(sent.params.arguments).toMatchObject({
      projectId: 'proj',
      depth: 20,
      queries: [
        { keyword: 'ai app development', locationCode: 2356, languageCode: 'en', device: 'desktop' },
        { keyword: 'saas software guide', locationCode: 2356, languageCode: 'en', device: 'desktop' },
      ],
    });
  });

  it('batches >10 keywords into 10-query get_serp_results calls', async () => {
    const { f, calls } = fakeFetch(ok({ results: liveSerpResults }));
    const p = new OpenSeoSerpProvider(new OpenSeoClient({ apiKey: 'oseo_secret', projectId: 'proj', fetch: f }));
    const kws = Array.from({ length: 15 }, (_, i) => `keyword phrase ${i + 1}`);
    await p.findCompetitors({ niche: 'seo', category: 'marketing', ownDomain: 'mine.com', limit: 5, keywords: kws });
    expect(calls).toHaveLength(2);
    expect(JSON.parse(calls[0]!.body).params.arguments.queries).toHaveLength(10);
    expect(JSON.parse(calls[1]!.body).params.arguments.queries).toHaveLength(5);
  });

  it('falls back to organic-only find_serp_competitors when live SERP returns no organic items', async () => {
    const { f, calls } = fakeFetch((reqBody: string) => {
      const parsed = JSON.parse(reqBody);
      if (parsed.params.name === 'get_serp_results') return ok({ results: [] });
      return ok({ competitors: rows });
    });
    const p = new OpenSeoSerpProvider(new OpenSeoClient({ apiKey: 'oseo_secret', projectId: 'proj', fetch: f }));
    const out = await p.findCompetitors({ niche: 'seo', category: 'marketing', ownDomain: 'mine.com', limit: 5, keywords: ['a', 'b', 'c'] });
    expect(out.map((c) => c.domain)).toEqual(['better.com']);
    expect(calls).toHaveLength(2);
    const fallbackSent = JSON.parse(calls[1]!.body);
    expect(fallbackSent.params.name).toBe('find_serp_competitors');
    expect(fallbackSent.params.arguments).toMatchObject({
      projectId: 'proj',
      keywords: ['a', 'b', 'c'],
      locationCode: 2356,
      resultTypes: ['organic'],
      sortBy: 'keyword_count',
    });
  });

  it('parseSerpResults ignores non-organic types, google redirect hosts, and training institutes for non-education sites', () => {
    const { sites } = parseSerpResults(
      [
        {
          keyword: 'test query',
          ok: true,
          items: [
            { type: 'paid', position: 1, title: 'Ad', url: 'https://ad.com', domain: 'ad.com', description: '' },
            { type: 'organic', position: 1, title: 'Best AI Training Institute & Certification Course', url: 'https://ducatindia.com/ai', domain: 'ducatindia.com', description: 'Enroll now with placement assistance' },
            { type: 'organic', position: 2, title: 'Redirected', url: 'https://www.google.com/goto?x=1', domain: null, description: '' },
            { type: 'organic', position: 3, title: 'Real Organic', url: 'https://real-site.org/blog', domain: 'www.real-site.org', description: '' },
          ],
        },
      ],
      { excludeTraining: true },
    );
    expect(sites.map((s) => s.domain)).toEqual(['real-site.org']);
    expect(sites[0]?.positions).toEqual({ 'test query': 3 });
  });

  it('sends the key only in the Authorization header', async () => {
    const { f, calls } = fakeFetch(ok({ results: liveSerpResults }));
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
    const { f } = fakeFetch(ok({ results: liveSerpResults }), { sse: true });
    const out = await new OpenSeoSerpProvider(new OpenSeoClient({ apiKey: 'k', projectId: 'p', fetch: f })).findCompetitors({ niche: 'n', category: 'c', ownDomain: 'mine.com', limit: 3, keywords: ['ai app development'] });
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

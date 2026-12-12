import type { SafeFetcher } from '@linktuno/net';
import { describe, expect, it } from 'vitest';
import { rankCandidates, type RankedSite } from './discovery';
import { SiteProfiler } from './site-profile';

const fetcherFor = (pages: Record<string, { status?: number; body: string }>): SafeFetcher => async (url) => {
  const u = new URL(url);
  const p = pages[u.pathname];
  if (!p) throw new Error('unreachable');
  return { status: p.status ?? 200, headers: {}, body: Buffer.from(p.body), text: () => p.body, finalUrl: url, redirects: 0 };
};

const HOME = `<html><head><title>Appic Softwares | App Development</title></head><body>
<nav><a>Travel</a><a>Fintech</a><a>Astrology</a></nav>
<h2>Industries we serve</h2><p>Travel app development, hotel booking. Fintech wallets and payment gateway. Astrology apps: kundli, horoscope.</p></body></html>`;

describe('SiteProfiler', () => {
  it('reads the industries a company says it serves, plus its real title', async () => {
    const p = await new SiteProfiler({ fetcher: fetcherFor({ '/': { body: HOME }, '/robots.txt': { status: 404, body: '' } }) }).profile('appic.example');
    expect(p?.title).toContain('Appic');
    expect(p?.industries).toEqual(expect.arrayContaining(['travel', 'fintech', 'astrology']));
  });
  it('does nothing when robots.txt disallows us or the page is unreachable', async () => {
    const blocked = fetcherFor({ '/': { body: HOME }, '/robots.txt': { body: 'User-agent: *\nDisallow: /' } });
    expect(await new SiteProfiler({ fetcher: blocked }).profile('x.example')).toBeNull();
    expect(await new SiteProfiler({ fetcher: fetcherFor({}) }).profile('y.example')).toBeNull();
  });

  it('classifies software/AI blogs by core title & H1 without picking up false body tags like delivery/compliance/healthcare', async () => {
    const saasPage = `<html><head>
      <title>Acme AI | AI App Development & Custom Software Blog</title>
      <meta name="description" content="Practical guides on AI app development, LLM agents, and mobile app architecture." />
    </head><body>
      <h1>AI App Development Insights</h1>
      <p>We ensure on-time delivery, SOC2 legal compliance, top engineering talent, and social media sharing.
         Trusted by 50 healthcare clinics, banking teams, and hotel booking startups.</p>
      <footer><a>Legal</a><a>Compliance</a><a>Media Kit</a></footer>
    </body></html>`;
    const p = await new SiteProfiler({
      fetcher: fetcherFor({ '/': { body: saasPage }, '/robots.txt': { status: 404, body: '' } }),
    }).profile('acme-ai.example');
    expect(p?.industries).toEqual(expect.arrayContaining(['software', 'ai']));
    expect(p?.industries).not.toContain('logistics');
    expect(p?.industries).not.toContain('legal');
    expect(p?.industries).not.toContain('healthcare');
    expect(p?.industries).not.toContain('banking');
    expect(p?.industries).not.toContain('travel');
  });
});

describe('rankingKeywords', () => {
  it('lists the phrases a site ranks for, those where it beats you first, with both positions', () => {
    const rows: RankedSite[] = [
      { domain: 'mine.com', avgPosition: 9, keywordsCount: 2, visibility: 1, positions: { a: 9, b: 4 } },
      { domain: 'rival.com', avgPosition: 3, keywordsCount: 3, visibility: 2, positions: { a: 2, b: 7, c: 5 } },
    ];
    const [r] = rankCandidates(rows, { ownDomain: 'mine.com', limit: 5 });
    expect(r?.rankingKeywords).toEqual([
      { keyword: 'a', position: 2, yourPosition: 9 },
      { keyword: 'c', position: 5, yourPosition: null },
      { keyword: 'b', position: 7, yourPosition: 4 },
    ]);
  });
});

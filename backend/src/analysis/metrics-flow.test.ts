import { createProviders, type MetricsProvider, type Providers, type SerpProvider } from '@linktuno/providers';
import { describe, expect, it } from 'vitest';
import { InMemoryAnalysisStore } from '../store';
import { fakeFetcher, TECH_PAGE } from '../testing/harness';
import { AnalysisPipeline } from './runner';

const names = ['good.com', 'spammy.com', 'weak.com', 'broken.com', 'beyond.com'];
const table: Record<string, { rank: number; spam: number }> = { 'good.com': { rank: 40, spam: 1 }, 'spammy.com': { rank: 50, spam: 30 }, 'weak.com': { rank: 5, spam: 0 } };

async function run(lookups: number) {
  const serp: SerpProvider = {
    async findCompetitors(q) {
      return names.map((domain) => ({ domain, title: domain, nicheLabel: q.niche, category: q.category, metrics: {}, acceptsGuestPosts: null }));
    },
  };
  const looked: string[] = [];
  const metrics: MetricsProvider = {
    async getMetrics(d) {
      looked.push(d);
      if (d === 'broken.com') throw new Error('vendor down');
      const t = table[d];
      return { metrics: t ? { rank: t.rank, spamScore: t.spam, backlinks: 10, referringDomains: 5, fetchedAt: '2026-12-11T00:00:00Z' } : null, fromCache: false };
    },
  };
  const providers: Providers = { ...createProviders({ PROVIDER_MODE: 'mock' }), serp, metrics };
  const store = new InMemoryAnalysisStore();
  let spent = 0;
  const pipeline = new AnalysisPipeline({
    store, providers, fetcher: fakeFetcher({ body: TECH_PAGE }), stepDelayMs: 0, log: { error: () => undefined },
    quality: { minRank: 20, maxSpam: 5, lookups }, spend: { add: async (n) => { spent += n; }, today: async () => spent },
  });
  const { analysis } = await store.create({ inputUrl: 'https://mine.example/', analysedDomain: 'mine.example', ipHash: 'h' });
  await pipeline.run(analysis.id);
  return { done: await store.get(analysis.id), looked, spent };
}

describe('authority filter', () => {
  it('keeps only strong, clean sites and attaches their numbers', async () => {
    const { done, looked, spent } = await run(10);
    expect(done?.status).toBe('done');
    expect(done?.targets.map((t) => t.domain)).toEqual(['good.com']);
    expect(done?.targets[0]?.metrics).toMatchObject({ rank: 40, spamScore: 1, metricsDate: '2026-12-11' });
    expect(looked).toHaveLength(5);
    expect(spent).toBeGreaterThan(0);
  });
  it('only looks up as many sites as allowed (cost control)', async () => {
    const { looked } = await run(2);
    expect(looked.sort()).toEqual(['good.com', 'spammy.com']);
  });
});

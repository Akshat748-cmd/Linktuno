import { createProviders, type LlmProvider, type Providers, type SerpProvider } from '@linktuno/providers';
import { describe, expect, it } from 'vitest';
import { InMemoryAnalysisStore } from '../store';
import { fakeFetcher, TECH_PAGE } from '../testing/harness';
import { AnalysisPipeline } from './runner';

const silent = { error: () => undefined };

function build(opts: { llm?: LlmProvider | null; seen: { keywords?: string[] } }) {
  const serp: SerpProvider = {
    needsKeywords: true,
    async findCompetitors(q) {
      opts.seen.keywords = q.keywords;
      return [{ domain: 'betterblog.com', title: 'Better Blog', nicheLabel: q.niche, category: q.category, metrics: { keywordsAbove: 2 }, acceptsGuestPosts: null }];
    },
  };
  const providers: Providers = { ...createProviders({ PROVIDER_MODE: 'mock' }), serp, llm: opts.llm ?? null };
  const store = new InMemoryAnalysisStore();
  const pipeline = new AnalysisPipeline({ store, providers, fetcher: fakeFetcher({ body: TECH_PAGE }), stepDelayMs: 0, keywordCount: 5, log: silent });
  return { store, pipeline };
}

async function analyse(store: InMemoryAnalysisStore, pipeline: AnalysisPipeline) {
  const { analysis } = await store.create({ inputUrl: 'https://mysite.example/', analysedDomain: 'mysite.example', ipHash: 'h' });
  await pipeline.run(analysis.id);
  return store.get(analysis.id);
}

describe('analysis keywords', () => {
  it('passes model keywords to the SERP provider', async () => {
    const seen: { keywords?: string[] } = {};
    const llm: LlmProvider = { name: 'fake', generateJson: async () => ({ niche: 'cloud software', keywords: ['cloud hosting', 'developer tools'] }) };
    const { store, pipeline } = build({ llm, seen });
    const done = await analyse(store, pipeline);
    expect(done?.status).toBe('done');
    expect(seen.keywords).toEqual(['cloud hosting', 'developer tools']);
    expect(done?.targets[0]?.metrics).toMatchObject({ keywordsAbove: 2 });
  });

  it('falls back to heuristics when the model fails, and the analysis still completes', async () => {
    const seen: { keywords?: string[] } = {};
    const llm: LlmProvider = { name: 'broken', generateJson: async () => { throw new Error('boom'); } };
    const { store, pipeline } = build({ llm, seen });
    expect((await analyse(store, pipeline))?.status).toBe('done');
    expect(seen.keywords?.length).toBeGreaterThan(0);
  });

  it('works with no model at all', async () => {
    const seen: { keywords?: string[] } = {};
    const { store, pipeline } = build({ seen });
    expect((await analyse(store, pipeline))?.status).toBe('done');
    expect(seen.keywords?.length).toBeGreaterThan(0);
  });
});

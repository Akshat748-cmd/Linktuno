import { describe, expect, it } from 'vitest';
import type { StoredAnalysis, StoredTarget } from './store';
import { toAnalysisView } from './views';

function target(rk: { keyword: string; position: number; yourPosition: number | null }[]): StoredTarget {
  return {
    id: 't1',
    analysisId: 'a1',
    domain: 'rival.com',
    title: 'Rival',
    nicheLabel: 'x',
    category: 'saas',
    metrics: {},
    details: { rankingKeywords: rk },
    acceptsGuestPosts: null,
    contactEmail: null,
    contactSource: null,
    contactStatus: 'none',
  } as unknown as StoredTarget;
}

function analysis(keywords: string[] | undefined, targets: StoredTarget[]): StoredAnalysis {
  return { id: 'a1', status: 'done', step: null, inputUrl: 'https://me.com', analysedDomain: 'me.com', redirectedFrom: null, niche: 'n', category: 'saas', error: null, keywords, targets } as unknown as StoredAnalysis;
}

describe('ownKeywordsRanked', () => {
  it('is 0 when the user appears on none of the checked keywords', () => {
    const v = toAnalysisView(analysis(['a', 'b'], [target([{ keyword: 'a', position: 3, yourPosition: null }, { keyword: 'b', position: 4, yourPosition: null }])]), false);
    expect(v.ownKeywordsRanked).toBe(0);
  });
  it('counts distinct keywords where the user ranks', () => {
    const v = toAnalysisView(analysis(['a', 'b'], [target([{ keyword: 'a', position: 3, yourPosition: 9 }, { keyword: 'b', position: 4, yourPosition: null }])]), false);
    expect(v.ownKeywordsRanked).toBe(1);
  });
  it('is null without keyword data', () => {
    expect(toAnalysisView(analysis(undefined, []), false).ownKeywordsRanked).toBeNull();
  });
});

import { describe, expect, it } from 'vitest';
import { CachedMetricsProvider, InMemoryMetricsCache, OpenSeoMetricsProvider, parseBacklinksOverview, passesQuality, type MetricsProvider } from './metrics';

const sc = { overview: { overview: { summary: { rank: 48, targetSpamScore: 0, backlinks: 14020, referringDomains: 2209 } } } };

describe('metrics', () => {
  it('parses the vendor overview and refuses anything incomplete', () => {
    expect(parseBacklinksOverview(sc, new Date('2026-12-11T00:00:00Z'))).toEqual({ rank: 48, spamScore: 0, backlinks: 14020, referringDomains: 2209, fetchedAt: '2026-12-11T00:00:00.000Z' });
    expect(parseBacklinksOverview({ overview: { overview: { summary: { rank: 3 } } } })).toBeNull();
    expect(parseBacklinksOverview(null)).toBeNull();
    expect(parseBacklinksOverview({ overview: { overview: { summary: { rank: '48', targetSpamScore: 0 } } } })).toBeNull();
  });
  it('applies thresholds inclusively', () => {
    const m = { rank: 20, spamScore: 5, backlinks: 0, referringDomains: 0, fetchedAt: '' };
    expect(passesQuality(m, { minRank: 20, maxSpam: 5 })).toBe(true);
    expect(passesQuality({ ...m, rank: 19 }, { minRank: 20, maxSpam: 5 })).toBe(false);
    expect(passesQuality({ ...m, spamScore: 6 }, { minRank: 20, maxSpam: 5 })).toBe(false);
  });
  it('pays once per site: the second lookup is a cache hit', async () => {
    let calls = 0;
    const inner = new OpenSeoMetricsProvider({ callTool: async <T,>() => { calls++; return sc as T; } });
    const p = new CachedMetricsProvider(inner, new InMemoryMetricsCache());
    expect((await p.getMetrics('a.com')).fromCache).toBe(false);
    expect((await p.getMetrics('a.com')).fromCache).toBe(true);
    expect(calls).toBe(1);
  });
  it('does not cache failures to find metrics', async () => {
    let calls = 0;
    const inner: MetricsProvider = { getMetrics: async () => { calls++; return { metrics: null, fromCache: false }; } };
    const p = new CachedMetricsProvider(inner, new InMemoryMetricsCache());
    await p.getMetrics('x.com');
    await p.getMetrics('x.com');
    expect(calls).toBe(2);
  });
});

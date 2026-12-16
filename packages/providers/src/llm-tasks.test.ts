import { describe, expect, it } from 'vitest';
import { looksLikeSearchQuery } from './llm-tasks';

describe('looksLikeSearchQuery', () => {
  it('rejects slogan fragments and keeps real queries', () => {
    expect(looksLikeSearchQuery('ai systems that run')).toBe(false);
    expect(looksLikeSearchQuery('our ai solutions')).toBe(false);
    expect(looksLikeSearchQuery('app development for')).toBe(false);
    expect(looksLikeSearchQuery('app development')).toBe(true);
    expect(looksLikeSearchQuery('mobile app development company')).toBe(true);
    expect(looksLikeSearchQuery('best crm software')).toBe(true);
  });
});

import { describe, expect, it } from 'vitest';
import { AnalysisPipeline } from './runner';

describe('withoutBrand', () => {
  it('drops phrases that are the own brand but keeps niche phrases', () => {
    const out = AnalysisPipeline.withoutBrand(['app development', 'appic softwares', 'appicsoftwares reviews', 'appic app development', 'ai systems that run'], 'appicsoftwares.com');
    expect(out).toEqual(['app development', 'ai systems that run']);
  });
  it('keeps everything when nothing else would remain', () => {
    expect(AnalysisPipeline.withoutBrand(['appic softwares'], 'appicsoftwares.com')).toEqual(['appic softwares']);
  });
  it('ignores very short domain labels', () => {
    expect(AnalysisPipeline.withoutBrand(['ai tools', 'ai news'], 'ai.com')).toEqual(['ai tools', 'ai news']);
  });
});

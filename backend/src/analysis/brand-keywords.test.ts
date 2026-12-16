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

describe('withoutBrand with the business name from the page title', () => {
  it('drops the written-out business name that the domain does not contain', () => {
    const out = AnalysisPipeline.withoutBrand(['ashish memorial public school', 'best school in hindaun city', 'ashish memorial school hindaun'], 'ampsschool.in', 'Ashish Memorial Public School (AMPS)');
    expect(out).toEqual(['best school in hindaun city', 'ashish memorial school hindaun']);
  });
});

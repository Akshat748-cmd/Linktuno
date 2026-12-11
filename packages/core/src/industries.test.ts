import { describe, expect, it } from 'vitest';
import { detectIndustries } from './industries';

describe('detectIndustries', () => {
  it('reads the industries an agency says it serves', () => {
    const text = 'Industries we serve: Travel app development, travel booking engines, hotel apps. Fintech and payment gateway solutions, UPI wallet. Astrology apps with kundli and horoscope. Astrology matching.';
    const ids = detectIndustries(text).map((h) => h.id);
    expect(ids).toEqual(expect.arrayContaining(['travel', 'fintech', 'astrology']));
  });
  it('needs at least two mentions, so one stray word does not label a site', () => {
    expect(detectIndustries('We once wrote about a hotel.')).toEqual([]);
  });
  it('matches whole words only and caps the list', () => {
    expect(detectIndustries('carpet carpets scarves')).toEqual([]);
    const many = 'travel travel fintech fintech astrology astrology gaming gaming ecommerce ecommerce saas saas blockchain blockchain';
    expect(detectIndustries(many, { max: 3 })).toHaveLength(3);
  });
});

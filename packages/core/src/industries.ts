/**
 * Fine-grained "which industries does this company work in" tags (separate from the 28 broad site categories).
 * Read from a site's own public text, e.g. an agency's "Industries we serve" section. Cheap keyword scoring;
 * a tag needs at least `minHits` mentions so one passing word does not label a site.
 */
export interface IndustryDef {
  id: string;
  label: string;
  keywords: readonly string[];
}

export const INDUSTRIES = [
  { id: 'travel', label: 'Travel & Tourism', keywords: ['travel', 'tourism', 'hotel', 'booking', 'flight', 'airline', 'holiday', 'vacation', 'tour operator', 'hospitality'] },
  { id: 'fintech', label: 'Fintech', keywords: ['fintech', 'payments', 'payment gateway', 'lending', 'neobank', 'wallet', 'upi', 'trading app', 'investment app', 'insurtech'] },
  { id: 'banking', label: 'Banking & Finance', keywords: ['banking', 'bank', 'finance', 'financial services', 'loan', 'mortgage', 'insurance', 'accounting'] },
  { id: 'astrology', label: 'Astrology & Spirituality', keywords: ['astrology', 'horoscope', 'kundli', 'vedic', 'tarot', 'numerology', 'spiritual', 'zodiac'] },
  { id: 'healthcare', label: 'Healthcare', keywords: ['healthcare', 'health care', 'telemedicine', 'hospital', 'clinic', 'patient', 'medical', 'pharma', 'wellness', 'healthtech'] },
  { id: 'ecommerce', label: 'E-commerce & Retail', keywords: ['ecommerce', 'e-commerce', 'online store', 'marketplace', 'retail', 'shopify', 'shopping app', 'd2c'] },
  { id: 'education', label: 'Education & EdTech', keywords: ['edtech', 'education', 'e-learning', 'elearning', 'lms', 'school', 'university', 'online course', 'tutoring'] },
  { id: 'real-estate', label: 'Real Estate & PropTech', keywords: ['real estate', 'proptech', 'property', 'realty', 'rental', 'housing'] },
  { id: 'food', label: 'Food & Restaurants', keywords: ['food delivery', 'restaurant', 'foodtech', 'cloud kitchen', 'grocery', 'catering'] },
  { id: 'logistics', label: 'Logistics & Transport', keywords: ['logistics', 'supply chain', 'fleet', 'delivery', 'transportation', 'warehouse', 'cab booking', 'ride sharing', 'ride-hailing'] },
  { id: 'automotive', label: 'Automotive & EV', keywords: ['automotive', 'car rental', 'vehicle', 'ev charging', 'electric vehicle', 'car dealer'] },
  { id: 'gaming', label: 'Gaming & Esports', keywords: ['gaming', 'game development', 'mobile games', 'esports', 'fantasy sports', 'betting'] },
  { id: 'social', label: 'Social & Dating', keywords: ['social media app', 'social network', 'dating app', 'community app', 'chat app', 'messaging app'] },
  { id: 'media', label: 'Media & Entertainment', keywords: ['media', 'entertainment', 'ott', 'streaming', 'video streaming', 'music app', 'podcast'] },
  { id: 'fitness', label: 'Fitness & Sports', keywords: ['fitness', 'gym', 'workout', 'yoga', 'sports app', 'sports'] },
  { id: 'hr', label: 'HR & Recruitment', keywords: ['recruitment', 'hr software', 'hrms', 'payroll', 'staffing', 'job portal', 'talent'] },
  { id: 'saas', label: 'SaaS & Enterprise', keywords: ['saas', 'enterprise software', 'crm', 'erp', 'b2b software', 'cloud software', 'dashboard'] },
  { id: 'ai', label: 'AI & Data', keywords: ['artificial intelligence', 'machine learning', 'generative ai', 'chatbot', 'data science', 'computer vision', 'llm'] },
  { id: 'blockchain', label: 'Blockchain & Web3', keywords: ['blockchain', 'web3', 'crypto', 'nft', 'defi', 'smart contract'] },
  { id: 'iot', label: 'IoT & Hardware', keywords: ['iot', 'internet of things', 'embedded', 'wearable', 'smart home'] },
  { id: 'marketing', label: 'Marketing & SEO', keywords: ['digital marketing', 'seo', 'content marketing', 'social media marketing', 'ppc', 'branding', 'advertising'] },
  { id: 'design', label: 'Design & UX', keywords: ['ui/ux', 'ux design', 'graphic design', 'web design', 'product design', 'logo design'] },
  { id: 'legal', label: 'Legal', keywords: ['legal', 'law firm', 'lawyer', 'compliance', 'legaltech'] },
  { id: 'agri', label: 'Agriculture', keywords: ['agriculture', 'agritech', 'farming', 'farm'] },
  { id: 'energy', label: 'Energy & Environment', keywords: ['solar', 'renewable', 'energy', 'sustainability', 'cleantech'] },
  { id: 'nonprofit', label: 'Non-profit', keywords: ['nonprofit', 'ngo', 'charity', 'donation', 'fundraising'] },
  { id: 'manufacturing', label: 'Manufacturing', keywords: ['manufacturing', 'industrial', 'factory', 'construction', 'engineering services'] },
  { id: 'telecom', label: 'Telecom', keywords: ['telecom', 'telecommunications', 'voip', 'isp'] },
] as const satisfies readonly IndustryDef[];

export interface IndustryHit {
  id: string;
  label: string;
  hits: number;
}

function count(text: string, keyword: string): number {
  const esc = keyword.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
  return text.match(new RegExp(`(?<![a-z0-9])${esc}(?![a-z0-9])`, 'g'))?.length ?? 0;
}

export function detectIndustries(text: string, opts: { max?: number; minHits?: number } = {}): IndustryHit[] {
  const hay = text.toLowerCase();
  const min = opts.minHits ?? 2;
  return INDUSTRIES.map((i) => ({ id: i.id as string, label: i.label as string, hits: i.keywords.reduce((s, k) => s + count(hay, k), 0) }))
    .filter((h) => h.hits >= min)
    .sort((a, b) => b.hits - a.hits || a.label.localeCompare(b.label))
    .slice(0, opts.max ?? 6);
}

export const industryLabel = (id: string): string => INDUSTRIES.find((i) => i.id === id)?.label ?? id;

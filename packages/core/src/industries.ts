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
  {
    id: 'software',
    label: 'Software & App Development',
    keywords: [
      'software development', 'app development', 'mobile app', 'mobile apps', 'web development',
      'custom software', 'ios app', 'android app', 'flutter', 'react native', 'full stack',
      'devops', 'cloud native', 'microservices', 'api development', 'developer tools', 'software engineering',
    ],
  },
  { id: 'saas', label: 'SaaS & Enterprise', keywords: ['saas', 'enterprise software', 'crm', 'erp', 'b2b software', 'cloud software', 'workflow automation'] },
  { id: 'ai', label: 'AI & Data', keywords: ['artificial intelligence', 'machine learning', 'generative ai', 'gen ai', 'ai agent', 'ai agents', 'ai app', 'chatbot', 'data science', 'computer vision', 'llm', 'deep learning'] },
  { id: 'travel', label: 'Travel & Tourism', keywords: ['travel', 'tourism', 'hotel', 'hotel booking', 'flight booking', 'airline', 'vacation rental', 'tour operator', 'hospitality'] },
  { id: 'fintech', label: 'Fintech', keywords: ['fintech', 'payment gateway', 'digital payments', 'lending platform', 'neobank', 'crypto wallet', 'digital wallet', 'upi', 'trading app', 'investment app', 'insurtech'] },
  { id: 'banking', label: 'Banking & Finance', keywords: ['banking', 'financial services', 'wealth management', 'commercial bank', 'retail banking', 'mortgage', 'loan', 'insurance', 'investment banking'] },
  { id: 'astrology', label: 'Astrology & Spirituality', keywords: ['astrology', 'horoscope', 'kundli', 'vedic', 'tarot', 'numerology', 'zodiac'] },
  { id: 'healthcare', label: 'Healthcare', keywords: ['healthcare', 'health care', 'telemedicine', 'hospital', 'clinic', 'medical device', 'pharma', 'healthtech', 'electronic health'] },
  { id: 'ecommerce', label: 'E-commerce & Retail', keywords: ['ecommerce', 'e-commerce', 'online store', 'retail tech', 'shopify', 'shopping app', 'd2c brand', 'woocommerce'] },
  { id: 'education', label: 'Education & EdTech', keywords: ['edtech', 'e-learning', 'elearning', 'lms', 'online course', 'tutoring', 'k-12', 'higher education'] },
  { id: 'real-estate', label: 'Real Estate & PropTech', keywords: ['real estate', 'proptech', 'property management', 'realty', 'home buying', 'commercial property'] },
  { id: 'food', label: 'Food & Restaurants', keywords: ['food delivery', 'restaurant', 'foodtech', 'cloud kitchen', 'grocery delivery', 'catering'] },
  { id: 'logistics', label: 'Logistics & Transport', keywords: ['logistics', 'supply chain', 'fleet management', 'freight', 'last-mile delivery', 'warehousing', 'cab booking', 'ride sharing', 'ride-hailing'] },
  { id: 'automotive', label: 'Automotive & EV', keywords: ['automotive', 'car rental', 'electric vehicle', 'ev charging', 'car dealer', 'connected car'] },
  { id: 'gaming', label: 'Gaming & Esports', keywords: ['gaming', 'game development', 'mobile games', 'esports', 'fantasy sports', 'game studio'] },
  { id: 'social', label: 'Social & Dating', keywords: ['social network', 'dating app', 'community platform', 'messaging app', 'creator economy'] },
  { id: 'media', label: 'Media & Entertainment', keywords: ['entertainment', 'ott', 'video streaming', 'music streaming', 'podcasting', 'broadcasting', 'film production'] },
  { id: 'fitness', label: 'Fitness & Sports', keywords: ['fitness', 'fitness app', 'gym', 'workout', 'yoga', 'sports tech'] },
  { id: 'hr', label: 'HR & Recruitment', keywords: ['hr software', 'hrms', 'recruitment', 'recruiting', 'payroll', 'staffing', 'applicant tracking', 'human resources'] },
  { id: 'blockchain', label: 'Blockchain & Web3', keywords: ['blockchain', 'web3', 'cryptocurrency', 'crypto', 'nft', 'defi', 'smart contract'] },
  { id: 'iot', label: 'IoT & Hardware', keywords: ['iot', 'internet of things', 'embedded systems', 'wearable tech', 'smart home'] },
  { id: 'marketing', label: 'Marketing & SEO', keywords: ['digital marketing', 'seo agency', 'search engine optimization', 'content marketing', 'social media marketing', 'ppc', 'lead generation', 'marketing automation'] },
  { id: 'design', label: 'Design & UX', keywords: ['ui/ux', 'ux design', 'graphic design', 'web design', 'product design', 'design agency'] },
  { id: 'legal', label: 'Legal', keywords: ['law firm', 'lawyer', 'attorney', 'litigation', 'legal services', 'legaltech'] },
  { id: 'agri', label: 'Agriculture', keywords: ['agriculture', 'agritech', 'farming', 'precision farming'] },
  { id: 'energy', label: 'Energy & Environment', keywords: ['renewable energy', 'clean energy', 'solar power', 'solar energy', 'wind energy', 'cleantech', 'sustainability'] },
  { id: 'nonprofit', label: 'Non-profit', keywords: ['nonprofit', 'ngo', 'charity', 'fundraising'] },
  { id: 'manufacturing', label: 'Manufacturing', keywords: ['manufacturing', 'industrial automation', 'factory', 'heavy machinery', 'cnc'] },
  { id: 'telecom', label: 'Telecom', keywords: ['telecom', 'telecommunications', 'voip', '5g network'] },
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

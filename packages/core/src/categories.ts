export interface CategoryDef {
  id: string;
  label: string;
  keywords: readonly string[];
}

/** Fixed list (~25) + Uncategorised. Each target gets exactly one. */
export const CATEGORIES = [
  { id: 'technology', label: 'Technology', keywords: ['software', 'saas', 'api', 'developer', 'cloud', 'startup', 'app', 'ai', 'cybersecurity', 'gadgets'] },
  { id: 'health', label: 'Health & Wellness', keywords: ['health', 'wellness', 'medical', 'doctor', 'nutrition', 'mental', 'therapy', 'clinic', 'symptoms'] },
  { id: 'finance', label: 'Finance', keywords: ['finance', 'investing', 'loan', 'mortgage', 'credit', 'banking', 'insurance', 'stocks', 'budget', 'tax'] },
  { id: 'travel', label: 'Travel', keywords: ['travel', 'hotel', 'flights', 'destination', 'itinerary', 'tourism', 'vacation', 'trip', 'resort'] },
  { id: 'education', label: 'Education', keywords: ['education', 'course', 'learning', 'school', 'university', 'tutor', 'student', 'exam', 'curriculum'] },
  { id: 'food', label: 'Food & Drink', keywords: ['recipe', 'food', 'restaurant', 'cooking', 'chef', 'cuisine', 'baking', 'coffee', 'wine'] },
  { id: 'fashion-beauty', label: 'Fashion & Beauty', keywords: ['fashion', 'beauty', 'skincare', 'makeup', 'style', 'clothing', 'jewelry', 'hair'] },
  { id: 'home-garden', label: 'Home & Garden', keywords: ['home', 'garden', 'furniture', 'interior', 'diy', 'renovation', 'decor', 'plants'] },
  { id: 'business-marketing', label: 'Business & Marketing', keywords: ['business', 'marketing', 'seo', 'sales', 'entrepreneur', 'branding', 'leads', 'b2b', 'agency'] },
  { id: 'entertainment', label: 'Entertainment', keywords: ['movies', 'music', 'tv', 'celebrity', 'streaming', 'film', 'series', 'concert'] },
  { id: 'sports-fitness', label: 'Sports & Fitness', keywords: ['sports', 'fitness', 'workout', 'gym', 'football', 'cricket', 'running', 'training', 'yoga'] },
  { id: 'automotive', label: 'Automotive', keywords: ['car', 'cars', 'automotive', 'vehicle', 'engine', 'motorcycle', 'ev', 'tyres'] },
  { id: 'real-estate', label: 'Real Estate', keywords: ['real estate', 'property', 'apartment', 'realtor', 'housing', 'rent', 'homes for sale'] },
  { id: 'parenting-family', label: 'Parenting & Family', keywords: ['parenting', 'baby', 'kids', 'toddler', 'family', 'pregnancy', 'mom', 'dad'] },
  { id: 'pets', label: 'Pets', keywords: ['pet', 'pets', 'dog', 'cat', 'puppy', 'veterinary', 'aquarium'] },
  { id: 'gaming', label: 'Gaming', keywords: ['gaming', 'game', 'games', 'esports', 'playstation', 'xbox', 'walkthrough', 'gamer'] },
  { id: 'science', label: 'Science', keywords: ['science', 'research', 'physics', 'biology', 'chemistry', 'space', 'astronomy', 'laboratory'] },
  { id: 'legal', label: 'Legal', keywords: ['legal', 'law', 'lawyer', 'attorney', 'court', 'contract', 'compliance', 'litigation'] },
  { id: 'lifestyle', label: 'Lifestyle', keywords: ['lifestyle', 'minimalism', 'habits', 'self improvement', 'productivity', 'relationships'] },
  { id: 'news-media', label: 'News & Media', keywords: ['news', 'headlines', 'journalism', 'breaking', 'editorial', 'magazine', 'opinion'] },
  { id: 'art-design', label: 'Art & Design', keywords: ['art', 'design', 'illustration', 'typography', 'creative', 'portfolio', 'graphic'] },
  { id: 'photography', label: 'Photography', keywords: ['photography', 'photographer', 'camera', 'lens', 'photo', 'lightroom'] },
  { id: 'careers', label: 'Careers & Jobs', keywords: ['jobs', 'career', 'resume', 'hiring', 'interview', 'recruitment', 'salary'] },
  { id: 'environment', label: 'Environment', keywords: ['environment', 'climate', 'sustainability', 'renewable', 'recycling', 'solar', 'green'] },
  { id: 'nonprofit', label: 'Non-profit', keywords: ['nonprofit', 'charity', 'donate', 'volunteer', 'foundation', 'ngo', 'fundraising'] },
  { id: 'uncategorised', label: 'Uncategorised', keywords: [] },
] as const satisfies readonly CategoryDef[];

export type CategoryId = (typeof CATEGORIES)[number]['id'];

export const CATEGORY_IDS = CATEGORIES.map((c) => c.id) as [CategoryId, ...CategoryId[]];

export function categoryLabel(id: string): string {
  return CATEGORIES.find((c) => c.id === id)?.label ?? 'Uncategorised';
}

export function isCategoryId(v: string): v is CategoryId {
  return CATEGORIES.some((c) => c.id === v);
}

function countOccurrences(text: string, keyword: string): number {
  const escaped = keyword.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const matches = text.match(new RegExp(`(?<![a-z0-9])${escaped}(?![a-z0-9])`, 'g'));
  return matches ? matches.length : 0;
}

/**
 * Cheap keyword scorer used when no LLM/SERP signal is available.
 * Returns null when the signal is weak or ambiguous -> user picks a category.
 */
export function detectCategory(text: string): CategoryId | null {
  const haystack = text.toLowerCase();
  const scored = CATEGORIES.filter((c) => c.keywords.length > 0)
    .map((c) => ({ id: c.id, score: c.keywords.reduce((sum, k) => sum + countOccurrences(haystack, k), 0) }))
    .sort((a, b) => b.score - a.score);
  const top = scored[0];
  const second = scored[1];
  if (!top || top.score < 3) return null;
  if (second && top.score < second.score * 1.4) return null;
  return top.id;
}

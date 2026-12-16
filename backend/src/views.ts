import { categoryLabel, industryLabel, maskEmail } from '@linktuno/core';
import { detectSiteType } from '@linktuno/providers';
import type { AnalysisView, PublisherCatalogHint, TargetView } from '@linktuno/shared-types';
import type { StoredAnalysis, StoredTarget } from './store';

export function hasTargetContact(t: Pick<StoredTarget, 'contactEmail' | 'contactEmailHash' | 'contactMask'>): boolean {
  return Boolean(t.contactEmail !== null || t.contactEmailHash || t.contactMask);
}

/** Anonymous previews show only this many ranking keywords per site. */
export const ANON_KEYWORD_LIMIT = 2;

export function toTargetView(
  t: StoredTarget,
  catalogByDomain?: ReadonlyMap<string, PublisherCatalogHint>,
  keywordLimit?: number,
): TargetView {
  // Deliberately NOT spreading `t`: plaintext contactEmail must never be serialised.
  const catalog = catalogByDomain?.get(t.domain.toLowerCase()) ?? null;
  return {
    id: t.id,
    domain: t.domain,
    title: t.title,
    nicheLabel: t.nicheLabel,
    category: t.category,
    categoryLabel: categoryLabel(t.category),
    siteType: t.details?.siteType ?? detectSiteType(t.domain, t.title),
    metrics: t.metrics,
    rankingKeywords: keywordLimit === undefined ? (t.details?.rankingKeywords ?? []) : (t.details?.rankingKeywords ?? []).slice(0, keywordLimit),
    rankingKeywordsTotal: (t.details?.rankingKeywords ?? []).length,
    industries: (t.details?.industries ?? []).map((id) => ({ id, label: industryLabel(id) })),
    acceptsGuestPosts: t.acceptsGuestPosts,
    contactAvailable: hasTargetContact(t),
    contactMask: t.contactMask ?? maskEmail(t.contactEmail),
    contactStatus: t.contactStatus,
    contactSource: t.contactSource,
    ...(catalog ? { catalog } : {}),
  };
}

/** Anonymous callers receive at most 3 targets. */
export const ANON_TARGET_LIMIT = 3;

/**
 * On how many checked keywords the user's own site showed up in the top results, read from what the
 * discovered sites recorded (`yourPosition`). Null when no keyword data exists (mock/other sources).
 */
function countOwnRanked(a: StoredAnalysis): number | null {
  if (!a.keywords || a.keywords.length === 0) return null;
  const ranked = new Set<string>();
  let sawData = false;
  for (const t of a.targets) {
    for (const k of t.details?.rankingKeywords ?? []) {
      sawData = true;
      if (k.yourPosition !== null) ranked.add(k.keyword);
    }
  }
  return sawData ? ranked.size : null;
}

export function toAnalysisView(
  a: StoredAnalysis,
  demoData: boolean,
  unlocked = false,
  catalogByDomain?: ReadonlyMap<string, PublisherCatalogHint>,
  siteLimit = Infinity,
): AnalysisView {
  const visible = unlocked ? a.targets.slice(0, siteLimit) : a.targets.slice(0, ANON_TARGET_LIMIT);
  return {
    id: a.id,
    status: a.status,
    step: a.step,
    inputUrl: a.inputUrl,
    analysedDomain: a.analysedDomain,
    redirectedFrom: a.redirectedFrom,
    niche: a.niche,
    category: a.category,
    categoryLabel: a.category ? categoryLabel(a.category) : null,
    ownRank: a.ownRank ?? null,
    checkedKeywords: a.keywords ?? [],
    ownKeywordsRanked: countOwnRanked(a),
    needsCategory: a.status === 'needs_category',
    error: a.error,
    competitors: visible.map((t) => toTargetView(t, catalogByDomain, unlocked ? undefined : ANON_KEYWORD_LIMIT)),
    totalFound: a.targets.length,
    ...(unlocked ? { lockedCount: Math.max(0, a.targets.length - visible.length) } : {}),
    unlocked,
    demoData,
  };
}

import { categoryLabel, industryLabel, maskEmail } from '@linktuno/core';
import { detectSiteType } from '@linktuno/providers';
import type { AnalysisView, PublisherCatalogHint, TargetView } from '@linktuno/shared-types';
import type { StoredAnalysis, StoredTarget } from './store';

export function hasTargetContact(t: Pick<StoredTarget, 'contactEmail' | 'contactEmailHash' | 'contactMask'>): boolean {
  return Boolean(t.contactEmail !== null || t.contactEmailHash || t.contactMask);
}

export function toTargetView(
  t: StoredTarget,
  catalogByDomain?: ReadonlyMap<string, PublisherCatalogHint>,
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
    rankingKeywords: t.details?.rankingKeywords ?? [],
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

export function toAnalysisView(
  a: StoredAnalysis,
  demoData: boolean,
  unlocked = false,
  catalogByDomain?: ReadonlyMap<string, PublisherCatalogHint>,
): AnalysisView {
  const visible = unlocked ? a.targets : a.targets.slice(0, ANON_TARGET_LIMIT);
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
    needsCategory: a.status === 'needs_category',
    error: a.error,
    competitors: visible.map((t) => toTargetView(t, catalogByDomain)),
    totalFound: a.targets.length,
    unlocked,
    demoData,
  };
}

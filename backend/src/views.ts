import { categoryLabel, industryLabel } from '@linktuno/core';
import type { AnalysisView, TargetView } from '@linktuno/shared-types';
import type { StoredAnalysis, StoredTarget } from './store';

export function toTargetView(t: StoredTarget): TargetView {
  // Deliberately NOT spreading `t`: contactEmail must never be serialised.
  return {
    id: t.id,
    domain: t.domain,
    title: t.title,
    nicheLabel: t.nicheLabel,
    category: t.category,
    categoryLabel: categoryLabel(t.category),
    metrics: t.metrics,
    rankingKeywords: t.details?.rankingKeywords ?? [],
    industries: (t.details?.industries ?? []).map((id) => ({ id, label: industryLabel(id) })),
    acceptsGuestPosts: t.acceptsGuestPosts,
    contactAvailable: t.contactEmail !== null,
    contactStatus: t.contactStatus,
    contactSource: t.contactSource,
  };
}

/** Anonymous callers receive at most 3 targets. */
export const ANON_TARGET_LIMIT = 3;

export function toAnalysisView(a: StoredAnalysis, demoData: boolean, unlocked = false): AnalysisView {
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
    needsCategory: a.status === 'needs_category',
    error: a.error,
    competitors: visible.map(toTargetView),
    totalFound: a.targets.length,
    unlocked,
    demoData,
  };
}

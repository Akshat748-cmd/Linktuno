import type { Currency } from '@linktuno/core';

/** Screen 5 selection, kept in the tab until the campaign draft is created on screen 6. */
export interface Draft {
  currency: Currency;
  /** targetId -> price text ('' = use the category default). */
  selected: Record<string, string>;
  exchangeOn: boolean;
  exchangeUrls: string[];
  /** Screen 6 state, kept so a reload doesn't lose the message. */
  subject?: string;
  body?: string;
  categoryDefaults?: Record<string, string>;
}

export const emptyDraft = (): Draft => ({ currency: 'INR', selected: {}, exchangeOn: false, exchangeUrls: [''] });

const key = (analysisId: string) => `linktuno.draft.${analysisId}`;

export function loadDraft(analysisId: string): Draft {
  try {
    const raw = sessionStorage.getItem(key(analysisId));
    if (!raw) return emptyDraft();
    const d = JSON.parse(raw) as Partial<Draft>;
    return {
      currency: d.currency === 'USD' ? 'USD' : 'INR',
      selected: typeof d.selected === 'object' && d.selected ? d.selected : {},
      exchangeOn: Boolean(d.exchangeOn),
      exchangeUrls: Array.isArray(d.exchangeUrls) && d.exchangeUrls.length ? d.exchangeUrls.slice(0, 3).map(String) : [''],
      ...(typeof d.subject === 'string' ? { subject: d.subject } : {}),
      ...(typeof d.body === 'string' ? { body: d.body } : {}),
      ...(d.categoryDefaults && typeof d.categoryDefaults === 'object' ? { categoryDefaults: d.categoryDefaults } : {}),
    };
  } catch {
    return emptyDraft();
  }
}

export function saveDraft(analysisId: string, draft: Draft): void {
  try {
    sessionStorage.setItem(key(analysisId), JSON.stringify(draft));
  } catch {
    /* storage blocked: selection lives only in memory for this page */
  }
}

import type { Currency } from '@linktuno/core';

/** Screen 5 selection, kept in the tab until the campaign draft or order is created on screen 6. */
export interface Draft {
  currency: Currency;
  /** targetId -> price text ('' = use the category default / no max budget). */
  selected: Record<string, string>;
  exchangeOn: boolean;
  exchangeUrls: string[];
  /** Free editorial guest-post pitch mode (mutually exclusive with exchangeOn). */
  freeOn: boolean;
  pitchTopics: string[];
  sampleUrls: string[];
  /** Screen 6 state, kept so a reload doesn't lose the message. */
  subject?: string;
  body?: string;
  categoryDefaults?: Record<string, string>;
}

export const emptyDraft = (): Draft => ({
  currency: 'INR',
  selected: {},
  exchangeOn: false,
  exchangeUrls: [''],
  freeOn: false,
  pitchTopics: ['', ''],
  sampleUrls: [''],
});

const key = (analysisId: string) => `linktuno.draft.${analysisId}`;

export function loadDraft(analysisId: string): Draft {
  try {
    const raw = sessionStorage.getItem(key(analysisId));
    if (!raw) return emptyDraft();
    const d = JSON.parse(raw) as Partial<Draft>;
    const exchangeOn = Boolean(d.exchangeOn);
    const freeOn = !exchangeOn && Boolean(d.freeOn);
    return {
      currency: d.currency === 'USD' ? 'USD' : 'INR',
      selected: typeof d.selected === 'object' && d.selected ? d.selected : {},
      exchangeOn,
      exchangeUrls: Array.isArray(d.exchangeUrls) && d.exchangeUrls.length ? d.exchangeUrls.slice(0, 3).map(String) : [''],
      freeOn,
      pitchTopics: Array.isArray(d.pitchTopics) && d.pitchTopics.length ? d.pitchTopics.slice(0, 3).map(String) : ['', ''],
      sampleUrls: Array.isArray(d.sampleUrls) && d.sampleUrls.length ? d.sampleUrls.slice(0, 3).map(String) : [''],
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

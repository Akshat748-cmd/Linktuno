'use client';

import type { SiteTypeValue, TargetView } from '@linktuno/shared-types';
import { useState } from 'react';

export const SITE_TYPE_LABELS: Record<SiteTypeValue, string> = {
  listicle: 'Listicle',
  blog: 'Blog',
  directory: 'Directory',
  competitor: 'Competitor',
  other: 'Publication',
};

export function formatContactLabel(t: Pick<TargetView, 'contactAvailable' | 'contactMask' | 'contactSource' | 'contactStatus'>): string {
  if (t.contactStatus === 'pending') return 'Finding contact…';
  if (!t.contactAvailable) return 'No contact found';
  const sourceLabel = t.contactSource === 'contact_page' ? ' · contact page' : t.contactSource === 'hunter' ? ' · verified' : '';
  return t.contactMask ? `${t.contactMask}${sourceLabel}` : `Contact available${sourceLabel}`;
}

/**
 * Where the site is strong: the keywords it ranks for (vs. yours) and optionally the industries it works in.
 * Industries default to hidden on preview/selection cards (`showIndustries = false`) and appear on the final review screen.
 */
export function TargetInsights({
  target,
  limit = 4,
  showIndustries = false,
}: {
  target: TargetView;
  limit?: number;
  showIndustries?: boolean;
}) {
  const [all, setAll] = useState(false);
  const kws = target.rankingKeywords;
  const shown = all ? kws : kws.slice(0, limit);
  const industries = showIndustries ? target.industries : [];
  if (kws.length === 0 && industries.length === 0) return null;
  return (
    <div className="insights">
      {industries.length > 0 && (
        <div className="industry-row" aria-label="Industries this site works in">
          {industries.map((i) => <span key={i.id} className="chip accent">{i.label}</span>)}
        </div>
      )}
      {kws.length > 0 && (
        <ul className="kw-list" aria-label="Keywords this site ranks for">
          {shown.map((k) => {
            const above = k.yourPosition === null || k.position < k.yourPosition;
            return (
              <li key={k.keyword} className={above ? 'above' : ''}>
                <span className="kw">{k.keyword}</span>
                <span className="pos">#{k.position}</span>
                <span className="you">{k.yourPosition === null ? 'you: not in top results' : `you: #${k.yourPosition}`}</span>
              </li>
            );
          })}
          {kws.length > limit && (
            <li><button type="button" className="linklike" onClick={() => setAll((v) => !v)}>{all ? 'Show fewer' : `Show all ${kws.length} keywords`}</button></li>
          )}
        </ul>
      )}
    </div>
  );
}

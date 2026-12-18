'use client';

import type { SiteTypeValue, TargetView } from '@linktuno/shared-types';
import { useState } from 'react';

export const SITE_TYPE_LABELS: Record<SiteTypeValue, string> = {
  listicle: 'Listicle',
  blog: 'Blog',
  directory: 'Directory',
  competitor: 'Competitor',
  other: 'Website (unverified)',
};

export function formatContactLabel(t: Pick<TargetView, 'contactAvailable' | 'contactMask' | 'contactSource' | 'contactStatus'>): string {
  if (t.contactStatus === 'pending') return 'Finding contact…';
  if (!t.contactAvailable) return 'No contact found';
  const sourceLabel = t.contactSource === 'contact_page' ? ' · contact page' : t.contactSource === 'hunter' ? ' · verified' : '';
  return t.contactMask ? `${t.contactMask}${sourceLabel}` : `Contact available${sourceLabel}`;
}

export function CheckedKeywordsBar({ keywords, ownRanked }: { keywords?: string[]; ownRanked?: number | null }) {
  const [expanded, setExpanded] = useState(false);
  if (!keywords || keywords.length === 0) return null;
  const visible = expanded ? keywords : keywords.slice(0, 8);
  return (
    <div className="card glass" style={{ padding: '12px 16px', marginBottom: 18 }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, marginBottom: 8 }}>
        <span style={{ fontSize: 13, fontWeight: 600 }}>
          Google keywords checked ({keywords.length})
        </span>
        {keywords.length > 8 && (
          <button type="button" className="linklike" style={{ fontSize: 12.5 }} onClick={() => setExpanded((v) => !v)}>
            {expanded ? 'Show fewer' : `Show all ${keywords.length}`}
          </button>
        )}
      </div>
      {typeof ownRanked === 'number' && (
        <p style={{ fontSize: 12.5, margin: '0 0 8px', opacity: 0.8 }}>
          {ownRanked === 0
            ? `Your site did not appear in Google's top 20 for any of these ${keywords.length} searches. The sites below rank above you.`
            : `Your site appeared in Google's top 20 for ${ownRanked} of these ${keywords.length} searches.`}
        </p>
      )}
      <div className="industry-row" aria-label="Google keywords checked for your site">
        {visible.map((kw) => (
          <span key={kw} className="chip">{kw}</span>
        ))}
      </div>
    </div>
  );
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
  const hiddenKw = Math.max(0, (target.rankingKeywordsTotal ?? kws.length) - kws.length);
  const shown = all ? kws : kws.slice(0, limit);
  const industries = showIndustries ? target.industries : [];
  const acceptsGuestPosts = target.acceptsGuestPosts === true;
  if (kws.length === 0 && industries.length === 0 && !acceptsGuestPosts) return null;
  return (
    <div className="insights">
      {(industries.length > 0 || acceptsGuestPosts) && (
        <div className="industry-row" aria-label={industries.length > 0 ? 'Industries and editorial signals' : 'Editorial signals'}>
          {acceptsGuestPosts && <span className="chip accent">Accepts guest posts</span>}
          {industries.map((i) => <span key={i.id} className="chip accent">{i.label}</span>)}
        </div>
      )}
      {kws.length > 0 && (
        <ul className="kw-list" aria-label="Keywords this site ranks for">
          {shown.map((k) => {
            const above = k.yourPosition === null || k.position < k.yourPosition;
            return (
              <li key={k.keyword} className={above ? 'above' : ''}>
                <span className="kw" title="Google search keyword">{k.keyword}</span>
                <span className="pos" title="Organic position on Google">Rank #{k.position}</span>
                <span className="you">{k.yourPosition === null ? 'your site: not in top results' : `your site: Rank #${k.yourPosition}`}</span>
              </li>
            );
          })}
          {hiddenKw > 0 && (
            <li className="muted kw-more">Sign up free to see all {kws.length + hiddenKw} keywords</li>
          )}
          {kws.length > limit && (
            <li><button type="button" className="linklike" onClick={() => setAll((v) => !v)}>{all ? 'Show fewer' : `Show all ${kws.length} keywords`}</button></li>
          )}
        </ul>
      )}
    </div>
  );
}

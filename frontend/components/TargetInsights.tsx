'use client';

import type { TargetView } from '@linktuno/shared-types';
import { useState } from 'react';

/** Where the site is strong: the keywords it ranks for (vs. yours) and the industries it works in. */
export function TargetInsights({ target, limit = 4 }: { target: TargetView; limit?: number }) {
  const [all, setAll] = useState(false);
  const kws = target.rankingKeywords;
  const shown = all ? kws : kws.slice(0, limit);
  if (kws.length === 0 && target.industries.length === 0) return null;
  return (
    <div className="insights">
      {target.industries.length > 0 && (
        <div className="industry-row" aria-label="Industries this site works in">
          {target.industries.map((i) => <span key={i.id} className="chip accent">{i.label}</span>)}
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

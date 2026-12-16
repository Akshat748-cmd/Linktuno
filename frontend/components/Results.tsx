'use client';

import type { AnalysisView } from '@linktuno/shared-types';
import Link from 'next/link';
import { useAuthModal } from './AuthModal';
import { Lock, Refresh } from './Icons';
import { TargetCard } from './TargetCard';
import { UpgradeCard } from './UpgradeCard';
import { CheckedKeywordsBar } from './TargetInsights';

export function Results({
  view,
  onNewAnalysis,
  onRefreshFresh,
  refreshing = false,
}: {
  view: AnalysisView;
  onNewAnalysis: () => void;
  onRefreshFresh?: () => void;
  refreshing?: boolean;
}) {
  const { open } = useAuthModal();
  const hidden = Math.max(0, view.totalFound - view.competitors.length);

  if (view.totalFound === 0) {
    return (
      <section className="card glass center-msg">
        <div className="big-ico"><Refresh width={26} height={26} /></div>
        <h2>No matches found yet</h2>
        <p className="sub">We couldn&apos;t find sites for this niche right now. Try again in a little while.</p>
        <div className="row"><button className="btn btn-primary" onClick={onRefreshFresh ?? onNewAnalysis} disabled={refreshing}>{refreshing ? 'Refreshing…' : 'Try again'}</button></div>
      </section>
    );
  }

  return (
    <>
      <div className="res-head">
        <span className="chip accent">{view.categoryLabel ?? 'Uncategorised'}</span>
        <span className="chip">{view.analysedDomain}</span>
        {view.redirectedFrom && <span className="chip">redirected from {view.redirectedFrom}</span>}
        {onRefreshFresh && (
          <button
            type="button"
            className="btn btn-ghost"
            style={{ marginLeft: 'auto', height: 32, padding: '0 12px', fontSize: 13 }}
            onClick={onRefreshFresh}
            disabled={refreshing}
            title="Bypass the 24-hour domain cache and run a fresh live Google SERP check"
          >
            <Refresh width={14} height={14} /> {refreshing ? 'Refreshing…' : 'Refresh live results'}
          </button>
        )}
      </div>
      <h1 className="res-title">
        <span className="grad-text">{view.totalFound} sites</span> in your niche
      </h1>
      <p className="res-sub">
        {view.unlocked
          ? `Showing all ${view.competitors.length} matching sites in your niche.`
          : `Here are your top ${view.competitors.length} matches. Create a free account to see the rest and start reaching out.`}
      </p>

      <CheckedKeywordsBar keywords={view.checkedKeywords} ownRanked={view.ownKeywordsRanked} />

      <div className="targets">
        {view.competitors.map((t, i) => (
          <TargetCard key={t.id} target={t} index={i} />
        ))}
      </div>

      {view.unlocked && (view.lockedCount ?? 0) > 0 && (
        <UpgradeCard locked={view.lockedCount ?? 0} shown={view.competitors.length} />
      )}

      {view.unlocked && (
        <div className="row" style={{ marginTop: 22 }}>
          <Link href={`/analyse/${view.id}/targets`} className="btn btn-primary btn-lg">Choose sites to reach out to</Link>
        </div>
      )}

      {!view.unlocked && (
        hidden > 0 ? (
          <div className="locked">
            <div className="targets" aria-hidden="true">
              {[0, 1, 2].map((i) => (
                <div key={i} className="skel glass" />
              ))}
            </div>
            <div className="locked-cta">
              <Lock width={22} height={22} style={{ color: 'var(--muted)' }} />
              <button className="btn btn-primary btn-lg" onClick={() => open('signup')}>Show {hidden} more</button>
              <p>Free account. Verify your domain to send outreach.</p>
            </div>
          </div>
        ) : (
          <div className="row" style={{ marginTop: 22 }}>
            <button className="btn btn-primary btn-lg" onClick={() => open('signup')}>Sign up to reach out</button>
          </div>
        )
      )}

      {view.demoData && <p className="demo-note">Demo data: results are generated placeholders while live providers are off.</p>}
    </>
  );
}

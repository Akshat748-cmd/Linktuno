'use client';

import { formatPrice } from '@linktuno/core';
import type { CampaignView } from '@linktuno/shared-types';
import Link from 'next/link';
import { use, useEffect, useState } from 'react';
import { useAuth } from '../../../components/AuthModal';
import { Alert } from '../../../components/Icons';
import { ApiError, getCampaign } from '../../../lib/api';

const LABEL: Record<string, { text: string; tone: 'ok' | 'accent' | 'warn' | '' }> = {
  queued: { text: 'Queued', tone: '' },
  sending: { text: 'Sending…', tone: 'accent' },
  sent: { text: 'Sent', tone: 'ok' },
  failed: { text: 'Failed', tone: 'warn' },
  bounced: { text: 'Bounced', tone: 'warn' },
  skipped_suppressed: { text: 'Skipped · unsubscribed earlier', tone: '' },
  skipped_recent: { text: 'Skipped · contacted recently', tone: '' },
  skipped_duplicate: { text: 'Skipped · duplicate address', tone: '' },
};
const ORDER = ['sent', 'sending', 'queued', 'failed', 'bounced', 'skipped_suppressed', 'skipped_recent', 'skipped_duplicate'];

export default function CampaignStatusPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const { user, loading: authLoading, open } = useAuth();
  const [c, setC] = useState<CampaignView | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!user) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const tick = async () => {
      try {
        const v = await getCampaign(id);
        if (cancelled) return;
        setC(v);
        setError(null);
        if (v.status !== 'completed') timer = setTimeout(tick, 3000); // live-updating while anything is in flight
      } catch (e) {
        if (cancelled) return;
        if (e instanceof ApiError && (e.status === 403 || e.status === 404)) return setError(e.message);
        setError('Connection problem. Retrying…');
        timer = setTimeout(tick, 5000);
      }
    };
    void tick();
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [id, user]);

  if (authLoading) return <div className="col"><section className="card glass"><p className="sub">Loading…</p></section></div>;
  if (!user) {
    return (
      <div className="col"><section className="card glass center-msg">
        <h2>Log in to see this campaign</h2>
        <div className="row"><button className="btn btn-primary btn-lg" onClick={() => open('login')}>Log in</button></div>
      </section></div>
    );
  }
  if (error && !c) {
    return (
      <div className="col"><section className="card glass center-msg">
        <div className="big-ico"><Alert width={26} height={26} /></div>
        <h2>Campaign unavailable</h2><p className="sub">{error}</p>
        <div className="row"><Link href="/" className="btn btn-primary btn-lg">Home</Link></div>
      </section></div>
    );
  }
  if (!c) return <div className="col"><div className="targets">{[0, 1, 2].map((i) => <div key={i} className="skel glass" />)}</div></div>;

  const total = c.targets.length;
  const done = c.targets.filter((t) => !['queued', 'sending'].includes(t.status)).length;
  const pct = total === 0 ? 100 : Math.round((done / total) * 100);

  return (
    <div className="col wide">
      <Link href={`/analyse/${c.analysisId}/targets`} className="back-link">← Your list</Link>
      <h1 className="res-title">
        {c.status === 'completed' ? <>Campaign <span className="grad-text">finished</span></> : <>Sending your <span className="grad-text">campaign</span></>}
      </h1>
      <p className="res-sub" data-testid="campaign-summary">
        {c.counts['sent'] ?? 0} of {total} sent · {formatPrice(c.totalOfferedMinor, c.currency)} offered in total
      </p>

      <div className="progress" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100}><div style={{ width: `${pct}%` }} /></div>

      <div className="res-head" data-testid="campaign-counts">
        {ORDER.filter((k) => c.counts[k]).map((k) => (
          <span key={k} className={`chip ${LABEL[k]?.tone ?? ''}`}>{LABEL[k]?.text ?? k}: {c.counts[k]}</span>
        ))}
      </div>
      {error && <p className="hint error">{error}</p>}

      <div className="targets">
        {c.targets.map((t) => (
          <article key={t.targetId} className="target glass" data-status={t.status}>
            <div className="t-body">
              <div className="t-domain">{t.domain}</div>
              <div className="t-title">{formatPrice(t.priceMinor, c.currency)}</div>
            </div>
            <span className={`chip ${LABEL[t.status]?.tone ?? ''}`}><span className="dot" />{LABEL[t.status]?.text ?? t.status}</span>
          </article>
        ))}
      </div>
    </div>
  );
}

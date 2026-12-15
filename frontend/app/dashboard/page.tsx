'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { useAuth } from '../../components/AuthModal';
import { ApiError, listMyAnalyses, listOrders, type AnalysisSummaryView, type OrderView } from '../../lib/api';

const STATUS_TEXT: Record<string, string> = {
  queued: 'Queued',
  running: 'Analysing…',
  needs_category: 'Needs your input',
  done: 'Ready',
  failed: 'Failed',
};

function when(iso: string): string {
  return new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
}

export default function DashboardPage() {
  const { user, loading, open } = useAuth();
  const [items, setItems] = useState<AnalysisSummaryView[] | null>(null);
  const [orders, setOrders] = useState<OrderView[]>([]);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!user) return;
    void Promise.all([listMyAnalyses(), listOrders().catch(() => ({ orders: [] as OrderView[] }))])
      .then(([a, o]) => {
        setItems(a.analyses);
        setOrders(o.orders);
      })
      .catch((e) => setError(e instanceof ApiError ? e.message : 'Could not load your dashboard.'));
  }, [user]);

  if (loading) return <div className="col"><section className="card glass"><p className="sub">Loading…</p></section></div>;
  if (!user) {
    return (
      <div className="col"><section className="card glass center-msg">
        <h2>Log in to see your dashboard</h2>
        <div className="row"><button className="btn btn-primary btn-lg" onClick={() => open('login')}>Log in</button></div>
      </section></div>
    );
  }

  const needsApproval = orders.filter((o) => o.status === 'quoted').length;
  const active = orders.filter((o) => !['released', 'declined', 'expired', 'cancelled', 'refunded', 'failed_verification'].includes(o.status)).length;
  const done = orders.filter((o) => o.status === 'released').length;

  return (
    <div className="col wide">
      <h1 className="res-title">Your <span className="grad-text">dashboard</span></h1>

      <section className="card glass">
        <dl className="kv">
          <dt>Analyses</dt><dd>{items?.length ?? '…'}</dd>
          <dt>Active orders</dt><dd>{active}</dd>
          <dt>Waiting for your approval</dt><dd>{needsApproval}</dd>
          <dt>Links delivered</dt><dd>{done}</dd>
        </dl>
        <div className="row">
          <Link href="/" className="btn btn-primary">Analyse a new site</Link>
          <Link href="/orders" className="btn btn-ghost">View orders</Link>
        </div>
      </section>

      <section className="card glass">
        <h2>Past analyses</h2>
        {error && <p className="error" role="alert">{error}</p>}
        {items && items.length === 0 && <p className="sub">Nothing yet. <Link href="/">Analyse your first site</Link>.</p>}
        <div className="table-card">
          {(items ?? []).map((a) => (
            <Link key={a.id} href={a.status === 'done' ? `/analyse/${a.id}/targets` : `/analyse/${a.id}`} className="o-row">
              <div className="o-main">
                <div className="d">{a.analysedDomain}</div>
                <div className="s">{[a.niche, `${a.targetCount} sites`, when(a.createdAt)].filter(Boolean).join(' · ')}</div>
              </div>
              <span className={`chip ${a.status === 'done' ? 'ok' : a.status === 'failed' ? 'warn' : 'accent'} status-chip`}>{STATUS_TEXT[a.status] ?? a.status}</span>
            </Link>
          ))}
        </div>
      </section>
    </div>
  );
}

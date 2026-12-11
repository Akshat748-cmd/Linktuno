'use client';

import { formatPrice, parsePriceToMinor } from '@linktuno/core';
import type { DomainView, ProfileView, TargetView } from '@linktuno/shared-types';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { use, useEffect, useMemo, useState } from 'react';
import { useAuth } from '../../../../components/AuthModal';
import { TargetInsights } from '../../../../components/TargetInsights';
import { Alert } from '../../../../components/Icons';
import { SendReadiness } from '../../../../components/SendReadiness';
import { ApiError, getAnalysis, getProfile, getTargets, listDomains, placeOrders } from '../../../../lib/api';
import { loadDraft, type Draft } from '../../../../lib/draft';

const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null);

export default function ReviewPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const router = useRouter();
  const { user, loading: authLoading, open } = useAuth();
  const [draft, setDraft] = useState<Draft | null>(null);
  const [selected, setSelected] = useState<TargetView[] | null>(null);
  const [analysed, setAnalysed] = useState<string>('');
  const [profile, setProfile] = useState<ProfileView | null>(null);
  const [domains, setDomains] = useState<DomainView[]>([]);
  const [targetUrl, setTargetUrl] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);

  useEffect(() => setDraft(loadDraft(id)), [id]);

  useEffect(() => {
    if (!user || !draft) return;
    let cancelled = false;
    (async () => {
      try {
        const want = new Set(Object.keys(draft.selected));
        const found: TargetView[] = [];
        let page = 1;
        for (;;) {
          const p = await getTargets(id, page);
          for (const t of p.items) if (want.has(t.id)) found.push(t);
          if (found.length >= want.size || page >= p.totalPages) break;
          page += 1;
        }
        const [a, pr, ds] = await Promise.all([getAnalysis(id), getProfile(), listDomains()]);
        if (cancelled) return;
        setSelected(found);
        setAnalysed(a.analysedDomain);
        setProfile(pr);
        setDomains(ds.domains);
        setTargetUrl((cur) => cur || `https://${a.analysedDomain}`);
      } catch (e) {
        if (!cancelled) setError(e instanceof ApiError ? e.message : 'Could not load your selection.');
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [id, user, draft]);

  const domain = domains.find((d) => d.domain === analysed) ?? null;
  const verified = domains.filter((d) => d.verified).map((d) => d.domain);
  const onVerified = (raw: string) => {
    try {
      const h = new URL(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`).hostname.replace(/^www\./, '').toLowerCase();
      return verified.some((d) => h === d || h.endsWith(`.${d}`));
    } catch {
      return false;
    }
  };

  const industries = useMemo(() => {
    const by = new Map<string, number>();
    for (const t of selected ?? []) {
      const labels = t.industries.length > 0 ? t.industries.map((i) => i.label) : [t.categoryLabel];
      for (const label of labels) by.set(label, (by.get(label) ?? 0) + 1);
    }
    return [...by.entries()].sort((a, b) => b[1] - a[1]);
  }, [selected]);

  const exchange = Boolean(draft?.exchangeOn);
  const exchangeUrls = (draft?.exchangeUrls ?? []).map((u) => u.trim()).filter(Boolean);
  const ready = Boolean(profile?.emailVerified && domain?.verified);
  const targetOk = targetUrl.trim() !== '' && onVerified(targetUrl);
  const canSubmit = ready && targetOk && (selected?.length ?? 0) > 0 && !submitting && (!exchange || exchangeUrls.every(onVerified));

  async function submit() {
    if (!draft || !selected || !canSubmit) return;
    setSubmitting(true);
    setSubmitError(null);
    try {
      const budgets: Record<string, number> = {};
      if (!exchange) {
        for (const [tid, text] of Object.entries(draft.selected)) {
          const r = text.trim() ? parsePriceToMinor(text) : null;
          if (r && r.ok) budgets[tid] = r.minor;
        }
      }
      await placeOrders({
        analysisId: id,
        targetIds: selected.map((t) => t.id),
        kind: exchange ? 'exchange' : 'paid',
        targetUrl: /^https?:\/\//i.test(targetUrl) ? targetUrl.trim() : `https://${targetUrl.trim()}`,
        budgets,
        exchangeUrls: exchange ? exchangeUrls.map((u) => (/^https?:\/\//i.test(u) ? u : `https://${u}`)) : [],
      });
      router.push('/orders');
    } catch (e) {
      setSubmitError(e instanceof ApiError ? e.message : 'Could not place the requests.');
      setSubmitting(false);
    }
  }

  if (authLoading) return <div className="col"><section className="card glass"><p className="sub">Loading…</p></section></div>;
  if (!user) {
    return (
      <div className="col"><section className="card glass center-msg">
        <div className="big-ico"><Alert width={26} height={26} /></div>
        <h2>Log in to continue</h2>
        <div className="row"><button className="btn btn-primary btn-lg" onClick={() => open('login')}>Log in</button></div>
      </section></div>
    );
  }
  if (error) {
    return (
      <div className="col"><section className="card glass center-msg">
        <h2>We couldn&apos;t load this page</h2><p className="sub">{error}</p>
        <div className="row"><Link href={`/analyse/${id}/targets`} className="btn btn-primary btn-lg">Back to sites</Link></div>
      </section></div>
    );
  }
  if (draft && Object.keys(draft.selected).length === 0) {
    return (
      <div className="col"><section className="card glass center-msg">
        <h2>No sites selected</h2><p className="sub">Choose the sites you want a link from first.</p>
        <div className="row"><Link href={`/analyse/${id}/targets`} className="btn btn-primary btn-lg">Choose sites</Link></div>
      </section></div>
    );
  }

  return (
    <div className="col wide">
      <Link href={`/analyse/${id}/targets`} className="back-link">← Choose sites</Link>
      <h1 className="res-title">Review your <span className="grad-text">requests</span></h1>
      <p className="res-sub">
        We contact each site owner for you and ask for their price. You see the full price (their price plus our fee) and approve it before any money is held.
      </p>

      {profile && <SendReadiness profile={profile} analysedDomain={analysed} domain={domain} onProfile={setProfile} onDomain={(d) => setDomains((all) => [...all.filter((x) => x.domain !== d.domain), d])} />}

      {industries.length > 0 && (
        <section className="card glass">
          <h2>Industries these sites work in</h2>
          <p className="sub" style={{ marginBottom: 8 }}>Make sure the page you promote is relevant to them.</p>
          <div className="industry-row">{industries.map(([label, n]) => <span key={label} className="chip accent">{label} · {n}</span>)}</div>
        </section>
      )}

      <section className="card glass">
        <h2>{exchange ? 'Link exchange' : 'Paid placement'}</h2>
        <label className="field" style={{ display: 'block', marginTop: 10 }}>
          <span>Page you want linked</span>
          <input style={{ width: '100%' }} value={targetUrl} onChange={(e) => setTargetUrl(e.target.value)} placeholder={`https://${analysed || 'yoursite.com'}/page`} />
          {targetUrl && !targetOk && verified.length > 0 && <span className="hint error">Must be a page on one of your verified domains.</span>}
        </label>
        {exchange && (
          <div style={{ marginTop: 12 }}>
            <strong>Pages you offer in return</strong>
            <ul>{exchangeUrls.map((u) => <li key={u}>{u}{!onVerified(u) && <span className="hint error"> · not on a verified domain</span>}</li>)}</ul>
          </div>
        )}
      </section>

      <div className="targets">
        {(selected ?? []).map((t) => {
          const budget = draft?.selected[t.id]?.trim();
          const r = budget ? parsePriceToMinor(budget) : null;
          const rank = num(t.metrics['rank']);
          const above = num(t.metrics['keywordsAbove']);
          return (
            <article key={t.id} className="target glass">
              <div className="t-body">
                <div className="t-domain">{t.domain}</div>
                <TargetInsights target={t} limit={3} />
                <div className="industry-row">
                  <span className="chip">{t.categoryLabel}</span>
                  {t.nicheLabel && t.nicheLabel !== t.categoryLabel && <span className="chip">{t.nicheLabel}</span>}
                  {rank !== null && <span className="chip">Rank {Math.round(rank)}</span>}
                  {above !== null && <span className="chip accent">{above} keywords above you</span>}
                </div>
              </div>
              {!exchange && <div className="muted">{r && r.ok ? `Budget ${formatPrice(r.minor, draft?.currency ?? 'INR')}` : 'No budget set'}</div>}
            </article>
          );
        })}
      </div>

      <div className="sticky-bar glass">
        <div>
          <strong>{selected?.length ?? 0}</strong> {exchange ? 'exchange requests' : 'quote requests'}
          {submitError && <div className="hint error">{submitError}</div>}
          {!ready && <div className="hint error">Finish the checks above first.</div>}
        </div>
        <button className="btn btn-primary btn-lg" disabled={!canSubmit} onClick={() => void submit()}>
          {submitting ? 'Sending…' : exchange ? 'Send exchange requests' : 'Request quotes'}
        </button>
      </div>
    </div>
  );
}

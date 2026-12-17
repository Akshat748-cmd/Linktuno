'use client';

import { formatPrice, parsePriceToMinor } from '@linktuno/core';
import type { DomainView, ProfileView, TargetView } from '@linktuno/shared-types';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { use, useEffect, useMemo, useState } from 'react';
import { useAuth } from '../../../../components/AuthModal';
import { Alert } from '../../../../components/Icons';
import { SendReadiness } from '../../../../components/SendReadiness';
import { formatContactLabel, SITE_TYPE_LABELS, TargetInsights } from '../../../../components/TargetInsights';
import { ApiError, getAnalysis, getProfile, getTargets, getWallet, listDomains, placeOrders, type OrderKind } from '../../../../lib/api';
import { loadDraft, saveDraft, type Draft } from '../../../../lib/draft';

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
  const [allowCustomEmail, setAllowCustomEmail] = useState(false);
  const [customEmails, setCustomEmails] = useState<Record<string, string>>({});

  useEffect(() => setDraft(loadDraft(id)), [id]);

  useEffect(() => {
    if (!user || !draft) return;
    let cancelled = false;
    (async () => {
      try {
        const want = new Set(Object.keys(draft.selected));
        const found: TargetView[] = [];
        if (want.size > 0) {
          let page = 1;
          for (;;) {
            const p = await getTargets(id, page);
            for (const t of p.items) if (want.has(t.id)) found.push(t);
            if (found.length >= want.size || page >= p.totalPages) break;
            page += 1;
          }
        }
        const [a, pr, ds] = await Promise.all([getAnalysis(id), getProfile(), listDomains()]);
        if (cancelled) return;
        setSelected(found);
        setAnalysed(a.analysedDomain);
        setProfile(pr);
        setDomains(ds.domains);
        setTargetUrl((cur) => cur || `https://${a.analysedDomain}`);
        getWallet().then((w) => !cancelled && setAllowCustomEmail(Boolean(w.allowCustomOutreachEmail))).catch(() => undefined);
      } catch (e) {
        if (!cancelled) setError(e instanceof ApiError ? e.message : 'Could not load your selection.');
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [id, user, draft]);

  function removeTarget(targetId: string) {
    if (!draft) return;
    const nextSelected = { ...draft.selected };
    delete nextSelected[targetId];
    const nextDraft = { ...draft, selected: nextSelected };
    saveDraft(id, nextDraft);
    setDraft(nextDraft);
    setSelected((prev) => (prev ? prev.filter((t) => t.id !== targetId) : prev));
  }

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

  // Summary counts + Industry-grouped targets for the final review screen.
  const { industries, groupedByIndustry } = useMemo(() => {
    const by = new Map<string, number>();
    const groups = new Map<string, TargetView[]>();
    for (const t of selected ?? []) {
      const labels = t.industries.length > 0 ? t.industries.map((i) => i.label) : [t.categoryLabel];
      for (const label of labels) by.set(label, (by.get(label) ?? 0) + 1);
      const primary = labels[0] ?? 'General';
      const bucket = groups.get(primary) ?? [];
      bucket.push(t);
      groups.set(primary, bucket);
    }
    return {
      industries: [...by.entries()].sort((a, b) => b[1] - a[1]),
      groupedByIndustry: [...groups.entries()].sort((a, b) => b[1].length - a[1].length),
    };
  }, [selected]);

  const kind: OrderKind = draft?.exchangeOn ? 'exchange' : draft?.freeOn ? 'free' : 'paid';
  const exchangeUrls = (draft?.exchangeUrls ?? []).map((u) => u.trim()).filter(Boolean);
  const pitchTopics = (draft?.pitchTopics ?? []).map((t) => t.trim()).filter((t) => t.length >= 6);
  const sampleUrls = (draft?.sampleUrls ?? []).map((u) => u.trim()).filter(Boolean);

  const ready = Boolean(profile?.emailVerified && domain?.verified);
  const targetOk = targetUrl.trim() !== '' && onVerified(targetUrl);
  const modeValid =
    kind === 'exchange'
      ? exchangeUrls.length > 0 && exchangeUrls.every(onVerified)
      : kind === 'free'
        ? pitchTopics.length > 0 && sampleUrls.every(onVerified)
        : true;
  const customEmailMap = useMemo(() => {
    const out: Record<string, string> = {};
    if (!allowCustomEmail) return out;
    for (const [tid, raw] of Object.entries(customEmails)) {
      const trimmed = raw.trim();
      if (trimmed) out[tid] = trimmed;
    }
    return out;
  }, [allowCustomEmail, customEmails]);
  const customEmailsValid = Object.values(customEmailMap).every((e) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e));
  const canSubmit = ready && targetOk && (selected?.length ?? 0) > 0 && !submitting && modeValid && customEmailsValid;

  async function submit() {
    if (!draft || !selected || !canSubmit) return;
    setSubmitting(true);
    setSubmitError(null);
    try {
      const budgets: Record<string, number> = {};
      if (kind === 'paid') {
        for (const [tid, text] of Object.entries(draft.selected)) {
          const r = text.trim() ? parsePriceToMinor(text) : null;
          if (r && r.ok) budgets[tid] = r.minor;
        }
      }
      await placeOrders({
        analysisId: id,
        targetIds: selected.map((t) => t.id),
        kind,
        targetUrl: /^https?:\/\//i.test(targetUrl) ? targetUrl.trim() : `https://${targetUrl.trim()}`,
        budgets,
        ...(Object.keys(customEmailMap).length > 0 ? { customEmails: customEmailMap } : {}),
        exchangeUrls: kind === 'exchange' ? exchangeUrls.map((u) => (/^https?:\/\//i.test(u) ? u : `https://${u}`)) : [],
        pitchTopics: kind === 'free' ? pitchTopics : [],
        sampleUrls: kind === 'free' ? sampleUrls.map((u) => (/^https?:\/\//i.test(u) ? u : `https://${u}`)) : [],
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

  const modeHeading = kind === 'exchange' ? 'Link exchange' : kind === 'free' ? 'Free editorial guest post' : 'Paid placement';
  const actionLabel =
    kind === 'exchange' ? 'Send exchange requests' : kind === 'free' ? 'Send editorial pitches' : 'Request quotes';
  const countLabel =
    kind === 'exchange' ? 'exchange requests' : kind === 'free' ? 'editorial pitches' : 'quote requests';

  return (
    <div className="col wide">
      <Link href={`/analyse/${id}/targets`} className="back-link">← Choose sites</Link>
      <h1 className="res-title">Review your <span className="grad-text">requests</span></h1>
      <p className="res-sub">
        {kind === 'paid'
          ? 'We contact each site owner for you and ask for their price. You see the full price (their price plus our fee) and approve it before any money is held.'
          : kind === 'exchange'
            ? 'We send your peer link-exchange proposal to each site owner and let you know when they accept.'
            : 'We send your tailored editorial topic headlines and writing samples to each publication.'}
      </p>

      {profile && <SendReadiness profile={profile} analysedDomain={analysed} domain={domain} onProfile={setProfile} onDomain={(d) => setDomains((all) => [...all.filter((x) => x.domain !== d.domain), d])} />}

      {industries.length > 0 && (
        <section className="card glass">
          <h2>Industries these sites work in</h2>
          <p className="sub" style={{ marginBottom: 8 }}>Make sure the page you promote matches each industry below — remove any site that isn&apos;t a fit right here.</p>
          <div className="industry-row">{industries.map(([label, n]) => <span key={label} className="chip accent">{label} · {n}</span>)}</div>
        </section>
      )}

      <section className="card glass">
        <h2>{modeHeading}</h2>
        <label className="field" style={{ display: 'block', marginTop: 10 }}>
          <span>Page you want linked</span>
          <input style={{ width: '100%' }} value={targetUrl} onChange={(e) => setTargetUrl(e.target.value)} placeholder={`https://${analysed || 'yoursite.com'}/page`} />
          {targetUrl && !targetOk && verified.length > 0 && <span className="hint error">Must be a page on one of your verified domains.</span>}
        </label>
        {kind === 'exchange' && (
          <div style={{ marginTop: 12 }}>
            <strong>Pages you offer in return</strong>
            <ul>{exchangeUrls.map((u) => <li key={u}>{u}{!onVerified(u) && <span className="hint error"> · not on a verified domain</span>}</li>)}</ul>
          </div>
        )}
        {kind === 'free' && (
          <div style={{ marginTop: 12 }}>
            <strong>Proposed editorial headlines</strong>
            <ol>{pitchTopics.map((topic, idx) => <li key={idx}>{topic}</li>)}</ol>
            {sampleUrls.length > 0 && (
              <>
                <strong>Writing samples</strong>
                <ul>{sampleUrls.map((u) => <li key={u}>{u}{!onVerified(u) && <span className="hint error"> · not on a verified domain</span>}</li>)}</ul>
              </>
            )}
          </div>
        )}
      </section>

      {groupedByIndustry.map(([industryName, items]) => (
        <section key={industryName} style={{ marginTop: 18 }}>
          <div className="industry-row" style={{ marginBottom: 10 }}>
            <span className="chip accent">{industryName}</span>
            <span className="muted">{items.length} site{items.length === 1 ? '' : 's'}</span>
          </div>
          <div className="targets">
            {items.map((t) => {
              const budget = draft?.selected[t.id]?.trim();
              const r = budget ? parsePriceToMinor(budget) : null;
              const rank = num(t.metrics['rank']);
              const above = num(t.metrics['keywordsAbove']);
              return (
                <article key={t.id} className="target glass">
                  <div className="t-body">
                    <div className="t-domain">{t.domain}</div>
                    <TargetInsights target={t} limit={3} showIndustries={true} />
                    <div className="industry-row" style={{ marginTop: 8 }}>
                      <span className="chip">{SITE_TYPE_LABELS[t.siteType] ?? 'Blog'}</span>
                      <span className={`chip ${t.contactAvailable ? 'ok' : ''}`}>
                        <span className="dot" />
                        {formatContactLabel(t)}
                      </span>
                      {rank !== null && <span className="chip">Rank {Math.round(rank)}</span>}
                      {above !== null && <span className="chip accent">{above} keywords above you</span>}
                    </div>
                    {allowCustomEmail && (
                      <label className="field" style={{ display: 'block', marginTop: 10 }}>
                        <span style={{ fontSize: 12 }}>Send outreach to custom email (optional — for testing)</span>
                        <input
                          type="email"
                          style={{ width: '100%' }}
                          placeholder="Leave blank for found contact, or enter test email"
                          value={customEmails[t.id] ?? ''}
                          onChange={(e) => setCustomEmails((prev) => ({ ...prev, [t.id]: e.target.value }))}
                        />
                      </label>
                    )}
                  </div>
                  <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: 8 }}>
                    {kind === 'paid' && (
                      <div className="muted">
                        {t.catalog?.acceptsPaid && t.catalog.paidPriceMinor !== null
                          ? `Instant rate ${formatPrice(t.catalog.paidPriceMinor, t.catalog.currency)}`
                          : r && r.ok
                            ? `Budget ${formatPrice(r.minor, draft?.currency ?? 'INR')}`
                            : 'No budget set'}
                      </div>
                    )}
                    <button
                      type="button"
                      className="btn btn-ghost"
                      style={{ height: 34, padding: '0 12px', fontSize: 13 }}
                      aria-label={`Remove ${t.domain}`}
                      onClick={() => removeTarget(t.id)}
                    >
                      ✕ Remove
                    </button>
                  </div>
                </article>
              );
            })}
          </div>
        </section>
      ))}

      <div className="sticky-bar glass">
        <div>
          <strong>{selected?.length ?? 0}</strong> {countLabel}
          {submitError && <div className="hint error">{submitError}</div>}
          {!ready && <div className="hint error">Finish the checks above first.</div>}
        </div>
        <button className="btn btn-primary btn-lg" disabled={!canSubmit} onClick={() => void submit()}>
          {submitting ? 'Sending…' : actionLabel}
        </button>
      </div>
    </div>
  );
}

'use client';

import { parsePriceToMinor, type Currency } from '@linktuno/core';
import type { AnalysisView, TargetsPage, TargetView } from '@linktuno/shared-types';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { use, useCallback, useEffect, useMemo, useState } from 'react';
import { useAuth } from '../../../../components/AuthModal';
import { ConfirmDialog } from '../../../../components/ConfirmDialog';
import { Alert } from '../../../../components/Icons';
import { UpgradeCard } from '../../../../components/UpgradeCard';
import { CheckedKeywordsBar, formatContactLabel, SITE_TYPE_LABELS, TargetInsights } from '../../../../components/TargetInsights';
import { ApiError, getAnalysis, getTargets, getTopicIdeas, getWallet } from '../../../../lib/api';
import { loadDraft, saveDraft, type Draft } from '../../../../lib/draft';

const MAX_EXCHANGE_URLS = 3;
const MAX_SAMPLE_URLS = 2;
const MAX_EXCHANGE_RANK_GAP = 25;

function priceError(text: string): string | null {
  if (text.trim() === '') return null;
  const r = parsePriceToMinor(text);
  if (r.ok) return null;
  return r.reason === 'OUT_OF_RANGE' ? 'Between 0 and 1,000,000.' : 'Use a number with up to 2 decimals.';
}

/** An exchange or writing-sample link must be a valid http(s) URL. */
function httpUrlError(value: string): string | null {
  const v = value.trim();
  if (!v) return null;
  let u: URL;
  try {
    u = new URL(/^[a-z][a-z0-9+.-]*:/i.test(v) ? v : `https://${v}`);
  } catch {
    return 'Enter a valid URL.';
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return 'Enter a valid http(s) URL.';
  if (u.username || u.password) return 'Enter a valid URL.';
  const host = u.hostname.toLowerCase();
  if (!host.includes('.') || host.startsWith('.') || host.endsWith('.')) return 'Enter a valid URL.';
  return null;
}

function exchangeIneligibleReason(t: TargetView, ownRank: number | null): string | null {
  if (t.siteType === 'competitor') return 'Direct competitor — excluded';
  const rank = typeof t.metrics['rank'] === 'number' ? t.metrics['rank'] : null;
  if (rank !== null && ownRank !== null && rank - ownRank > MAX_EXCHANGE_RANK_GAP) {
    return `Rank ${Math.round(rank)} vs your Rank ${Math.round(ownRank)} — gap > ${MAX_EXCHANGE_RANK_GAP} for peer swap`;
  }
  return null;
}

export default function TargetsPageRoute({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const router = useRouter();
  const { user, loading: authLoading, open } = useAuth();
  const [page, setPage] = useState(1);
  const [data, setData] = useState<TargetsPage | null>(null);
  const [analysis, setAnalysis] = useState<AnalysisView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [walletCurrency, setWalletCurrency] = useState<Currency | null>(null);
  const [triedNext, setTriedNext] = useState(false);
  const [showExcluded, setShowExcluded] = useState(false);
  const [poll, setPoll] = useState(0);
  const [askExchange, setAskExchange] = useState(false);
  const [loadingTopics, setLoadingTopics] = useState(false);

  useEffect(() => setDraft(loadDraft(id)), [id]);
  useEffect(() => {
    if (draft) saveDraft(id, draft);
  }, [id, draft]);

  useEffect(() => {
    if (!user) return;
    getAnalysis(id).then(setAnalysis).catch(() => undefined);
    getWallet().then((w) => setWalletCurrency(w.currency)).catch(() => undefined);
  }, [id, user]);

  useEffect(() => {
    if (!walletCurrency || !draft || draft.currency === walletCurrency) return;
    setDraft((d) => (d ? { ...d, currency: walletCurrency } : d));
  }, [walletCurrency, draft]);

  useEffect(() => {
    if (!user) return;
    let cancelled = false;
    setError(null);
    getTargets(id, page)
      .then((d) => !cancelled && setData(d))
      .catch((e) => !cancelled && setError(e instanceof ApiError ? e.message : 'Could not load the list.'));
    return () => {
      cancelled = true;
    };
  }, [id, page, user, poll]);

  const pending = data?.pending ?? 0;
  useEffect(() => {
    if (pending === 0) return;
    const t = setTimeout(() => setPoll((n) => n + 1), 2000);
    return () => clearTimeout(t);
  }, [pending, poll]);

  const update = useCallback((fn: (d: Draft) => Draft) => setDraft((d) => (d ? fn(d) : d)), []);
  const ownRank = analysis?.ownRank ?? null;
  const isExchange = Boolean(draft?.exchangeOn);
  const isFree = !isExchange && Boolean(draft?.freeOn);
  const isPaid = !isExchange && !isFree;

  const canSelectTarget = useCallback(
    (t: TargetView) => t.siteType !== 'competitor' && t.contactAvailable && (!isExchange || exchangeIneligibleReason(t, ownRank) === null),
    [isExchange, ownRank],
  );

  // Drop any competitor IDs from stale saved drafts so they can never be submitted.
  useEffect(() => {
    if (!data || !draft) return;
    const compIds = data.items.filter((t) => t.siteType === 'competitor' && t.id in draft.selected).map((t) => t.id);
    if (compIds.length === 0) return;
    setDraft((d) => {
      if (!d) return d;
      const selected = { ...d.selected };
      for (const cid of compIds) delete selected[cid];
      return { ...d, selected };
    });
  }, [data, draft]);

  const toggle = (t: TargetView) =>
    update((d) => {
      const selected = { ...d.selected };
      if (t.id in selected) delete selected[t.id];
      else if (canSelectTarget(t)) selected[t.id] = '';
      return { ...d, selected };
    });

  const setPrice = (tid: string, value: string) => update((d) => ({ ...d, selected: { ...d.selected, [tid]: value } }));

  const selectable = useMemo(() => (data?.items ?? []).filter(canSelectTarget), [data, canSelectTarget]);
  const { eligibleItems, excludedCompetitors } = useMemo(() => {
    const items = data?.items ?? [];
    const excluded = items.filter((t) => t.siteType === 'competitor');
    const eligible = items
      .filter((t) => t.siteType !== 'competitor')
      .sort((a, b) => {
        const score = (t: TargetView) =>
          (canSelectTarget(t) ? 4 : 0) + (t.acceptsGuestPosts === true ? 2 : 0) + (t.catalog?.acceptsPaid || t.catalog?.acceptsExchange || t.catalog?.acceptsFree ? 1 : 0);
        return score(b) - score(a);
      });
    return { eligibleItems: eligible, excludedCompetitors: excluded };
  }, [data, canSelectTarget]);
  const allOnPage = selectable.length > 0 && selectable.every((t) => draft && t.id in draft.selected);
  const togglePage = () =>
    update((d) => {
      const selected = { ...d.selected };
      for (const t of selectable) {
        if (allOnPage) delete selected[t.id];
        else if (!(t.id in selected)) selected[t.id] = '';
      }
      return { ...d, selected };
    });

  async function fillSuggestedTopics() {
    setLoadingTopics(true);
    try {
      const res = await getTopicIdeas(id);
      if (res.topics.length > 0) {
        update((d) => ({ ...d, pitchTopics: res.topics.slice(0, 3) }));
      }
    } catch {
      /* user can still type topics manually */
    }
    setLoadingTopics(false);
  }

  const count = draft ? Object.keys(draft.selected).length : 0;
  const priceErrors = isPaid && draft ? Object.values(draft.selected).filter((p) => priceError(p)).length : 0;
  const noBudgetCount = isPaid && draft ? Object.values(draft.selected).filter((p) => p.trim() === '').length : 0;
  const exchangeUrls = draft?.exchangeUrls ?? [];
  const exchangeErrors = isExchange ? exchangeUrls.filter((u) => httpUrlError(u)).length : 0;
  const exchangeEmpty = isExchange && exchangeUrls.every((u) => !u.trim());

  const pitchTopics = draft?.pitchTopics ?? [];
  const validTopics = pitchTopics.map((t) => t.trim()).filter((t) => t.length >= 6);
  const freeTopicsEmpty = isFree && validTopics.length === 0;
  const sampleUrls = draft?.sampleUrls ?? [];
  const sampleErrors = isFree ? sampleUrls.filter((u) => httpUrlError(u)).length : 0;

  const blocked = count === 0 || priceErrors > 0 || exchangeErrors > 0 || exchangeEmpty || freeTopicsEmpty || sampleErrors > 0;

  function next() {
    setTriedNext(true);
    if (blocked) return;
    router.push(`/analyse/${id}/review`);
  }

  if (authLoading) return <div className="col"><section className="card glass"><p className="sub">Loading…</p></section></div>;
  if (!user) {
    return (
      <div className="col">
        <section className="card glass center-msg">
          <div className="big-ico"><Alert width={26} height={26} /></div>
          <h2>Log in to see your list</h2>
          <p className="sub">Your full list is available to the account that ran the analysis.</p>
          <div className="row"><button className="btn btn-primary btn-lg" onClick={() => open('login')}>Log in</button></div>
        </section>
      </div>
    );
  }
  if (error) {
    return (
      <div className="col">
        <section className="card glass center-msg">
          <div className="big-ico"><Alert width={26} height={26} /></div>
          <h2>We couldn&apos;t load this list</h2>
          <p className="sub">{error}</p>
          <div className="row"><Link href={`/analyse/${id}`} className="btn btn-primary btn-lg">Back to results</Link></div>
        </section>
      </div>
    );
  }

  function renderTargetRow(t: TargetView) {
    const isCompetitor = t.siteType === 'competitor';
    const on = Boolean(!isCompetitor && draft && t.id in draft.selected);
    const text = draft?.selected[t.id] ?? '';
    const pErr = on && isPaid ? priceError(text) : null;
    const swapReason = !isCompetitor && isExchange ? exchangeIneligibleReason(t, ownRank) : null;
    const disabled = (!t.contactAvailable || swapReason !== null) && !on;
    return (
      <article key={t.id} className={`target sel glass ${on ? 'picked' : ''}`}>
        {isCompetitor ? (
          <span className="chip muted" style={{ flex: 'none' }} aria-label={`${t.domain} excluded: direct competitor`}>
            Direct competitor — excluded
          </span>
        ) : (
          <label className="check" aria-label={`Include ${t.domain}`}>
            <input type="checkbox" checked={on} disabled={disabled} onChange={() => toggle(t)} />
          </label>
        )}
        <div className="t-body">
          <div className="t-domain">{t.domain}</div>
          <div className="t-title" title={t.title}>{t.title}</div>
          <TargetInsights target={t} limit={3} showIndustries={false} />
          <div className="t-meta">
            <span className={`chip ${t.siteType === 'listicle' ? 'accent' : ''}`}>
              {SITE_TYPE_LABELS[t.siteType] ?? 'Blog'}
            </span>
            {typeof t.metrics['rank'] === 'number' && <span className="chip">Rank {Math.round(t.metrics['rank'])}</span>}
            {typeof t.metrics['keywordsAbove'] === 'number' && <span className="chip accent">{t.metrics['keywordsAbove']} keywords above you</span>}
            <span className={`chip ${t.contactAvailable ? 'ok' : ''}`}>
              <span className="dot" />
              {formatContactLabel(t)}
            </span>
            {t.catalog?.acceptsPaid && t.catalog.paidPriceMinor !== null && (
              <span className="chip accent">
                Instant quote {t.catalog.currency === 'USD' ? '$' : '₹'}{Math.round(t.catalog.paidPriceMinor / 100)}
              </span>
            )}
            {t.catalog?.acceptsExchange && <span className="chip accent">Swap-friendly</span>}
            {t.catalog?.acceptsFree && <span className="chip accent">Open to pitches</span>}
          </div>
          {!isCompetitor && !t.contactAvailable && t.contactStatus !== 'pending' && <div className="hint">Can&apos;t select: no contact email found.</div>}
          {swapReason && <div className="hint error">{swapReason}</div>}
        </div>
        {on && isPaid && (
          <label className="price">
            <span className="sr-only">Your budget for {t.domain}</span>
            <span className="cur">{draft?.currency === 'USD' ? '$' : '₹'}</span>
            <input
              inputMode="decimal"
              placeholder="Max budget (optional)"
              value={text}
              aria-invalid={pErr ? true : undefined}
              onChange={(e) => setPrice(t.id, e.target.value)}
            />
            {pErr && <span className="hint error">{pErr}</span>}
          </label>
        )}
      </article>
    );
  }

  return (
    <div className="col wide">
      <Link href={`/analyse/${id}`} className="back-link">← Results</Link>
      <h1 className="res-title">Choose sites to <span className="grad-text">reach out to</span></h1>
      <p className="res-sub">
        Select the sites you want a link from. Set a max budget for paid placements, propose a peer link exchange, or pitch a free editorial guest article.
      </p>

      <CheckedKeywordsBar keywords={analysis?.checkedKeywords} ownRanked={analysis?.ownKeywordsRanked} />

      <div className="sel-toolbar glass">
        <label className="check">
          <input type="checkbox" checked={allOnPage} onChange={togglePage} disabled={selectable.length === 0} />
          <span>Select all on this page</span>
          {pending > 0 && <span className="muted"> · finding contacts for {pending} more…</span>}
          {isExchange && ownRank !== null && <span className="muted"> · your site Rank {Math.round(ownRank)}</span>}
        </label>
        {isPaid && (
          walletCurrency ? (
            <span className="chip" aria-label="Currency">{walletCurrency === 'USD' ? '$ USD' : '₹ INR'}</span>
          ) : (
            <div className="seg" role="group" aria-label="Currency">
              {(['INR', 'USD'] as Currency[]).map((c) => (
                <button
                  key={c}
                  type="button"
                  className={draft?.currency === c ? 'on' : ''}
                  aria-pressed={draft?.currency === c}
                  onClick={() => update((d) => ({ ...d, currency: c }))}
                >
                  {c === 'INR' ? '₹ INR' : '$ USD'}
                </button>
              ))}
            </div>
          )
        )}
      </div>

      {!data ? (
        <div className="targets">{[0, 1, 2, 3].map((i) => <div key={i} className="skel glass" />)}</div>
      ) : (
        <>
          {eligibleItems.length === 0 && excludedCompetitors.length > 0 ? (
            <section className="card glass" style={{ marginBottom: 14 }}>
              <p className="sub" style={{ margin: 0 }}>
                All sites on this page were excluded as direct competitors. Try the next page or run a fresh analysis for editorial blogs and publications.
              </p>
            </section>
          ) : (
            <div className="targets">{eligibleItems.map(renderTargetRow)}</div>
          )}

          {excludedCompetitors.length > 0 && (
            <div style={{ marginTop: 14 }}>
              <button
                type="button"
                className="btn btn-ghost"
                aria-expanded={showExcluded}
                onClick={() => setShowExcluded((v) => !v)}
              >
                {showExcluded ? 'Hide' : 'Show'} excluded competitors ({excludedCompetitors.length})
              </button>
              {showExcluded && (
                <div className="targets" style={{ marginTop: 10 }}>
                  {excludedCompetitors.map(renderTargetRow)}
                </div>
              )}
            </div>
          )}
        </>
      )}

      {data && data.totalPages > 1 && (
        <nav className="pager" aria-label="Pages">
          <button className="btn btn-ghost" disabled={page <= 1} onClick={() => setPage((p) => p - 1)}>← Previous</button>
          <span>Page {data.page} of {data.totalPages}</span>
          <button className="btn btn-ghost" disabled={page >= data.totalPages} onClick={() => setPage((p) => p + 1)}>Next →</button>
        </nav>
      )}

      {data && (data.lockedCount ?? 0) > 0 && (!data.totalPages || page >= data.totalPages) && (
        <UpgradeCard locked={data.lockedCount ?? 0} shown={data.total} />
      )}

      <section className="card glass exchange">
        <label className="check">
          <input
            type="checkbox"
            checked={isExchange}
            onChange={(e) => (e.target.checked ? setAskExchange(true) : update((d) => ({ ...d, exchangeOn: false })))}
          />
          <span><strong>Open to link exchange</strong> <span className="muted">(peer swap, no fee)</span></span>
        </label>
        {isExchange && (
          <div className="ex-fields">
            <p className="sub" style={{ margin: '8px 0 12px' }}>
              Offer up to {MAX_EXCHANGE_URLS} pages from your site in return. Direct competitors and sites far above your Rank are excluded automatically.
            </p>
            {exchangeUrls.map((u, i) => {
              const e = httpUrlError(u);
              return (
                <label className="field" key={i}>
                  <span className="sr-only">Exchange link {i + 1}</span>
                  <input
                    placeholder="https://yoursite.com/page"
                    value={u}
                    onChange={(ev) => update((d) => ({ ...d, exchangeUrls: d.exchangeUrls.map((x, j) => (j === i ? ev.target.value : x)) }))}
                  />
                  {e && <span className="hint error">{e}</span>}
                </label>
              );
            })}
            {exchangeUrls.length < MAX_EXCHANGE_URLS && (
              <button type="button" className="btn btn-ghost" onClick={() => update((d) => ({ ...d, exchangeUrls: [...d.exchangeUrls, ''] }))}>
                + Add another link
              </button>
            )}
          </div>
        )}
      </section>

      <section className="card glass exchange" style={{ marginTop: 14 }}>
        <label className="check">
          <input
            type="checkbox"
            checked={isFree}
            onChange={(e) => {
              const checked = e.target.checked;
              update((d) => ({ ...d, freeOn: checked, ...(checked ? { exchangeOn: false } : {}) }));
              if (checked && draft?.pitchTopics.every((t) => !t.trim())) void fillSuggestedTopics();
            }}
          />
          <span><strong>Free editorial guest post</strong> <span className="muted">(pitch original article topics, no $0 price spam)</span></span>
        </label>
        {isFree && (
          <div className="ex-fields">
            <div className="row" style={{ justifyContent: 'space-between', alignItems: 'center', margin: '8px 0 12px' }}>
              <p className="sub" style={{ margin: 0 }}>
                Propose 1–3 practical article headlines tailored to these publications, plus an optional writing sample URL.
              </p>
              <button type="button" className="btn btn-ghost" disabled={loadingTopics} onClick={() => void fillSuggestedTopics()}>
                {loadingTopics ? 'Generating…' : 'Suggest topic ideas'}
              </button>
            </div>
            {pitchTopics.map((topic, i) => (
              <label className="field" key={`topic-${i}`}>
                <span className="sr-only">Proposed topic {i + 1}</span>
                <input
                  placeholder={`Proposed article headline ${i + 1} (min 6 characters)`}
                  value={topic}
                  maxLength={160}
                  onChange={(ev) => update((d) => ({ ...d, pitchTopics: d.pitchTopics.map((x, j) => (j === i ? ev.target.value : x)) }))}
                />
              </label>
            ))}
            {pitchTopics.length < 3 && (
              <button type="button" className="btn btn-ghost" onClick={() => update((d) => ({ ...d, pitchTopics: [...d.pitchTopics, ''] }))}>
                + Add another topic
              </button>
            )}
            <p className="sub" style={{ margin: '14px 0 8px' }}>Optional writing sample URL:</p>
            {sampleUrls.map((u, i) => {
              const e = httpUrlError(u);
              return (
                <label className="field" key={`sample-${i}`}>
                  <span className="sr-only">Writing sample URL {i + 1}</span>
                  <input
                    placeholder="https://yoursite.com/blog/sample-article"
                    value={u}
                    onChange={(ev) => update((d) => ({ ...d, sampleUrls: d.sampleUrls.map((x, j) => (j === i ? ev.target.value : x)) }))}
                  />
                  {e && <span className="hint error">{e}</span>}
                </label>
              );
            })}
            {sampleUrls.length < MAX_SAMPLE_URLS && (
              <button type="button" className="btn btn-ghost" onClick={() => update((d) => ({ ...d, sampleUrls: [...d.sampleUrls, ''] }))}>
                + Add another sample
              </button>
            )}
          </div>
        )}
      </section>

      {askExchange && (
        <ConfirmDialog
          title="Offer a link exchange?"
          confirmLabel="Yes, offer exchange"
          onCancel={() => setAskExchange(false)}
          onConfirm={() => {
            setAskExchange(false);
            update((d) => ({ ...d, exchangeOn: true, freeOn: false }));
          }}
        >
          <p>A link exchange means you also link to the site owner from one of your own pages, in return for their link to you. No money moves for exchange orders.</p>
          <p>You choose which of your pages to offer (up to {MAX_EXCHANGE_URLS}). Direct competitors and sites far above your Rank are filtered so your proposal stays credible.</p>
        </ConfirmDialog>
      )}

      <div className="sticky-bar glass">
        <div>
          <strong>{count}</strong> selected
          {data && <span className="muted"> of {data.selectable} with contacts</span>}
          {triedNext && count === 0 && <div className="hint error">Select at least one site.</div>}
          {triedNext && priceErrors > 0 && <div className="hint error">Fix the highlighted prices.</div>}
          {isPaid && count > 0 && noBudgetCount > 0 && priceErrors === 0 && (
            <div className="hint">{noBudgetCount} selected {noBudgetCount === 1 ? 'site has' : 'sites have'} no max budget. The site owner will quote their own price, and nothing is charged until you approve it.</div>
          )}
          {triedNext && (exchangeErrors > 0 || exchangeEmpty) && <div className="hint error">Check your link exchange URLs.</div>}
          {triedNext && freeTopicsEmpty && <div className="hint error">Add at least one editorial topic headline (6+ characters).</div>}
          {triedNext && sampleErrors > 0 && <div className="hint error">Writing sample URLs must be valid URLs.</div>}
        </div>
        <button className="btn btn-primary btn-lg" onClick={next} aria-disabled={blocked && triedNext}>Next</button>
      </div>
    </div>
  );
}

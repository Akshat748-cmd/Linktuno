'use client';

import { parsePriceToMinor, type Currency } from '@linktuno/core';
import type { DomainView, TargetsPage, TargetView } from '@linktuno/shared-types';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { use, useCallback, useEffect, useMemo, useState } from 'react';
import { useAuth } from '../../../../components/AuthModal';
import { TargetInsights } from '../../../../components/TargetInsights';
import { Alert } from '../../../../components/Icons';
import { ApiError, getTargets, listDomains } from '../../../../lib/api';
import { ConfirmDialog } from '../../../../components/ConfirmDialog';
import { loadDraft, saveDraft, type Draft } from '../../../../lib/draft';

const MAX_EXCHANGE_URLS = 3;

function priceError(text: string): string | null {
  if (text.trim() === '') return null;
  const r = parsePriceToMinor(text);
  if (r.ok) return null;
  return r.reason === 'OUT_OF_RANGE' ? 'Between 0 and 1,000,000.' : 'Use a number with up to 2 decimals.';
}

/** An exchange link must be http(s) and live on one of the user's verified domains. */
function exchangeUrlError(value: string, verified: string[]): string | null {
  const v = value.trim();
  if (!v) return null;
  let u: URL;
  try {
    u = new URL(/^https?:\/\//i.test(v) ? v : `https://${v}`);
  } catch {
    return 'Enter a valid URL.';
  }
  const host = u.hostname.toLowerCase().replace(/^www\./, '');
  // No verified domain yet: the next screen walks you through verifying one, so only the format is checked here.
  if (verified.length === 0) return null;
  if (!verified.some((d) => host === d || host.endsWith(`.${d}`))) return 'Must be on one of your verified domains.';
  return null;
}

export default function TargetsPageRoute({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const router = useRouter();
  const { user, loading: authLoading, open } = useAuth();
  const [page, setPage] = useState(1);
  const [data, setData] = useState<TargetsPage | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [domains, setDomains] = useState<DomainView[]>([]);
  const [triedNext, setTriedNext] = useState(false);
  const [poll, setPoll] = useState(0);
  const [askExchange, setAskExchange] = useState(false);

  useEffect(() => setDraft(loadDraft(id)), [id]);
  useEffect(() => {
    if (draft) saveDraft(id, draft);
  }, [id, draft]);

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

  // Contacts are looked up in the background after claiming: refresh until none are pending.
  const pending = data?.pending ?? 0;
  useEffect(() => {
    if (pending === 0) return;
    const t = setTimeout(() => setPoll((n) => n + 1), 2000);
    return () => clearTimeout(t);
  }, [pending, poll]);

  useEffect(() => {
    if (user) listDomains().then((r) => setDomains(r.domains)).catch(() => undefined);
  }, [user]);

  const update = useCallback((fn: (d: Draft) => Draft) => setDraft((d) => (d ? fn(d) : d)), []);

  const toggle = (t: TargetView) =>
    update((d) => {
      const selected = { ...d.selected };
      if (t.id in selected) delete selected[t.id];
      else selected[t.id] = '';
      return { ...d, selected };
    });

  const setPrice = (tid: string, value: string) => update((d) => ({ ...d, selected: { ...d.selected, [tid]: value } }));

  const selectable = data?.items.filter((t) => t.contactAvailable) ?? [];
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

  const verifiedDomains = useMemo(() => domains.filter((d) => d.verified).map((d) => d.domain), [domains]);
  const count = draft ? Object.keys(draft.selected).length : 0;
  const priceErrors = draft ? Object.values(draft.selected).filter((p) => priceError(p)).length : 0;
  const exchangeUrls = draft?.exchangeUrls ?? [];
  const exchangeErrors = draft?.exchangeOn ? exchangeUrls.filter((u) => exchangeUrlError(u, verifiedDomains)).length : 0;
  const exchangeEmpty = Boolean(draft?.exchangeOn) && exchangeUrls.every((u) => !u.trim());
  const blocked = count === 0 || priceErrors > 0 || exchangeErrors > 0 || exchangeEmpty;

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

  return (
    <div className="col wide">
      <Link href={`/analyse/${id}`} className="back-link">← Results</Link>
      <h1 className="res-title">Choose sites to <span className="grad-text">reach out to</span></h1>
      <p className="res-sub">
        Select the sites you want a link from. Optionally set the most you would pay for each: the site owner names the real price, and you approve it before any money moves.
      </p>

      <div className="sel-toolbar glass">
        <label className="check">
          <input type="checkbox" checked={allOnPage} onChange={togglePage} disabled={selectable.length === 0} />
          <span>Select all on this page</span>
          {pending > 0 && <span className="muted"> · finding contacts for {pending} more…</span>}
        </label>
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
      </div>

      {!data ? (
        <div className="targets">{[0, 1, 2, 3].map((i) => <div key={i} className="skel glass" />)}</div>
      ) : (
        <div className="targets">
          {data.items.map((t) => {
            const on = Boolean(draft && t.id in draft.selected);
            const text = draft?.selected[t.id] ?? '';
            const pErr = on ? priceError(text) : null;
            return (
              <article key={t.id} className={`target sel glass ${on ? 'picked' : ''}`}>
                <label className="check" aria-label={`Include ${t.domain}`}>
                  <input type="checkbox" checked={on} disabled={!t.contactAvailable} onChange={() => toggle(t)} />
                </label>
                <div className="t-body">
                  <div className="t-domain">{t.domain}</div>
                  <div className="t-title" title={t.title}>{t.title}</div>
                  <TargetInsights target={t} limit={3} />
                  <div className="t-meta">
                    <span className="chip">{t.categoryLabel}</span>
                    {typeof t.metrics['rank'] === 'number' && <span className="chip">Rank {Math.round(t.metrics['rank'])}</span>}
                    {typeof t.metrics['keywordsAbove'] === 'number' && <span className="chip accent">{t.metrics['keywordsAbove']} keywords above you</span>}
                    <span className={`chip ${t.contactAvailable ? 'ok' : ''}`}>
                      <span className="dot" />
                      {t.contactStatus === 'pending' ? 'Finding contact…' : t.contactAvailable ? 'Contact available' : 'No contact found'}
                    </span>
                    {t.acceptsGuestPosts === true && <span className="chip accent">Accepts guest posts</span>}
                  </div>
                  {!t.contactAvailable && t.contactStatus !== 'pending' && <div className="hint">Can&apos;t select: no contact email found.</div>}
                </div>
                {on && (
                  <label className="price">
                    <span className="sr-only">Your budget for {t.domain}</span>
                    <span className="cur">{draft?.currency === 'USD' ? '$' : '₹'}</span>
                    <input
                      inputMode="decimal"
                      placeholder="Max budget"
                      value={text}
                      aria-invalid={pErr ? true : undefined}
                      onChange={(e) => setPrice(t.id, e.target.value)}
                    />
                    {pErr && <span className="hint error">{pErr}</span>}
                  </label>
                )}
              </article>
            );
          })}
        </div>
      )}

      {data && data.totalPages > 1 && (
        <nav className="pager" aria-label="Pages">
          <button className="btn btn-ghost" disabled={page <= 1} onClick={() => setPage((p) => p - 1)}>← Previous</button>
          <span>Page {data.page} of {data.totalPages}</span>
          <button className="btn btn-ghost" disabled={page >= data.totalPages} onClick={() => setPage((p) => p + 1)}>Next →</button>
        </nav>
      )}

      <section className="card glass exchange">
        <label className="check">
          <input
            type="checkbox"
            checked={Boolean(draft?.exchangeOn)}
            onChange={(e) => (e.target.checked ? setAskExchange(true) : update((d) => ({ ...d, exchangeOn: false })))}
          />
          <span><strong>Open to link exchange</strong> <span className="muted">(optional)</span></span>
        </label>
        {draft?.exchangeOn && (
          <div className="ex-fields">
            <p className="sub" style={{ margin: '8px 0 12px' }}>
              Offer up to {MAX_EXCHANGE_URLS} pages from your site in return. They must be on a verified domain.
            </p>
            {verifiedDomains.length === 0 && (
              <div className="hint error">You have no verified domain yet. You&apos;ll verify one on the next screen, before anything is sent.</div>
            )}
            {exchangeUrls.map((u, i) => {
              const e = exchangeUrlError(u, verifiedDomains);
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

      {askExchange && (
        <ConfirmDialog
          title="Offer a link exchange?"
          confirmLabel="Yes, offer exchange"
          onCancel={() => setAskExchange(false)}
          onConfirm={() => {
            setAskExchange(false);
            update((d) => ({ ...d, exchangeOn: true }));
          }}
        >
          <p>A link exchange means you also link to the site owner from one of your own pages, in return for their link to you. No money moves for exchange orders.</p>
          <p>You choose which of your verified pages to offer (up to {MAX_EXCHANGE_URLS}). Nothing is sent until you confirm on the next screen.</p>
        </ConfirmDialog>
      )}

      <div className="sticky-bar glass">
        <div>
          <strong>{count}</strong> selected
          {data && <span className="muted"> of {data.selectable} with contacts</span>}
          {triedNext && count === 0 && <div className="hint error">Select at least one site.</div>}
          {triedNext && priceErrors > 0 && <div className="hint error">Fix the highlighted prices.</div>}
          {triedNext && (exchangeErrors > 0 || exchangeEmpty) && <div className="hint error">Check your link exchange URLs.</div>}
        </div>
        <button className="btn btn-primary btn-lg" onClick={next} aria-disabled={blocked && triedNext}>Next</button>
      </div>
    </div>
  );
}

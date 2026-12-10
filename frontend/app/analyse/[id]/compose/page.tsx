'use client';

import {
  categoryLabel,
  DEFAULT_TEMPLATE,
  effectivePriceMinor,
  exchangeLinksText,
  formatPrice,
  MERGE_FIELDS,
  parsePriceToMinor,
  renderEmail,
  validateTemplate,
  BODY_MAX,
  SUBJECT_MAX,
} from '@linktuno/core';
import type { AnalysisView, CreateCampaignResponse, DomainView, ProfileView, TargetView } from '@linktuno/shared-types';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { use, useEffect, useMemo, useRef, useState } from 'react';
import { useAuth } from '../../../../components/AuthModal';
import { Alert } from '../../../../components/Icons';
import { SendReadiness } from '../../../../components/SendReadiness';
import { ApiError, createCampaign, getAnalysis, getProfile, getTargets, listDomains, sendCampaign } from '../../../../lib/api';
import { loadDraft, saveDraft, type Draft } from '../../../../lib/draft';

async function loadAllTargets(id: string): Promise<TargetView[]> {
  const first = await getTargets(id, 1);
  const rest = await Promise.all(Array.from({ length: first.totalPages - 1 }, (_, i) => getTargets(id, i + 2)));
  return [first, ...rest].flatMap((p) => p.items);
}

export default function ComposePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const { user, loading: authLoading, open } = useAuth();
  const [draft, setDraft] = useState<Draft | null>(null);
  const [targets, setTargets] = useState<TargetView[] | null>(null);
  const [analysis, setAnalysis] = useState<AnalysisView | null>(null);
  const [profile, setProfile] = useState<ProfileView | null>(null);
  const [domain, setDomain] = useState<DomainView | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [created, setCreated] = useState<CreateCampaignResponse | null>(null);
  const bodyRef = useRef<HTMLTextAreaElement>(null);
  const router = useRouter();
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);

  useEffect(() => setDraft(loadDraft(id)), [id]);
  useEffect(() => {
    if (draft) saveDraft(id, draft);
  }, [id, draft]);

  useEffect(() => {
    if (!user) return;
    let cancelled = false;
    Promise.all([loadAllTargets(id), getAnalysis(id), getProfile(), listDomains()])
      .then(([t, a, p, d]) => {
        if (cancelled) return;
        setTargets(t);
        setAnalysis(a);
        setProfile(p);
        setDomain(d.domains.find((x) => x.domain === a.analysedDomain) ?? null);
      })
      .catch((e) => !cancelled && setLoadError(e instanceof ApiError ? e.message : 'Could not load this page.'));
    return () => {
      cancelled = true;
    };
  }, [id, user]);

  const subject = draft?.subject ?? DEFAULT_TEMPLATE.subject;
  const body = draft?.body ?? DEFAULT_TEMPLATE.body;
  const set = (patch: Partial<Draft>) => setDraft((d) => (d ? { ...d, ...patch } : d));

  const selected = useMemo(
    () => (targets && draft ? targets.filter((t) => t.id in draft.selected) : []),
    [targets, draft],
  );
  const categories = useMemo(() => [...new Set(selected.map((t) => t.category))], [selected]);
  const defaults = draft?.categoryDefaults ?? {};

  /** Price per selected target in minor units, or null when still missing/invalid. */
  const priced = useMemo(() => {
    const defMinor: Record<string, number | undefined> = {};
    for (const [c, v] of Object.entries(defaults)) {
      const p = v.trim() === '' ? null : parsePriceToMinor(v);
      if (p?.ok) defMinor[c] = p.minor;
    }
    return selected.map((t) => {
      const text = draft?.selected[t.id] ?? '';
      const own = text.trim() === '' ? null : parsePriceToMinor(text);
      return {
        target: t,
        minor: effectivePriceMinor({ targetPriceMinor: own?.ok ? own.minor : null, category: t.category, categoryDefaultsMinor: defMinor }),
        invalid: own !== null && !own.ok,
      };
    });
  }, [selected, defaults, draft]);

  const missing = priced.filter((p) => p.minor === null || p.invalid);
  const templateErrors = validateTemplate({ subject, body });
  const ready = Boolean(profile?.emailVerified && profile.profileComplete && domain?.verified);
  const exchangeUrls = (draft?.exchangeUrls ?? []).filter((u) => u.trim());

  const preview = useMemo(() => {
    const first = priced.find((p) => p.minor !== null);
    if (!first || !analysis || templateErrors.length > 0) return null;
    try {
      return renderEmail({
        template: { subject, body },
        values: {
          target_domain: first.target.domain,
          user_site: `https://${analysis.analysedDomain}`,
          price: ((first.minor ?? 0) / 100).toFixed(2),
          currency: draft?.currency ?? 'INR',
          exchange_links: exchangeLinksText(Boolean(draft?.exchangeOn), exchangeUrls),
          sender_name: profile?.senderName ?? 'Your name',
        },
        footer: {
          senderName: profile?.senderName ?? 'Your name',
          senderAddress: profile?.senderAddress ?? 'Your postal address',
          targetDomain: first.target.domain,
          unsubscribeUrl: `${window.location.origin}/u/…`,
        },
      });
    } catch {
      return null;
    }
  }, [priced, analysis, subject, body, templateErrors.length, draft?.currency, draft?.exchangeOn, exchangeUrls, profile]);

  function insertField(field: string) {
    const el = bodyRef.current;
    const token = `{{${field}}}`;
    if (!el) return set({ body: `${body}${token}` });
    const start = el.selectionStart ?? body.length;
    const end = el.selectionEnd ?? start;
    set({ body: body.slice(0, start) + token + body.slice(end) });
    requestAnimationFrame(() => {
      el.focus();
      el.setSelectionRange(start + token.length, start + token.length);
    });
  }

  async function confirmSend() {
    if (!created || sending) return;
    setSending(true);
    setSendError(null);
    try {
      await sendCampaign(created.campaign.id);
      router.push(`/campaigns/${created.campaign.id}`);
    } catch (e) {
      setSendError(e instanceof ApiError ? e.message : 'Could not send. Please try again.');
      setSending(false);
    }
  }

  async function review() {
    if (!draft || submitting) return;
    setSubmitting(true);
    setSubmitError(null);
    try {
      const res = await createCampaign({
        analysisId: id,
        currency: draft.currency,
        targets: Object.entries(draft.selected).map(([targetId, price]) => ({ targetId, price: price.trim() === '' ? null : price })),
        categoryDefaults: Object.fromEntries(Object.entries(defaults).filter(([c, v]) => v.trim() !== '' && categories.includes(c))),
        subject,
        body,
        linkExchange: { enabled: draft.exchangeOn, urls: draft.exchangeUrls },
      });
      setCreated(res);
    } catch (e) {
      setSubmitError(e instanceof ApiError ? e.message : 'Could not create the campaign.');
    }
    setSubmitting(false);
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
  if (loadError) {
    return (
      <div className="col"><section className="card glass center-msg">
        <div className="big-ico"><Alert width={26} height={26} /></div>
        <h2>We couldn&apos;t load this page</h2><p className="sub">{loadError}</p>
        <div className="row"><Link href={`/analyse/${id}`} className="btn btn-primary btn-lg">Back to results</Link></div>
      </section></div>
    );
  }
  if (!targets || !draft || !profile || !analysis) {
    return <div className="col"><div className="targets">{[0, 1, 2].map((i) => <div key={i} className="skel glass" />)}</div></div>;
  }
  if (selected.length === 0) {
    return (
      <div className="col"><section className="card glass center-msg">
        <h2>No sites selected</h2><p className="sub">Choose the sites you want to reach out to first.</p>
        <div className="row"><Link href={`/analyse/${id}/targets`} className="btn btn-primary btn-lg">Choose sites</Link></div>
      </section></div>
    );
  }

  const canReview = ready && missing.length === 0 && templateErrors.length === 0 && !submitting;

  return (
    <div className="col wide">
      <Link href={`/analyse/${id}/targets`} className="back-link">← Choose sites</Link>
      <h1 className="res-title">Write your <span className="grad-text">message</span></h1>
      <p className="res-sub">One message goes to {selected.length} site{selected.length === 1 ? '' : 's'}, personalised for each.</p>

      <SendReadiness profile={profile} analysedDomain={analysis.analysedDomain} domain={domain} onProfile={setProfile} onDomain={setDomain} />

      <section className="card glass">
        <h2>Prices</h2>
        <p className="sub">Set a default per category. Individual prices from the previous step win.</p>
        {categories.map((c) => {
          const text = defaults[c] ?? '';
          const bad = text.trim() !== '' && !parsePriceToMinor(text).ok;
          const lacking = priced.filter((p) => p.target.category === c && (p.minor === null || p.invalid)).length;
          return (
            <div key={c} className="cat-row">
              <span>{categoryLabel(c)} <span className="muted">· {selected.filter((t) => t.category === c).length} sites</span></span>
              <label className="price">
                <span className="cur">{draft.currency === 'USD' ? '$' : '₹'}</span>
                <input inputMode="decimal" placeholder="Default" aria-label={`Default price for ${categoryLabel(c)}`} aria-invalid={bad || undefined}
                  value={text} onChange={(e) => set({ categoryDefaults: { ...defaults, [c]: e.target.value } })} />
              </label>
              {lacking > 0 && <span className="hint error">{lacking} without a price</span>}
            </div>
          );
        })}
      </section>

      <section className="card glass">
        <h2>Message</h2>
        <label className="field">
          <span className="muted">Subject <span>({subject.length}/{SUBJECT_MAX})</span></span>
          <input value={subject} onChange={(e) => set({ subject: e.target.value })} />
        </label>
        <label className="field">
          <span className="muted">Body <span>({body.length}/{BODY_MAX})</span></span>
          <textarea ref={bodyRef} rows={11} value={body} onChange={(e) => set({ body: e.target.value })} />
        </label>
        <div className="chips-row" aria-label="Insert merge field">
          {MERGE_FIELDS.map((f) => (
            <button key={f} type="button" className="chip" onClick={() => insertField(f)}>{`{{${f}}}`}</button>
          ))}
          <button type="button" className="chip" onClick={() => set({ subject: DEFAULT_TEMPLATE.subject, body: DEFAULT_TEMPLATE.body })}>Reset</button>
        </div>
        {templateErrors.map((e) => <div key={e} className="hint error">{e}</div>)}
      </section>

      <section className="card glass">
        <h2>Preview</h2>
        <p className="sub">Plain text, exactly as sent. The footer is fixed and can&apos;t be edited.</p>
        {preview ? (
          <pre className="preview"><strong>Subject: {preview.subject}</strong>{'\n\n'}{preview.text}</pre>
        ) : (
          <p className="muted">Fix the issues above to see a preview.</p>
        )}
      </section>

      <div className="sticky-bar glass">
        <div>
          <strong>{selected.length}</strong> site{selected.length === 1 ? '' : 's'}
          {submitError && <div className="hint error">{submitError}</div>}
          {!ready && <div className="hint">Complete the checks above to continue.</div>}
          {ready && missing.length > 0 && <div className="hint error">{missing.length} site{missing.length === 1 ? ' has' : 's have'} no valid price.</div>}
        </div>
        <button className="btn btn-primary btn-lg" disabled={!canReview} onClick={() => void review()}>{submitting ? 'Checking…' : 'Review & send'}</button>
      </div>

      {created && (
        <div className="scrim" role="presentation">
          <div className="modal glass" role="dialog" aria-modal="true" aria-labelledby="confirm-title">
            <h3 id="confirm-title">Ready to send?</h3>
            <dl className="confirm">
              <dt>Emails</dt><dd>{created.campaign.counts['queued'] ?? 0}{created.duplicates > 0 ? ` (${created.duplicates} duplicate address skipped)` : ''}</dd>
              <dt>Total offered</dt><dd>{formatPrice(created.campaign.totalOfferedMinor, created.campaign.currency)}</dd>
              <dt>Left today</dt><dd>{created.quota.remaining} of {created.quota.cap}</dd>
            </dl>
            <p className="muted">Each email is plain text with an unsubscribe link, sent from our platform with your email as Reply-To.</p>
            {sendError && <div className="hint error" role="alert">{sendError}</div>}
            <div className="row">
              <button className="btn btn-ghost" disabled={sending} onClick={() => { setCreated(null); setSendError(null); }}>Back to edit</button>
              <button className="btn btn-primary" disabled={sending || (created.campaign.counts['queued'] ?? 0) === 0} onClick={() => void confirmSend()}>
                {sending ? 'Sending…' : 'Send emails'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

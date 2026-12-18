'use client';

import { use, useEffect, useState, type FormEvent } from 'react';
import { Alert, Check, Lock } from '../../../../components/Icons';
import {
  ApiError,
  getPublisherReplyCard,
  savePublisherPayout,
  submitPublisherReplyCard,
  type PublisherReplyCardView,
} from '../../../../lib/api';

const ESCROW_FUNDED_STATUSES = new Set(['held', 'published', 'verified', 'released']);

function PayoutCard({ orderId, sig, onFile }: { orderId: string; sig: string; onFile: boolean }) {
  const [saved, setSaved] = useState(onFile);
  const [method, setMethod] = useState<'paypal' | 'bank'>('paypal');
  const [f, setF] = useState({ accountHolder: '', bankName: '', accountNumber: '', routingCode: '', country: '', paypalEmail: '', pan: '', gstin: '' });
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF((p) => ({ ...p, [k]: e.target.value }));

  async function save(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setErr(null);
    const tax =
      method === 'bank'
        ? {
            ...(f.pan.trim() ? { pan: f.pan.trim().toUpperCase() } : {}),
            ...(f.gstin.trim() ? { gstin: f.gstin.trim().toUpperCase() } : {}),
          }
        : {};
    try {
      await savePublisherPayout(
        orderId,
        sig,
        method === 'bank'
          ? { method, accountHolder: f.accountHolder, bankName: f.bankName, accountNumber: f.accountNumber, routingCode: f.routingCode, country: f.country, ...tax }
          : { method, paypalEmail: f.paypalEmail },
      );
      setSaved(true);
    } catch (x) {
      setErr(x instanceof ApiError ? x.message : 'Could not save your details.');
    }
    setBusy(false);
  }

  if (saved) {
    return (
      <section className="card glass" style={{ marginTop: 16 }}>
        <h2>Payout details</h2>
        <p className="sub">Your payout details are saved. To change them, contact support.</p>
      </section>
    );
  }
  return (
    <section className="card glass" style={{ marginTop: 16 }}>
      <h2>Where should we send your escrow payout?</h2>
      <p className="sub">Funds are locked in escrow. Add your PayPal / Wise email or bank details once — stored encrypted and released after the 7-day link verification cooling period.</p>
      <form onSubmit={save}>
        <div className="seg" role="group" aria-label="Payout method" style={{ marginBottom: 12 }}>
          <button type="button" className={method === 'paypal' ? 'on' : ''} aria-pressed={method === 'paypal'} onClick={() => setMethod('paypal')}>PayPal / Wise</button>
          <button type="button" className={method === 'bank' ? 'on' : ''} aria-pressed={method === 'bank'} onClick={() => setMethod('bank')}>Bank transfer (India / International)</button>
        </div>
        {method === 'paypal' ? (
          <label className="field"><span>PayPal or Wise email</span><input required type="email" placeholder="payouts@yoursite.com" value={f.paypalEmail} onChange={set('paypalEmail')} /></label>
        ) : (
          <>
            <label className="field"><span>Account holder name</span><input required value={f.accountHolder} onChange={set('accountHolder')} /></label>
            <label className="field"><span>Bank name</span><input required value={f.bankName} onChange={set('bankName')} /></label>
            <label className="field"><span>Account number</span><input required inputMode="numeric" value={f.accountNumber} onChange={set('accountNumber')} /></label>
            <label className="field"><span>IFSC or SWIFT/BIC code</span><input required value={f.routingCode} onChange={set('routingCode')} /></label>
            <label className="field"><span>Country</span><input required value={f.country} onChange={set('country')} /></label>
            <label className="field"><span>PAN (optional, India TDS compliance)</span><input maxLength={10} placeholder="ABCDE1234F" value={f.pan} onChange={set('pan')} /></label>
            <label className="field"><span>GSTIN (optional, GST registered publishers)</span><input maxLength={15} placeholder="22ABCDE1234F1Z5" value={f.gstin} onChange={set('gstin')} /></label>
          </>
        )}
        {err && <div className="hint error" role="alert" style={{ margin: '10px 0' }}>{err}</div>}
        <button className="btn btn-primary" disabled={busy}>Save payout details</button>
      </form>
    </section>
  );
}

export default function PublisherReplyPage({ params }: { params: Promise<{ orderId: string; sig: string }> }) {
  const { orderId, sig } = use(params);
  const [card, setCard] = useState<PublisherReplyCardView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [doneMessage, setDoneMessage] = useState<string | null>(null);

  const [price, setPrice] = useState('');
  const [turnaround, setTurnaround] = useState('5');
  const [catalogOptIn, setCatalogOptIn] = useState(false);
  const [alsoExchange, setAlsoExchange] = useState(false);
  const [alsoFree, setAlsoFree] = useState(false);
  const [exchangeWantUrl, setExchangeWantUrl] = useState('');
  const [selectedTopic, setSelectedTopic] = useState('');
  const [notes, setNotes] = useState('');
  const [liveUrl, setLiveUrl] = useState('');

  useEffect(() => {
    let cancelled = false;
    getPublisherReplyCard(orderId, sig)
      .then((res) => {
        if (cancelled) return;
        setCard(res);
        if (res.pitchTopics[0]) setSelectedTopic(res.pitchTopics[0]);
        if (res.liveUrl) setLiveUrl(res.liveUrl);
      })
      .catch((e) => {
        if (!cancelled) setError(e instanceof ApiError ? e.message : 'Could not load this request.');
      });
    return () => {
      cancelled = true;
    };
  }, [orderId, sig]);

  async function send(payload: unknown, successText: string) {
    setBusy(true);
    setError(null);
    try {
      await submitPublisherReplyCard(orderId, sig, payload);
      setDoneMessage(successText);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Could not save your response.');
    }
    setBusy(false);
  }

  function onQuoteSubmit(e: FormEvent) {
    e.preventDefault();
    const num = Number(price);
    if (!Number.isFinite(num) || num < 1) {
      setError('Enter your rate (whole amount >= 1).');
      return;
    }
    const days = turnaround.trim() ? Number(turnaround) : null;
    void send(
      {
        action: 'quote',
        priceMinor: Math.round(num * 100),
        turnaroundDays: days && Number.isFinite(days) ? days : null,
        catalogOptIn,
        alsoAcceptsExchange: catalogOptIn && alsoExchange,
        alsoAcceptsFree: catalogOptIn && alsoFree,
        ...(notes.trim() ? { notes: notes.trim() } : {}),
      },
      catalogOptIn
        ? 'Your quote has been sent and your site has been listed in the Linktuno publisher directory.'
        : 'Your quote has been sent to the buyer.',
    );
  }

  if (error && !card) {
    return (
      <div className="col">
        <section className="card glass center-msg">
          <div className="big-ico"><Alert width={26} height={26} /></div>
          <h2>Reply link unavailable</h2>
          <p className="sub">{error}</p>
        </section>
      </div>
    );
  }

  if (!card) {
    return (
      <div className="col">
        <section className="card glass"><p className="sub">Loading request…</p></section>
      </div>
    );
  }

  const canCollectPayout =
    ESCROW_FUNDED_STATUSES.has(card.status) && card.payoutOnFile !== null && card.payoutOnFile !== undefined;

  if (doneMessage) {
    return (
      <div className="col">
        <section className="card glass center-msg">
          <div className="big-ico"><Check width={26} height={26} /></div>
          <h2>Response recorded</h2>
          <p className="sub">{doneMessage}</p>
        </section>
        {canCollectPayout && <PayoutCard orderId={orderId} sig={sig} onFile={card.payoutOnFile!} />}
      </div>
    );
  }

  const closed = !['matched', 'contacted', 'quoted'].includes(card.status);
  const symbol = card.currency === 'USD' ? '$' : '₹';

  return (
    <div className="col">
      <div className="res-head">
        <span className="chip accent">Publisher deal portal</span>
        <span className="chip">{card.domain}</span>
      </div>
      <h1 className="res-title">
        Collaboration request from <span className="grad-text">{card.customerDomain}</span>
      </h1>
      <p className="res-sub">
        Respond in one click — no account required. Your details are used only for this request unless you explicitly opt in to our directory.
      </p>

      <section
        className="card glass"
        role="note"
        aria-label="Escrow protection notice"
        style={{ marginBottom: 16, display: 'flex', gap: 12, alignItems: 'flex-start', borderColor: 'rgba(16, 185, 129, 0.35)' }}
      >
        <div style={{ color: 'var(--lagoon, #059669)', flexShrink: 0, marginTop: 2 }}>
          <Lock width={20} height={20} />
        </div>
        <div>
          <strong style={{ display: 'block', marginBottom: 4 }}>Protected by Linktuno Escrow (Appic Softwares)</strong>
          <p className="sub" style={{ margin: 0 }}>
            Buyer locks funds upfront before you publish. No bank or payment details are requested until funds are secured in escrow.
          </p>
        </div>
      </section>

      <section className="card glass" style={{ marginBottom: 16 }}>
        <h2>Request details</h2>
        <dl className="kv">
          <dt>Publisher site</dt>
          <dd><strong>{card.domain}</strong></dd>
          <dt>Client website</dt>
          <dd>{card.customerDomain}</dd>
          <dt>Type</dt>
          <dd>
            {card.kind === 'exchange'
              ? 'Peer link exchange'
              : card.kind === 'free'
                ? 'Free editorial guest article'
                : 'Sponsored post / placement'}
          </dd>
          {card.targetUrl && (
            <>
              <dt>Page to link</dt>
              <dd><a href={card.targetUrl} target="_blank" rel="noopener noreferrer">{card.targetUrl}</a></dd>
            </>
          )}
        </dl>
        {(card.anchorText || card.articleBrief) && (
          <div style={{ marginTop: 12 }}>
            {card.anchorText && <p><strong>Requested anchor text:</strong> “{card.anchorText}”</p>}
            {card.articleBrief && (<><strong>Brief from {card.customerDomain}:</strong><p style={{ whiteSpace: 'pre-wrap' }}>{card.articleBrief}</p></>)}
          </div>
        )}
        {card.exchangeUrls.length > 0 && (
          <div style={{ marginTop: 12 }}>
            <strong>Pages offered to link back to {card.domain}:</strong>
            <ul>
              {card.exchangeUrls.map((u) => (
                <li key={u}><a href={u} target="_blank" rel="noopener noreferrer">{u}</a></li>
              ))}
            </ul>
          </div>
        )}
        {card.sampleUrls.length > 0 && (
          <div style={{ marginTop: 12 }}>
            <strong>Writing samples from {card.customerDomain}:</strong>
            <ul>
              {card.sampleUrls.map((u) => (
                <li key={u}><a href={u} target="_blank" rel="noopener noreferrer">{u}</a></li>
              ))}
            </ul>
          </div>
        )}
      </section>

      {card.status === 'held' ? (
        <section className="card glass" style={{ marginBottom: 16 }}>
          <h2>Payment secured in escrow — submit your live article URL</h2>
          <p className="sub">
            {card.customerDomain} approved this placement{card.publisherPrice ? ` (${symbol}${(card.publisherPrice / 100).toFixed(2)} ${card.currency})` : ''}. Once your post is published with the requested link, paste its live URL below so our automated check can verify and unlock your payout.
          </p>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void send(
                { action: 'mark_published', liveUrl: liveUrl.trim() },
                'Live article URL submitted! Linktuno will verify the link automatically and release your payout.',
              );
            }}
          >
            <label className="field">
              <span>Published article URL</span>
              <input
                type="url"
                required
                placeholder={`https://${card.domain}/your-published-article`}
                value={liveUrl}
                onChange={(e) => setLiveUrl(e.target.value)}
                disabled={busy}
              />
            </label>
            {error && <div className="hint error" role="alert" style={{ marginBottom: 12 }}>{error}</div>}
            <button type="submit" className="btn btn-primary btn-lg" style={{ width: '100%' }} disabled={busy || !liveUrl.trim()}>
              {busy ? 'Submitting…' : 'Submit live URL'}
            </button>
          </form>
        </section>
      ) : card.status === 'published' ? (
        <section className="card glass" style={{ marginBottom: 16 }}>
          <h2>Live URL submitted — awaiting automated verification</h2>
          <p className="sub" style={{ marginBottom: card.liveUrl ? 8 : 0 }}>
            Our automated check verifies that the link is live before releasing payment.
          </p>
          {card.liveUrl && (
            <p style={{ margin: 0 }}>
              <a href={card.liveUrl} target="_blank" rel="noopener noreferrer">{card.liveUrl}</a>
            </p>
          )}
        </section>
      ) : closed ? (
        <section className="card glass">
          <p className="sub" style={{ margin: 0 }}>This request is currently in status: <strong>{card.status}</strong>.</p>
        </section>
      ) : (
        <>
          {card.kind === 'paid' && (
            <section className="card glass" style={{ marginBottom: 16 }}>
              <h2>Send your quote</h2>
              <form onSubmit={onQuoteSubmit}>
                <label className="field">
                  <span>Your price ({symbol} {card.currency})</span>
                  <input
                    inputMode="decimal"
                    placeholder={`e.g. ${card.currency === 'USD' ? '150' : '5000'}`}
                    value={price}
                    onChange={(e) => setPrice(e.target.value)}
                    disabled={busy}
                    required
                  />
                </label>
                <label className="field">
                  <span>Estimated turnaround (days)</span>
                  <input
                    inputMode="numeric"
                    placeholder="5"
                    value={turnaround}
                    onChange={(e) => setTurnaround(e.target.value.replace(/\D/g, ''))}
                    disabled={busy}
                  />
                </label>
                <label className="field">
                  <span>Editorial guidelines or notes (optional)</span>
                  <input
                    placeholder="e.g. Original 1,000+ words, max 1 contextual link"
                    value={notes}
                    onChange={(e) => setNotes(e.target.value)}
                    disabled={busy}
                  />
                </label>
                <label className="check" style={{ marginBottom: catalogOptIn ? 8 : 16 }}>
                  <input type="checkbox" checked={catalogOptIn} onChange={(e) => setCatalogOptIn(e.target.checked)} disabled={busy} />
                  <span>List my site in Linktuno&apos;s verified publisher directory for future paid requests</span>
                </label>
                {catalogOptIn && (
                  <>
                    <label className="check" style={{ marginBottom: 8 }}>
                      <input type="checkbox" checked={alsoExchange} onChange={(e) => setAlsoExchange(e.target.checked)} disabled={busy} />
                      <span>Also open to peer link exchanges in our directory</span>
                    </label>
                    <label className="check" style={{ marginBottom: 16 }}>
                      <input type="checkbox" checked={alsoFree} onChange={(e) => setAlsoFree(e.target.checked)} disabled={busy} />
                      <span>Also open to free high-quality guest articles</span>
                    </label>
                  </>
                )}
                <button type="submit" className="btn btn-primary btn-lg" style={{ width: '100%' }} disabled={busy}>
                  {busy ? 'Sending…' : 'Send quote'}
                </button>
              </form>
            </section>
          )}

          {card.kind === 'exchange' && (
            <section className="card glass" style={{ marginBottom: 16 }}>
              <h2>Accept peer link exchange</h2>
              <label className="field">
                <span>Which URL on {card.domain} should they link back to? (optional)</span>
                <input
                  placeholder={`https://${card.domain}/your-guide`}
                  value={exchangeWantUrl}
                  onChange={(e) => setExchangeWantUrl(e.target.value)}
                  disabled={busy}
                />
              </label>
              <label className="field">
                <span>Notes (optional)</span>
                <input
                  placeholder="Any placement notes"
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  disabled={busy}
                />
              </label>
              <label className="check" style={{ marginBottom: 16 }}>
                <input type="checkbox" checked={catalogOptIn} onChange={(e) => setCatalogOptIn(e.target.checked)} disabled={busy} />
                <span>List my site in Linktuno&apos;s verified publisher directory for future paid requests</span>
              </label>
              <button
                type="button"
                className="btn btn-primary btn-lg"
                style={{ width: '100%' }}
                disabled={busy}
                onClick={() =>
                  void send(
                    {
                      action: 'accept_exchange',
                      catalogOptIn,
                      ...(exchangeWantUrl.trim() ? { exchangeWantUrl: exchangeWantUrl.trim() } : {}),
                      ...(notes.trim() ? { notes: notes.trim() } : {}),
                    },
                    'You accepted the link exchange! The requester has been notified.',
                  )
                }
              >
                {busy ? 'Saving…' : 'Accept link exchange'}
              </button>
            </section>
          )}

          {card.kind === 'free' && (
            <section className="card glass" style={{ marginBottom: 16 }}>
              <h2>Choose an editorial topic</h2>
              <p className="sub">Pick the headline that best fits your readers, or enter a preferred variation:</p>
              <div style={{ display: 'grid', gap: 8, marginBottom: 14 }}>
                {card.pitchTopics.map((topic) => (
                  <label key={topic} className="check">
                    <input
                      type="radio"
                      name="topic"
                      checked={selectedTopic === topic}
                      onChange={() => setSelectedTopic(topic)}
                      disabled={busy}
                    />
                    <span>{topic}</span>
                  </label>
                ))}
              </div>
              <label className="field">
                <span>Approved topic headline</span>
                <input value={selectedTopic} onChange={(e) => setSelectedTopic(e.target.value)} disabled={busy} />
              </label>
              <label className="field">
                <span>Editorial guidelines (optional)</span>
                <input
                  placeholder="Word count, tone, or formatting notes"
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  disabled={busy}
                />
              </label>
              <label className="check" style={{ marginBottom: 16 }}>
                <input type="checkbox" checked={catalogOptIn} onChange={(e) => setCatalogOptIn(e.target.checked)} disabled={busy} />
                <span>List my site in Linktuno&apos;s verified publisher directory for future paid requests</span>
              </label>
              <button
                type="button"
                className="btn btn-primary btn-lg"
                style={{ width: '100%' }}
                disabled={busy || selectedTopic.trim().length < 6}
                onClick={() =>
                  void send(
                    {
                      action: 'accept_free',
                      acceptedTopic: selectedTopic.trim(),
                      catalogOptIn,
                      ...(notes.trim() ? { notes: notes.trim() } : {}),
                    },
                    'Topic approved! The author has been notified to prepare the draft.',
                  )
                }
              >
                {busy ? 'Saving…' : 'Approve this topic'}
              </button>
            </section>
          )}

          {error && <div className="hint error" role="alert" style={{ marginBottom: 14 }}>{error}</div>}

          <div className="row" style={{ justifyContent: 'space-between' }}>
            <button
              type="button"
              className="btn btn-ghost"
              disabled={busy}
              onClick={() => void send({ action: 'decline' }, 'Request declined. Thank you for letting us know.')}
            >
              Decline this request
            </button>
            <button
              type="button"
              className="btn btn-ghost"
              disabled={busy}
              onClick={() => void send({ action: 'unsubscribe' }, 'You have been opted out from all future outreach emails.')}
            >
              Never contact again
            </button>
          </div>
        </>
      )}
      {canCollectPayout && <PayoutCard orderId={orderId} sig={sig} onFile={card.payoutOnFile!} />}
    </div>
  );
}

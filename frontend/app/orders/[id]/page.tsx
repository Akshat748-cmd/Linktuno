'use client';

import Link from 'next/link';
import { use, useCallback, useEffect, useState } from 'react';
import { useAuth } from '../../../components/AuthModal';
import { ConfirmDialog } from '../../../components/ConfirmDialog';
import { approveOrder, ApiError, cancelOrder, capturePayment, getOrder, getWallet, startOrderCheckout, updateOrderBrief, type OrderEventView, type OrderView, type WalletView } from '../../../lib/api';
import { money, STATUS_LABEL } from '../../../lib/orders-ui';

const CANCELLABLE = ['matched', 'contacted', 'quoted', 'held', 'published'];

const ORDER_STEPS = [
  '1. Requested',
  '2. Publisher quote',
  '3. Payment & escrow',
  '4. Publishing',
  '5. Live & verified',
] as const;

function orderProgress(status: OrderView['status'], kind: OrderView['kind'], payDirect: boolean): {
  activeIdx: number;
  doneCount: number;
  closedTone: 'ok' | 'err' | null;
  nextTitle: string;
  nextBody: string;
} {
  switch (status) {
    case 'matched':
      return {
        activeIdx: 0,
        doneCount: 0,
        closedTone: null,
        nextTitle: 'Preparing outreach to the site owner',
        nextBody: 'Nothing for you to do right now — once our outreach reaches the publisher, you will receive an email as soon as they quote a price.',
      };
    case 'contacted':
      return {
        activeIdx: 1,
        doneCount: 1,
        closedTone: null,
        nextTitle: 'Waiting for the site owner to respond',
        nextBody: 'We contacted this site on your behalf. As soon as they send their price or accept your offer, we will email you to approve.',
      };
    case 'quoted':
      return {
        activeIdx: 2,
        doneCount: 2,
        closedTone: null,
        nextTitle: kind === 'paid' ? 'Your turn: approve this quote to lock escrow' : 'Your turn: confirm collaboration',
        nextBody: kind === 'paid'
          ? (payDirect
              ? 'Click Approve & Pay with PayPal below. Funds stay protected in escrow and refund automatically if the link fails verification.'
              : 'Click Approve and hold below. Funds are only reserved until our check confirms your link is live.')
          : 'Click Confirm collaboration below so the publisher can proceed and submit the live URL.',
      };
    case 'approved':
    case 'held':
      return {
        activeIdx: 3,
        doneCount: 3,
        closedTone: null,
        nextTitle: 'Waiting for the publisher to publish your article',
        nextBody: 'Payment is locked in escrow and the publisher has your brief and link details. Add or update your brief below anytime before publication.',
      };
    case 'published':
    case 'verified':
      return {
        activeIdx: 4,
        doneCount: 4,
        closedTone: null,
        nextTitle: 'Verifying your live link',
        nextBody: 'The publisher submitted the live article URL and we are verifying that your link is live and indexable.',
      };
    case 'released':
      return {
        activeIdx: 5,
        doneCount: 5,
        closedTone: 'ok',
        nextTitle: 'Order complete — your link is live and verified',
        nextBody: 'Your placement passed automated link verification and payout has been released to the publisher.',
      };
    case 'failed_verification':
      return {
        activeIdx: 4,
        doneCount: 3,
        closedTone: 'err',
        nextTitle: 'Link check failed — escrow refunded',
        nextBody: 'The submitted page did not pass our live link check, so any held amount is refunded back to your PayPal / wallet.',
      };
    case 'declined':
      return {
        activeIdx: 1,
        doneCount: 1,
        closedTone: 'err',
        nextTitle: 'Publisher declined this request',
        nextBody: 'The site owner passed on this placement. You were not charged — try another site from your analysis.',
      };
    case 'expired':
      return {
        activeIdx: 1,
        doneCount: 1,
        closedTone: 'err',
        nextTitle: 'Request expired',
        nextBody: 'No response arrived before the window closed, and any held funds were released back to you.',
      };
    case 'cancelled':
      return {
        activeIdx: 0,
        doneCount: 0,
        closedTone: 'err',
        nextTitle: 'Order cancelled',
        nextBody: 'This request was cancelled. Any held PayPal payment is refunded automatically.',
      };
    case 'refunded':
      return {
        activeIdx: 4,
        doneCount: 3,
        closedTone: 'err',
        nextTitle: 'Order refunded',
        nextBody: 'This placement was refunded back to your PayPal / wallet.',
      };
  }
}

export default function OrderPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const { user, loading, open } = useAuth();
  const [order, setOrder] = useState<OrderView | null>(null);
  const [events, setEvents] = useState<OrderEventView[]>([]);
  const [wallet, setWallet] = useState<WalletView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<'approve' | 'cancel' | null>(null);
  const [busy, setBusy] = useState(false);
  const [captureState, setCaptureState] = useState<'idle' | 'capturing' | 'done'>('idle');
  const [cancelBanner, setCancelBanner] = useState(false);
  const [anchor, setAnchor] = useState('');
  const [brief, setBrief] = useState('');
  const [briefSaved, setBriefSaved] = useState(false);
  const [briefLoaded, setBriefLoaded] = useState(false);

  const load = useCallback(async () => {
    try {
      const [o, w] = await Promise.all([getOrder(id), getWallet()]);
      setOrder(o.order);
      if (!briefLoaded) {
        setAnchor(o.order.anchorText ?? '');
        setBrief(o.order.articleBrief ?? '');
        setBriefLoaded(true);
      }
      setEvents(o.events);
      setWallet(w);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Could not load this order.');
    }
  }, [id, briefLoaded]);
  useEffect(() => {
    if (!user) return;
    const sp = new URLSearchParams(window.location.search);
    const paidId = sp.get('paid');
    const token = sp.get('token');
    if (sp.has('cancelled')) {
      setCancelBanner(true);
      window.history.replaceState({}, '', `/orders/${id}`);
    }
    if (paidId && token) {
      window.history.replaceState({}, '', `/orders/${id}`);
      setCaptureState('capturing');
      void capturePayment(paidId)
        .then(async () => {
          setCaptureState('done');
          await load();
        })
        .catch((e) => {
          setCaptureState('idle');
          setError(e instanceof ApiError ? e.message : 'Could not confirm your PayPal payment yet. Please refresh in a moment.');
        });
    }
    void load();
    const t = setInterval(() => void load(), 8000);
    return () => clearInterval(t);
  }, [user, id, load]);

  async function saveBrief() {
    setBusy(true);
    setError(null);
    try {
      const r = await updateOrderBrief(id, { anchorText: anchor.trim() || null, articleBrief: brief.trim() || null });
      setOrder(r.order);
      setBriefSaved(true);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Could not save the brief.');
    }
    setBusy(false);
  }

  async function act(kind: 'approve' | 'cancel') {
    setBusy(true);
    setError(null);
    try {
      if (kind === 'approve') await approveOrder(id);
      else await cancelOrder(id);
      setConfirm(null);
      await load();
    } catch (e) {
      setConfirm(null);
      setError(e instanceof ApiError ? e.message : 'That did not work. Please try again.');
    }
    setBusy(false);
  }

  async function payOrder() {
    setBusy(true);
    setError(null);
    setCancelBanner(false);
    try {
      const r = await startOrderCheckout(id);
      window.location.href = r.checkoutUrl;
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Could not open PayPal checkout.');
      setBusy(false);
    }
  }

  if (loading) return <div className="col"><section className="card glass"><p className="sub">Loading…</p></section></div>;
  if (!user) return <div className="col"><section className="card glass center-msg"><h2>Log in to see this order</h2><div className="row"><button className="btn btn-primary btn-lg" onClick={() => open('login')}>Log in</button></div></section></div>;
  if (!order) return <div className="col"><section className="card glass"><p className="sub">{error ?? 'Loading…'}</p><Link href="/orders">← Orders</Link></section></div>;

  const st = STATUS_LABEL[order.status];
  const payDirect = Boolean(wallet?.perOrderCheckout && order.kind === 'paid' && order.total !== null && wallet.available < order.total);
  const short = Boolean(!payDirect && wallet && order.total !== null && wallet.available < order.total);
  const progress = orderProgress(order.status, order.kind, payDirect);
  return (
    <div className="col wide" style={{ paddingTop: 24 }}>
      <Link href="/orders" className="back-link">← Orders</Link>
      <h1 className="res-title">{order.domain}</h1>
      <p className="res-sub"><span className={`chip ${st.tone} status-chip`}>{st.text}</span></p>
      {error && <div className="hint error" role="alert">{error}</div>}
      {captureState === 'capturing' && <p className="hint">Confirming your PayPal payment and locking escrow…</p>}
      {captureState === 'done' && <p className="hint">Payment confirmed and held in escrow.</p>}
      {cancelBanner && <p className="hint">PayPal checkout was cancelled. No funds were charged.</p>}

      <section className="card glass" aria-label="Order progress">
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginBottom: 14 }}>
          {ORDER_STEPS.map((label, idx) => {
            const done = idx < progress.doneCount;
            const current = !progress.closedTone && idx === progress.activeIdx;
            const failedHere = progress.closedTone === 'err' && idx === progress.activeIdx;
            const cls = done ? 'chip ok' : current ? 'chip accent' : 'chip';
            return (
              <span
                key={label}
                className={cls}
                style={failedHere ? { background: '#fef2f2', borderColor: '#fecaca', color: '#991b1b' } : undefined}
              >
                {done ? '✓ ' : ''}
                {label}
              </span>
            );
          })}
        </div>
        <strong style={{ display: 'block', marginBottom: 4 }}>{progress.nextTitle}</strong>
        <p className="sub" style={{ margin: 0 }}>{progress.nextBody}</p>
      </section>

      {order.status === 'quoted' && order.total !== null && (
        <section className="card glass">
          <h2>
            {order.kind === 'exchange'
              ? 'They agreed to the exchange'
              : order.kind === 'free'
                ? 'They accepted your editorial topic'
                : 'Quote ready'}
          </h2>
          {order.kind === 'free' && order.acceptedTopic && (
            <p className="sub" style={{ marginTop: 8 }}>
              Approved headline: <strong>{order.acceptedTopic}</strong>
            </p>
          )}
          {order.kind === 'paid' && (
            <dl className="kv">
              <dt>Site owner&apos;s price</dt><dd>{money(order.publisherPrice, order.currency)}</dd>
              <dt>Linktuno fee</dt><dd>{money(order.fee, order.currency)}</dd>
              <dt className="total">You pay</dt><dd className="total">{money(order.total, order.currency)}</dd>
            </dl>
          )}
          {order.budget !== null && order.total !== null && order.publisherPrice !== null && order.publisherPrice > order.budget && (
            <p className="hint error">This is above the budget you set ({money(order.budget, order.currency)}).</p>
          )}
          {short && wallet && <p className="hint error">Your wallet has {money(wallet.available, order.currency)}. <Link href="/orders">Add funds</Link> first.</p>}
          <p className="sub" style={{ marginTop: 12 }}>
            {order.kind === 'paid'
              ? payDirect
                ? 'You pay only for this order via PayPal. If the link is not published or fails verification, the full amount is refunded automatically to your PayPal / card.'
                : 'The money is only held, not paid. It goes to the site owner after we confirm your link is live on their page.'
              : 'Confirm to move ahead with publication and live-link verification.'}
          </p>
          <div className="row" style={{ justifyContent: 'flex-start' }}>
            <button className="btn btn-primary btn-lg" disabled={busy || Boolean(short)} onClick={() => (payDirect ? void payOrder() : setConfirm('approve'))}>
              {order.kind === 'paid'
                ? payDirect
                  ? busy
                    ? 'Opening PayPal…'
                    : `Approve & Pay ${money(order.total, order.currency)} with PayPal`
                  : `Approve and hold ${money(order.total, order.currency)}`
                : 'Confirm collaboration'}
            </button>
            <button className="btn btn-ghost" disabled={busy} onClick={() => setConfirm('cancel')}>Decline</button>
          </div>
        </section>
      )}

      <section className="card glass">
        <h2>Details</h2>
        <dl className="kv">
          <dt>Type</dt>
          <dd>{order.kind === 'exchange' ? 'Link exchange' : order.kind === 'free' ? 'Free editorial guest post' : 'Paid placement'}</dd>
          <dt>Your page</dt><dd>{order.targetUrl ?? '–'}</dd>
          {order.acceptedTopic && (<><dt>Approved topic</dt><dd>{order.acceptedTopic}</dd></>)}
          {order.liveUrl && (<><dt>Published at</dt><dd><a href={order.liveUrl} target="_blank" rel="noopener noreferrer">{order.liveUrl}</a></dd></>)}
          {order.kind === 'paid' && order.total !== null && (<><dt>Total</dt><dd>{money(order.total, order.currency)}</dd></>)}
        </dl>
        {order.exchangeUrls.length > 0 && (<><p className="sub" style={{ margin: '12px 0 4px' }}>Pages you offer:</p><ul>{order.exchangeUrls.map((u) => <li key={u}>{u}</li>)}</ul></>)}
        {order.pitchTopics.length > 0 && (<><p className="sub" style={{ margin: '12px 0 4px' }}>Pitched topics:</p><ol>{order.pitchTopics.map((t, idx) => <li key={idx}>{t}</li>)}</ol></>)}
        {order.sampleUrls.length > 0 && (<><p className="sub" style={{ margin: '12px 0 4px' }}>Writing samples:</p><ul>{order.sampleUrls.map((u) => <li key={u}>{u}</li>)}</ul></>)}
        {order.status !== 'quoted' && CANCELLABLE.includes(order.status) && (
          <div className="row" style={{ justifyContent: 'flex-start', marginTop: 14 }}><button className="btn btn-ghost" disabled={busy} onClick={() => setConfirm('cancel')}>Cancel this request</button></div>
        )}
      </section>

      {['matched', 'contacted', 'quoted', 'approved', 'held'].includes(order.status) && (
        <section className="card glass">
          <h2>Anchor text and article brief</h2>
          <p className="sub">The publisher sees this. If you set an anchor text, our link check also requires it on the live link. You can edit it until the post is published.</p>
          <label className="field">
            <span>Anchor text (optional)</span>
            <input maxLength={80} value={anchor} onChange={(e) => { setAnchor(e.target.value); setBriefSaved(false); }} placeholder="e.g. mobile app development company" />
          </label>
          <label className="field">
            <span>Brief or draft (optional)</span>
            <textarea rows={6} maxLength={4000} value={brief} onChange={(e) => { setBrief(e.target.value); setBriefSaved(false); }} placeholder="Topic, angle, key points, or paste your draft." />
          </label>
          <div className="row" style={{ justifyContent: 'flex-start' }}>
            <button className="btn" disabled={busy} onClick={() => void saveBrief()}>Save brief</button>
            {briefSaved && <span className="muted">Saved</span>}
          </div>
        </section>
      )}
      {!['matched', 'contacted', 'quoted', 'approved', 'held'].includes(order.status) && (order.anchorText || order.articleBrief) && (
        <section className="card glass">
          <h2>Anchor text and article brief</h2>
          {order.anchorText && <p>Anchor: “{order.anchorText}”</p>}
          {order.articleBrief && <p style={{ whiteSpace: 'pre-wrap' }}>{order.articleBrief}</p>}
        </section>
      )}

      <section className="card glass">
        <h2>Timeline</h2>
        <ul className="timeline">
          {events.map((e, i) => (
            <li key={i}><span className="t">{new Date(e.at).toLocaleString()}</span><span>{STATUS_LABEL[e.to].text}{e.note ? ` · ${e.note}` : ''}</span></li>
          ))}
        </ul>
      </section>

      {confirm === 'approve' && order.total !== null && (
        <ConfirmDialog title="Approve this quote?" confirmLabel={busy ? 'Holding…' : `Hold ${money(order.total, order.currency)}`} onCancel={() => setConfirm(null)} onConfirm={() => void act('approve')}>
          <p>{money(order.total, order.currency)} moves from your available balance into escrow. It is released to the site owner only after we verify your link on their page. If it is never published, you get it back in full.</p>
        </ConfirmDialog>
      )}
      {confirm === 'cancel' && (
        <ConfirmDialog title="Cancel this request?" confirmLabel="Yes, cancel" cancelLabel="Keep it" onCancel={() => setConfirm(null)} onConfirm={() => void act('cancel')}>
          <p>{order.status === 'held' || order.status === 'published' ? (wallet?.perOrderCheckout ? 'Any payment held for this order is refunded automatically back to your original payment method.' : 'Any money held for this order is returned to your wallet.') : 'The site owner will not be contacted again.'}</p>
        </ConfirmDialog>
      )}
    </div>
  );
}

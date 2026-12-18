'use client';

import { useCallback, useEffect, useState } from 'react';
import { useAuth } from '../../components/AuthModal';
import { ApiError, opAction, opListOrders, opMarkPaid, opMessages, opPayables, opQuotas, opSendTestQuotaAlert, type OrderMessageView, type OrderStatus, type OrderView, type PayableView, type QuotaSnapshotView } from '../../lib/api';
import { money, STATUS_LABEL } from '../../lib/orders-ui';

const QUEUES: { status: OrderStatus; label?: string; title: string }[] = [
  { status: 'matched', title: 'Not yet contacted' },
  { status: 'contacted', title: 'Waiting for the publisher: enter their quote' },
  { status: 'held', title: 'Paid and held: publish, then add the link' },
  { status: 'published', title: 'Published: verify the link' },
  { status: 'released', label: 'released', title: 'Completed: link verified & payout released' },
  { status: 'failed_verification', label: 'failed', title: 'Verification failed: buyer refunded' },
];

function Payouts({ refreshKey }: { refreshKey: number }) {
  const [rows, setRows] = useState<PayableView[]>([]);
  const [refs, setRefs] = useState<Record<string, string>>({});
  const [note, setNote] = useState<string | null>(null);
  const load = useCallback(async () => {
    try {
      setRows((await opPayables()).payables);
    } catch {
      /* the page already handles access errors */
    }
  }, []);
  useEffect(() => { void load(); }, [load, refreshKey]);

  async function paid(p: PayableView) {
    const reference = (refs[p.domain] ?? '').trim();
    setNote(null);
    if (p.eligible <= 0) {
      setNote(`Payout for ${p.domain} is still inside the cooling window.`);
      return;
    }
    try {
      await opMarkPaid({ domain: p.domain, amount: p.eligible, reference });
      setNote(`Recorded payout of ${money(p.eligible, p.currency)} to ${p.domain}.`);
      setRefs((r) => ({ ...r, [p.domain]: '' }));
      await load();
    } catch (e) {
      setNote(e instanceof ApiError ? e.message : 'Could not record the payout.');
    }
  }
  const detailText = (d: PayableView['details']) => {
    if (!d) return null;
    const base = d.method === 'paypal' ? `PayPal: ${d.paypalEmail}` : `${d.accountHolder} · ${d.bankName} · A/C ${d.accountNumber} · ${d.routingCode} · ${d.country}`;
    const tax = [d.pan ? `PAN ${d.pan}` : null, d.gstin ? `GSTIN ${d.gstin}` : null].filter(Boolean).join(' · ');
    return tax ? `${base} · ${tax}` : base;
  };

  return (
    <>
      <h2 className="res-title" style={{ marginTop: 36 }}>Publisher <span className="grad-text">payouts</span></h2>
      <p className="res-sub">Pay eligible balances outside the app (bank or PayPal) after the 7-day cooling window, then record the transaction reference.</p>
      {note && <div className="hint" role="status" style={{ marginTop: 12 }}>{note}</div>}
      <section className="card glass table-card">
        {rows.length === 0 && <p className="sub">Nobody is owed money right now.</p>}
        {rows.map((p) => (
          <div key={`${p.domain}-${p.currency}`} className="o-row" style={{ display: 'block', padding: '12px 4px' }}>
            <div className="o-main">
              <div className="d">
                {p.domain} · Eligible {money(p.eligible, p.currency)}
                {p.cooling > 0 && ` (Cooling ${money(p.cooling, p.currency)}${p.nextEligibleAt ? ` until ${new Date(p.nextEligibleAt).toLocaleDateString()}` : ''})`}
              </div>
              <div className="s">{detailText(p.details) ?? 'No payout details yet. Ask the publisher to add them from their reply link.'}</div>
            </div>
            {p.details && p.eligible > 0 && (
              <div className="inline-form">
                <input aria-label={`Transaction reference for ${p.domain}`} placeholder="Bank / PayPal transaction reference" value={refs[p.domain] ?? ''} onChange={(e) => setRefs((r) => ({ ...r, [p.domain]: e.target.value }))} />
                <button className="btn btn-primary" disabled={(refs[p.domain] ?? '').trim().length < 3} onClick={() => void paid(p)}>Mark paid ({money(p.eligible, p.currency)})</button>
              </div>
            )}
          </div>
        ))}
      </section>
    </>
  );
}

export default function OperatorPage() {
  const { user, loading } = useAuth();
  const [status, setStatus] = useState<OrderStatus>('contacted');
  const [orders, setOrders] = useState<OrderView[]>([]);
  const [open, setOpen] = useState<string | null>(null);
  const [msgs, setMsgs] = useState<OrderMessageView[]>([]);
  const [replyUrl, setReplyUrl] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [value, setValue] = useState('');
  const [note, setNote] = useState<{ tone: 'ok' | 'err' | 'info'; text: string } | null>(null);
  const [denied, setDenied] = useState(false);
  const [sendingDealLink, setSendingDealLink] = useState<string | null>(null);
  const [payoutRefresh, setPayoutRefresh] = useState(0);

  const load = useCallback(async () => {
    try {
      setOrders((await opListOrders(status)).orders);
      setDenied(false);
    } catch (e) {
      if (e instanceof ApiError && (e.status === 403 || e.status === 401)) setDenied(true);
    }
  }, [status]);
  useEffect(() => {
    if (user) void load();
  }, [user, load]);

  async function openOrder(id: string) {
    setOpen(id);
    setValue('');
    setNote(null);
    setMsgs([]);
    setReplyUrl(null);
    setCopiedId(null);
    try {
      const r = await opMessages(id);
      setMsgs(r.messages);
      setReplyUrl(r.replyUrl ?? null);
    } catch {
      /* thread is optional */
    }
  }
  async function copyPortalLink(id: string) {
    if (!replyUrl || typeof navigator === 'undefined' || !navigator.clipboard) return;
    try {
      await navigator.clipboard.writeText(replyUrl);
      setCopiedId(id);
      setTimeout(() => setCopiedId((cur) => (cur === id ? null : cur)), 2000);
    } catch {
      setNote({ tone: 'info', text: `Portal link: ${replyUrl}` });
    }
  }
  async function run(id: string, action: Parameters<typeof opAction>[1], body?: unknown) {
    setNote(null);
    try {
      const r = await opAction(id, action, body);
      if (action === 'verify') {
        if (r.order.status === 'released') {
          setNote({ tone: 'ok', text: `✓ Link verified for ${r.order.domain} — Complete! Publisher payout queued.` });
          setPayoutRefresh((n) => n + 1);
        } else if (r.order.status === 'failed_verification') {
          setNote({ tone: 'err', text: `✕ Link verification failed for ${r.order.domain}. Buyer escrow has been refunded.` });
        } else {
          setNote({ tone: 'info', text: `Order is now: ${STATUS_LABEL[r.order.status].text}` });
        }
      } else {
        setNote({ tone: 'ok', text: `Order is now: ${STATUS_LABEL[r.order.status].text}` });
      }
      await load();
    } catch (e) {
      setNote({ tone: 'err', text: e instanceof ApiError ? e.message : 'Action failed.' });
    }
  }
  async function sendDealLink(id: string) {
    setNote(null);
    setSendingDealLink(id);
    try {
      const res = await fetch(`/api/operator/orders/${encodeURIComponent(id)}/send-deal-link`, {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'content-type': 'application/json' },
        body: '{}',
        cache: 'no-store',
      });
      const data = (await res.json().catch(() => null)) as { ok?: boolean; error?: { message?: string } } | null;
      if (!res.ok) {
        setNote({ tone: 'err', text: data?.error?.message ?? 'Could not send deal portal link.' });
      } else {
        setNote({ tone: 'ok', text: 'Deal portal link (Email #2) sent to publisher.' });
        try {
          setMsgs((await opMessages(id)).messages);
        } catch {
          /* thread refresh is optional */
        }
      }
    } catch {
      setNote({ tone: 'err', text: 'Could not send deal portal link.' });
    }
    setSendingDealLink(null);
  }

  if (loading) return <div className="col"><section className="card glass"><p className="sub">Loading…</p></section></div>;
  if (!user || denied) return <div className="col"><section className="card glass center-msg"><h2>Operator access only</h2></section></div>;

  return (
    <div className="col wide">
      <h1 className="res-title">Operator <span className="grad-text">queue</span></h1>
      <div className="seg" role="group" aria-label="Queue">
        {QUEUES.map((q) => (
          <button key={q.status} className={status === q.status ? 'on' : ''} aria-pressed={status === q.status} onClick={() => { setStatus(q.status); setOpen(null); }}>
            {q.label ?? q.status}
          </button>
        ))}
      </div>
      <p className="res-sub">{QUEUES.find((q) => q.status === status)?.title}</p>
      {note && (
        <div
          className={note.tone === 'err' ? 'hint error' : 'card glass'}
          role="status"
          style={
            note.tone === 'err'
              ? { marginTop: 12, padding: '12px 14px', borderRadius: 10, background: '#fef2f2', border: '1px solid #fecaca', fontWeight: 600 }
              : { marginTop: 12, marginBottom: 12, padding: '12px 16px', borderColor: note.tone === 'ok' ? '#86efac' : undefined, color: note.tone === 'ok' ? '#166534' : undefined, fontWeight: 600 }
          }
        >
          {note.text}
        </div>
      )}
      <section className="card glass table-card">
        {orders.length === 0 && <p className="sub">Nothing here.</p>}
        {orders.map((o) => (
          <div key={o.id}>
            <button className="o-row" style={{ width: '100%', textAlign: 'left', cursor: 'pointer' }} onClick={() => void openOrder(o.id)}>
              <div className="o-main"><div className="d">{o.domain}</div><div className="s">{o.kind} · budget {money(o.budget, o.currency)} · {o.targetUrl}</div></div>
              <span className="chip status-chip">{o.status}</span>
            </button>
            {open === o.id && (
              <div style={{ padding: '10px 4px' }}>
                {msgs.map((m, i) => <div key={i} className={`msg ${m.direction}`}><strong>{m.direction === 'in' ? `Reply from ${m.from ?? 'publisher'}` : 'We sent'}:</strong> {m.subject}{'\n\n'}{m.body}</div>)}
                {(o.status === 'matched') && (
                  <div className="inline-form">
                    <button className="btn" onClick={() => void run(o.id, 'contacted')}>Mark contacted</button>
                    {replyUrl && (
                      <button type="button" className="btn btn-ghost" onClick={() => void copyPortalLink(o.id)}>
                        {copiedId === o.id ? 'Copied!' : 'Copy portal link'}
                      </button>
                    )}
                  </div>
                )}
                {(o.status === 'contacted') && (
                  <div className="inline-form">
                    <input
                      aria-label={`Publisher price in ${o.currency} (0 for a link exchange)`}
                      inputMode="numeric"
                      placeholder={`Price in ${o.currency === 'USD' ? '$' : '₹'} (0 = exchange)`}
                      value={value}
                      onChange={(e) => setValue(e.target.value.replace(/\D/g, ''))}
                    />
                    <button className="btn btn-primary" disabled={value === ''} onClick={() => void run(o.id, 'quote', { price: Number(value) * 100 })}>Send quote to customer</button>
                    <button className="btn" disabled={sendingDealLink === o.id} onClick={() => void sendDealLink(o.id)}>
                      {sendingDealLink === o.id ? 'Sending…' : 'Send deal portal link (Email #2)'}
                    </button>
                    {replyUrl && (
                      <button type="button" className="btn btn-ghost" onClick={() => void copyPortalLink(o.id)}>
                        {copiedId === o.id ? 'Copied!' : 'Copy portal link'}
                      </button>
                    )}
                    <button className="btn btn-ghost" onClick={() => void run(o.id, 'decline')}>Publisher declined</button>
                  </div>
                )}
                {(o.status === 'held') && (
                  <div className="inline-form">
                    <input aria-label="URL of the published page" placeholder="https://publisher.com/the-post" value={value} onChange={(e) => setValue(e.target.value)} />
                    <button className="btn btn-primary" disabled={!value} onClick={() => void run(o.id, 'published', { liveUrl: value })}>Mark published</button>
                    {replyUrl && (
                      <button type="button" className="btn btn-ghost" onClick={() => void copyPortalLink(o.id)}>
                        {copiedId === o.id ? 'Copied!' : 'Copy portal link'}
                      </button>
                    )}
                  </div>
                )}
                {(o.status === 'published') && <div className="inline-form"><button className="btn btn-primary" onClick={() => void run(o.id, 'verify')}>Check link and release payment</button></div>}
                {(o.status === 'released' || o.status === 'failed_verification') && (
                  <div className="sub" style={{ marginTop: 8 }}>
                    {o.liveUrl && (
                      <p style={{ margin: '0 0 6px' }}>
                        <strong>Live URL:</strong>{' '}
                        <a href={o.liveUrl} target="_blank" rel="noopener noreferrer">{o.liveUrl}</a>
                      </p>
                    )}
                    {o.publisherPrice !== null && o.total !== null && (
                      <p style={{ margin: 0 }}>
                        Publisher payout: {money(o.publisherPrice, o.currency)} · Total charged: {money(o.total, o.currency)}
                      </p>
                    )}
                  </div>
                )}
              </div>
            )}
          </div>
        ))}
      </section>
      <Payouts refreshKey={payoutRefresh} />
      <Quotas />
    </div>
  );
}

function Quotas() {
  const [snap, setSnap] = useState<QuotaSnapshotView | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      setSnap(await opQuotas());
    } catch {
      /* page already handles operator access errors */
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  async function sendTest() {
    setBusy(true);
    setNote(null);
    try {
      const r = await opSendTestQuotaAlert();
      setNote(`Test alert sent to: ${r.sentTo.join(', ')}`);
    } catch (e) {
      setNote(e instanceof ApiError ? e.message : 'Could not send test alert.');
    }
    setBusy(false);
  }

  const barBg = (level: string) =>
    level === 'critical90' ? '#dc2626' : level === 'warn75' ? '#ea580c' : level === 'warn50' ? '#d97706' : 'var(--lagoon)';

  return (
    <>
      <h2 className="res-title" style={{ marginTop: 36 }}>Free-tier <span className="grad-text">quotas</span></h2>
      <p className="res-sub">
        Alerts email {snap?.recipients.length ? snap.recipients.join(', ') : 'nobody yet (set ALERT_EMAILS)'} at{' '}
        {snap?.thresholds.join('%, ')}% usage.
      </p>
      {note && <div className="hint" role="status" style={{ marginTop: 12 }}>{note}</div>}
      <section className="card glass table-card">
        {!snap && <p className="sub">Loading quotas…</p>}
        {snap && snap.quotas.map((q) => (
          <div key={q.key} className="o-row" style={{ display: 'block', padding: '12px 4px' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: 12 }}>
              <div className="d">{q.label} <span style={{ fontWeight: 400, color: 'var(--muted)' }}>({q.windowLabel})</span></div>
              <div className="s">{q.used.toLocaleString()} / {q.limit.toLocaleString()} {q.unit} · <strong>{q.remaining.toLocaleString()} left ({q.pct}%)</strong></div>
            </div>
            <div className="progress" style={{ marginTop: 8, marginBottom: 0 }}>
              <div style={{ width: `${Math.min(100, q.pct)}%`, background: barBg(q.level) }} />
            </div>
          </div>
        ))}
        <div className="inline-form" style={{ marginTop: 12 }}>
          <button className="btn" disabled={busy || !snap?.recipients.length} onClick={() => void sendTest()}>
            {busy ? 'Sending test alert…' : 'Send test quota alert'}
          </button>
        </div>
      </section>
    </>
  );
}

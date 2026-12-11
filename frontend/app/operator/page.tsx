'use client';

import { useCallback, useEffect, useState } from 'react';
import { useAuth } from '../../components/AuthModal';
import { ApiError, opAction, opListOrders, opMessages, type OrderMessageView, type OrderStatus, type OrderView } from '../../lib/api';
import { money, STATUS_LABEL } from '../../lib/orders-ui';

const QUEUES: { status: OrderStatus; title: string }[] = [
  { status: 'matched', title: 'Not yet contacted' },
  { status: 'contacted', title: 'Waiting for the publisher: enter their quote' },
  { status: 'held', title: 'Paid and held: publish, then add the link' },
  { status: 'published', title: 'Published: verify the link' },
];

export default function OperatorPage() {
  const { user, loading } = useAuth();
  const [status, setStatus] = useState<OrderStatus>('contacted');
  const [orders, setOrders] = useState<OrderView[]>([]);
  const [open, setOpen] = useState<string | null>(null);
  const [msgs, setMsgs] = useState<OrderMessageView[]>([]);
  const [value, setValue] = useState('');
  const [note, setNote] = useState<string | null>(null);
  const [denied, setDenied] = useState(false);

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
    try {
      setMsgs((await opMessages(id)).messages);
    } catch {
      /* thread is optional */
    }
  }
  async function run(id: string, action: Parameters<typeof opAction>[1], body?: unknown) {
    setNote(null);
    try {
      const r = await opAction(id, action, body);
      setNote(`Order is now: ${STATUS_LABEL[r.order.status].text}`);
      await load();
    } catch (e) {
      setNote(e instanceof ApiError ? e.message : 'Action failed.');
    }
  }

  if (loading) return <div className="col"><section className="card glass"><p className="sub">Loading…</p></section></div>;
  if (!user || denied) return <div className="col"><section className="card glass center-msg"><h2>Operator access only</h2></section></div>;

  return (
    <div className="col wide">
      <h1 className="res-title">Operator <span className="grad-text">queue</span></h1>
      <div className="seg" role="group" aria-label="Queue">
        {QUEUES.map((q) => <button key={q.status} className={status === q.status ? 'on' : ''} aria-pressed={status === q.status} onClick={() => { setStatus(q.status); setOpen(null); }}>{q.status}</button>)}
      </div>
      <p className="res-sub">{QUEUES.find((q) => q.status === status)?.title}</p>
      {note && <div className="hint" role="status" style={{ marginTop: 12 }}>{note}</div>}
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
                {(o.status === 'matched') && <div className="inline-form"><button className="btn" onClick={() => void run(o.id, 'contacted')}>Mark contacted</button></div>}
                {(o.status === 'contacted') && (
                  <div className="inline-form">
                    <input aria-label="Publisher price in rupees (0 for a link exchange)" inputMode="numeric" placeholder="Price in ₹ (0 = exchange)" value={value} onChange={(e) => setValue(e.target.value.replace(/\D/g, ''))} />
                    <button className="btn btn-primary" disabled={value === ''} onClick={() => void run(o.id, 'quote', { price: Number(value) * 100 })}>Send quote to customer</button>
                    <button className="btn btn-ghost" onClick={() => void run(o.id, 'decline')}>Publisher declined</button>
                  </div>
                )}
                {(o.status === 'held') && (
                  <div className="inline-form">
                    <input aria-label="URL of the published page" placeholder="https://publisher.com/the-post" value={value} onChange={(e) => setValue(e.target.value)} />
                    <button className="btn btn-primary" disabled={!value} onClick={() => void run(o.id, 'published', { liveUrl: value })}>Mark published</button>
                  </div>
                )}
                {(o.status === 'published') && <div className="inline-form"><button className="btn btn-primary" onClick={() => void run(o.id, 'verify')}>Check link and release payment</button></div>}
              </div>
            )}
          </div>
        ))}
      </section>
    </div>
  );
}

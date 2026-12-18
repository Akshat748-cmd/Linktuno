'use client';

import type { ProfileView } from '@linktuno/shared-types';
import Link from 'next/link';
import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import { useAuth } from '../../components/AuthModal';
import { Close, CreditCard, ShieldCheck } from '../../components/Icons';
import {
  ApiError,
  getProfile,
  getWallet,
  listOrders,
  listPayments,
  updateProfile,
  type OrderView,
  type PaymentHistoryItem,
  type WalletView,
} from '../../lib/api';
import { money, STATUS_LABEL } from '../../lib/orders-ui';

const PAID_ORDER_STATUSES = new Set<OrderView['status']>([
  'held',
  'published',
  'verified',
  'released',
  'refunded',
  'failed_verification',
]);

interface TxRow {
  key: string;
  receiptId: string;
  orderId: string | null;
  title: string;
  subtitle: string;
  providerLabel: string;
  statusText: string;
  statusTone: 'ok' | 'accent' | 'warn' | '';
  currency: OrderView['currency'];
  publisherPrice: number | null;
  fee: number | null;
  total: number;
  createdAt: string | null;
}

function providerName(provider: string | null | undefined, wallet: WalletView | null): string {
  const p = provider?.toLowerCase();
  if (p === 'paypal') return 'PayPal Checkout';
  if (p === 'razorpay') return 'Razorpay';
  if (p === 'mock') return 'Demo checkout';
  if (wallet?.perOrderCheckout) return 'PayPal Checkout';
  return 'Linktuno Wallet';
}

function fmtDate(iso: string | null): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
}

export default function PaymentsPage() {
  const { user, loading, open } = useAuth();
  const [orders, setOrders] = useState<OrderView[]>([]);
  const [payments, setPayments] = useState<PaymentHistoryItem[]>([]);
  const [wallet, setWallet] = useState<WalletView | null>(null);
  const [profile, setProfile] = useState<ProfileView | null>(null);
  const [senderName, setSenderName] = useState('');
  const [senderAddress, setSenderAddress] = useState('');
  const [savingBilling, setSavingBilling] = useState(false);
  const [billingSaved, setBillingSaved] = useState(false);
  const [billingErr, setBillingErr] = useState<string | null>(null);
  const [loadErr, setLoadErr] = useState<string | null>(null);
  const [fetching, setFetching] = useState(true);
  const [receipt, setReceipt] = useState<TxRow | null>(null);

  const load = useCallback(async () => {
    try {
      const [payRes, ordRes, walRes, profRes] = await Promise.all([
        listPayments().catch(() => ({ payments: [] })),
        listOrders(),
        getWallet().catch(() => null),
        getProfile().catch(() => null),
      ]);
      setPayments(payRes.payments);
      setOrders(ordRes.orders);
      setWallet(walRes);
      if (profRes) {
        setProfile(profRes);
        setSenderName(profRes.senderName ?? '');
        setSenderAddress(profRes.senderAddress ?? '');
      }
      setLoadErr(null);
    } catch (e) {
      setLoadErr(e instanceof ApiError ? e.message : 'Could not load payment history.');
    } finally {
      setFetching(false);
    }
  }, []);

  useEffect(() => {
    if (!user) return;
    void load();
  }, [user, load]);

  useEffect(() => {
    if (!receipt) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setReceipt(null);
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [receipt]);

  const currency: OrderView['currency'] = wallet?.currency ?? orders[0]?.currency ?? payments[0]?.currency ?? 'USD';

  const summary = useMemo(() => {
    const paidOrders = orders.filter((o) => o.kind === 'paid' && o.total !== null);
    const sum = (statuses: OrderView['status'][]) =>
      paidOrders.filter((o) => statuses.includes(o.status)).reduce((acc, o) => acc + (o.total ?? 0), 0);
    return {
      totalPaid: sum(['released']),
      heldEscrow: sum(['held', 'published', 'verified']),
      refunded: sum(['refunded', 'failed_verification']),
    };
  }, [orders]);

  const transactions = useMemo<TxRow[]>(() => {
    const byOrder = new Map<string, PaymentHistoryItem>();
    for (const p of payments) {
      if (!p.orderId) continue;
      const existing = byOrder.get(p.orderId);
      if (!existing || ((existing.status === 'created' || existing.status === 'failed') && (p.status === 'succeeded' || p.status === 'refunded'))) {
        byOrder.set(p.orderId, p);
      }
    }

    const rows: TxRow[] = [];
    for (const o of orders) {
      if (o.kind !== 'paid' || o.total === null || !PAID_ORDER_STATUSES.has(o.status)) continue;
      const p = byOrder.get(o.id);
      const st = STATUS_LABEL[o.status];
      const parts: string[] = [];
      if (o.publisherPrice !== null) parts.push(`Publisher ${money(o.publisherPrice, o.currency)}`);
      if (o.fee !== null) parts.push(`Fee ${money(o.fee, o.currency)}`);
      rows.push({
        key: `order:${o.id}`,
        receiptId: p?.id ?? o.id,
        orderId: o.id,
        title: o.domain,
        subtitle: parts.length > 0 ? parts.join(' + ') : 'Paid placement',
        providerLabel: providerName(p?.provider, wallet),
        statusText: st.text,
        statusTone: st.tone,
        currency: o.currency,
        publisherPrice: o.publisherPrice,
        fee: o.fee,
        total: o.total,
        createdAt: p?.createdAt ?? o.createdAt ?? null,
      });
    }

    for (const p of payments) {
      if (p.orderId !== null || p.status === 'created') continue;
      const tone = p.status === 'succeeded' ? 'ok' : p.status === 'refunded' || p.status === 'failed' ? 'warn' : '';
      const label = p.status === 'succeeded' ? 'Completed' : p.status === 'refunded' ? 'Refunded' : 'Failed';
      rows.push({
        key: `pay:${p.id}`,
        receiptId: p.id,
        orderId: null,
        title: 'Wallet top-up',
        subtitle: p.providerRef ? `Ref: ${p.providerRef}` : 'Prepaid wallet deposit',
        providerLabel: providerName(p.provider, wallet),
        statusText: label,
        statusTone: tone,
        currency: p.currency,
        publisherPrice: null,
        fee: null,
        total: p.amount,
        createdAt: p.createdAt,
      });
    }

    rows.sort((a, b) => {
      const ta = a.createdAt ? Date.parse(a.createdAt) : 0;
      const tb = b.createdAt ? Date.parse(b.createdAt) : 0;
      return tb - ta;
    });
    return rows;
  }, [orders, payments, wallet]);

  async function saveBilling(e: FormEvent) {
    e.preventDefault();
    const name = senderName.trim();
    const address = senderAddress.trim();
    if (!name || !address) {
      setBillingErr('Enter both a billing name and postal address.');
      return;
    }
    setSavingBilling(true);
    setBillingErr(null);
    setBillingSaved(false);
    try {
      const updated = await updateProfile({ senderName: name, senderAddress: address });
      setProfile(updated);
      setBillingSaved(true);
    } catch (err) {
      setBillingErr(err instanceof ApiError ? err.message : 'Could not save billing details.');
    } finally {
      setSavingBilling(false);
    }
  }

  if (loading) return <div className="col"><section className="card glass"><p className="sub">Loading…</p></section></div>;
  if (!user) {
    return (
      <div className="col">
        <section className="card glass center-msg">
          <h2>Log in to view payments &amp; receipts</h2>
          <div className="row"><button className="btn btn-primary btn-lg" onClick={() => open('login')}>Log in</button></div>
        </section>
      </div>
    );
  }

  const activeMethod = providerName(payments[0]?.provider, wallet);
  const showWalletLink = Boolean(wallet && (wallet.available > 0 || wallet.held > 0 || wallet.demoTopUp));

  return (
    <div className="col wide">
      <div className="no-print">
        <h1 className="res-title">Payments &amp; <span className="grad-text">billing</span></h1>
        <p className="res-sub">Pay per order via protected escrow — funds are released only after your live link is verified.</p>

        {loadErr && <div className="hint error">{loadErr}</div>}

        <div className="pay-stats">
          <section className="card glass stat-card">
            <div className="stat-label">Total paid</div>
            <div className="stat-val">{money(summary.totalPaid, currency)}</div>
          </section>
          <section className="card glass stat-card">
            <div className="stat-label">Held in escrow</div>
            <div className="stat-val">{money(summary.heldEscrow, currency)}</div>
          </section>
          <section className="card glass stat-card">
            <div className="stat-label">Refunded</div>
            <div className="stat-val">{money(summary.refunded, currency)}</div>
          </section>
        </div>

        <div className="two-col">
          <section className="card glass">
            <h2 style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
              <CreditCard width={20} height={20} /> Payment method &amp; escrow
            </h2>
            <p className="sub" style={{ marginBottom: 14 }}>
              Active gateway: <strong>{activeMethod}</strong>
              {activeMethod === 'PayPal Checkout' ? ' (PayPal wallet & Debit/Credit Cards)' : ''}
            </p>
            <div className="notice" style={{ marginTop: 0, display: 'flex', gap: 10, alignItems: 'flex-start' }}>
              <ShieldCheck width={18} height={18} style={{ flex: 'none', marginTop: 2, color: '#046c3c' }} />
              <span>
                Card payments are processed securely by PayPal — Linktuno never stores raw card numbers or CVV. Every order stays in escrow until your live link is verified or automatically refunded.
              </span>
            </div>
            <div className="row" style={{ justifyContent: 'flex-start', marginTop: 16 }}>
              <Link href="/refunds" className="btn">Refund &amp; escrow policy</Link>
              {showWalletLink && <Link href="/orders" className="btn btn-ghost">Manage wallet on Orders</Link>}
            </div>
          </section>

          <section className="card glass">
            <h2>Billing details</h2>
            <p className="sub" style={{ marginBottom: 16 }}>Shown on your downloadable payment receipts and outreach sender profile.</p>
            <form onSubmit={saveBilling}>
              <label className="field">
                <span>Billing / Contact name</span>
                <input
                  value={senderName}
                  onChange={(e) => {
                    setSenderName(e.target.value);
                    setBillingSaved(false);
                  }}
                  placeholder="Your full name or company contact"
                  maxLength={80}
                />
              </label>
              <label className="field">
                <span>Company / Billing address</span>
                <textarea
                  rows={2}
                  value={senderAddress}
                  onChange={(e) => {
                    setSenderAddress(e.target.value);
                    setBillingSaved(false);
                  }}
                  placeholder="Street, city, postal code, country"
                  maxLength={300}
                />
              </label>
              {billingErr && <div className="auth-error">{billingErr}</div>}
              {billingSaved && <div className="notice" style={{ marginTop: 0, marginBottom: 12 }}>Billing details saved.</div>}
              <button type="submit" className="btn btn-primary" disabled={savingBilling}>
                {savingBilling ? 'Saving…' : 'Save billing details'}
              </button>
            </form>
          </section>
        </div>

        <section className="card glass">
          <h2>Transactions &amp; receipts</h2>
          {fetching ? (
            <p className="sub">Loading transactions…</p>
          ) : transactions.length === 0 ? (
            <p className="sub" style={{ marginBottom: 0 }}>
              No payments yet. Once you approve a publisher quote, your PayPal transactions and receipts will appear here.{' '}
              <Link href="/orders" className="linklike">View your orders</Link>
            </p>
          ) : (
            <div className="table-card" style={{ marginTop: 14 }}>
              {transactions.map((tx) => (
                <div key={tx.key} className="o-row tx-row">
                  <div className="o-main">
                    <div className="d">{tx.title}</div>
                    <div className="s">
                      {fmtDate(tx.createdAt)} · {tx.providerLabel} · {tx.subtitle} · <strong>{money(tx.total, tx.currency)}</strong>
                    </div>
                  </div>
                  <div className="tx-actions">
                    <span className={`chip ${tx.statusTone} status-chip`}>{tx.statusText}</span>
                    {tx.orderId && (
                      <Link href={`/orders/${tx.orderId}`} className="btn">Order</Link>
                    )}
                    <button type="button" className="btn" onClick={() => setReceipt(tx)}>Receipt</button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>

      {receipt && (
        <div className="scrim" onMouseDown={(e) => e.target === e.currentTarget && setReceipt(null)}>
          <div className="modal glass receipt-modal" role="dialog" aria-modal="true" aria-labelledby="receipt-title">
            <button
              type="button"
              className="btn btn-ghost close no-print"
              style={{ width: 40, padding: 0 }}
              onClick={() => setReceipt(null)}
              aria-label="Close receipt"
            >
              <Close width={18} height={18} />
            </button>
            <div className="receipt-head">
              <div>
                <h3 id="receipt-title">Linktuno · Payment Receipt</h3>
                <p className="muted" style={{ margin: '2px 0 0', fontSize: 13 }}>Powered by Appic Softwares</p>
              </div>
              <span className={`chip ${receipt.statusTone} status-chip`}>{receipt.statusText}</span>
            </div>

            <dl className="kv" style={{ marginTop: 16 }}>
              <dt>Receipt ID</dt><dd style={{ fontFamily: 'ui-monospace, monospace', fontSize: 12.5 }}>{receipt.receiptId}</dd>
              <dt>Date</dt><dd>{fmtDate(receipt.createdAt)}</dd>
              <dt>Payment method</dt><dd>{receipt.providerLabel}</dd>
              <dt>Billed to</dt>
              <dd>
                {profile?.senderName || user.email}
                {profile?.senderName ? ` (${user.email})` : ''}
                {profile?.senderAddress ? <div className="muted" style={{ fontSize: 12.5 }}>{profile.senderAddress}</div> : null}
              </dd>
            </dl>

            <table className="receipt-table">
              <thead>
                <tr>
                  <th>Description</th>
                  <th style={{ textAlign: 'right' }}>Amount</th>
                </tr>
              </thead>
              <tbody>
                {receipt.publisherPrice !== null ? (
                  <>
                    <tr>
                      <td>Sponsored placement on {receipt.title}</td>
                      <td style={{ textAlign: 'right' }}>{money(receipt.publisherPrice, receipt.currency)}</td>
                    </tr>
                    {receipt.fee !== null && (
                      <tr>
                        <td>Linktuno escrow &amp; verification fee</td>
                        <td style={{ textAlign: 'right' }}>{money(receipt.fee, receipt.currency)}</td>
                      </tr>
                    )}
                  </>
                ) : (
                  <tr>
                    <td>{receipt.title} ({receipt.subtitle})</td>
                    <td style={{ textAlign: 'right' }}>{money(receipt.total, receipt.currency)}</td>
                  </tr>
                )}
              </tbody>
              <tfoot>
                <tr>
                  <td>Total</td>
                  <td style={{ textAlign: 'right' }}>{money(receipt.total, receipt.currency)}</td>
                </tr>
              </tfoot>
            </table>

            <div className="row no-print" style={{ justifyContent: 'flex-end', marginTop: 18 }}>
              <button type="button" className="btn" onClick={() => setReceipt(null)}>Close</button>
              <button type="button" className="btn btn-primary" onClick={() => window.print()}>Print / Save PDF</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

'use client';

import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { useAuth } from '../../components/AuthModal';
import { ApiError, getWallet, listOrders, startCheckout, topUpWallet, type OrderView, type WalletView } from '../../lib/api';
import { money, STATUS_LABEL } from '../../lib/orders-ui';

export default function OrdersPage() {
  const { user, loading, open } = useAuth();
  const [orders, setOrders] = useState<OrderView[] | null>(null);
  const [wallet, setWallet] = useState<WalletView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [amount, setAmount] = useState('5000');
  const [paying, setPaying] = useState(false);
  const [paidBanner, setPaidBanner] = useState(false);

  const load = useCallback(async () => {
    try {
      const [o, w] = await Promise.all([listOrders(), getWallet()]);
      setOrders(o.orders);
      setWallet(w);
      setError(null);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Could not load your orders.');
    }
  }, []);
  // Back from the payment page: the wallet is credited by the provider's webhook, so poll until it shows up.
  useEffect(() => {
    if (typeof window !== 'undefined' && new URLSearchParams(window.location.search).has('paid')) setPaidBanner(true);
  }, []);
  async function pay() {
    if (!wallet) return;
    const minor = Number(amount) * 100;
    if (!Number.isInteger(minor) || minor < wallet.minTopUp || minor > wallet.maxTopUp) {
      setError(`Enter an amount between ${money(wallet.minTopUp, wallet.currency)} and ${money(wallet.maxTopUp, wallet.currency)}.`);
      return;
    }
    setPaying(true);
    setError(null);
    try {
      const r = await startCheckout(minor);
      window.location.href = r.checkoutUrl;
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Could not start the payment.');
      setPaying(false);
    }
  }
  useEffect(() => {
    if (!user) return;
    void load();
    const t = setInterval(() => void load(), 8000); // replies and quotes arrive in the background
    return () => clearInterval(t);
  }, [user, load]);

  if (loading) return <div className="col"><section className="card glass"><p className="sub">Loading…</p></section></div>;
  if (!user) {
    return (
      <div className="col"><section className="card glass center-msg">
        <h2>Log in to see your orders</h2>
        <div className="row"><button className="btn btn-primary btn-lg" onClick={() => open('login')}>Log in</button></div>
      </section></div>
    );
  }

  const needsYou = (orders ?? []).filter((o) => o.status === 'quoted').length;
  return (
    <div className="col wide">
      <h1 className="res-title">Your <span className="grad-text">orders</span></h1>
      {needsYou > 0 && <p className="res-sub"><strong>{needsYou}</strong> quote{needsYou > 1 ? 's' : ''} waiting for your approval.</p>}

      <section className="card glass">
        <h2>Wallet</h2>
        {wallet ? (
          <>
            <dl className="kv">
              <dt>Available</dt><dd>{money(wallet.available, wallet.currency)}</dd>
              <dt>Held for active orders</dt><dd>{money(wallet.held, wallet.currency)}</dd>
            </dl>
            {paidBanner && <p className="hint">Payment received? Your balance updates within a minute of the bank confirming it.</p>}
            {wallet.checkout && (
              <div className="inline-form">
                <input aria-label="Amount to add in rupees" inputMode="numeric" value={amount} onChange={(e) => setAmount(e.target.value.replace(/\D/g, ''))} />
                <button className="btn btn-primary" disabled={paying} onClick={() => void pay()}>{paying ? 'Opening…' : 'Add funds'}</button>
              </div>
            )}
            {wallet.demoTopUp && (
              <div className="inline-form">
                <input aria-label="Demo top-up amount in rupees" inputMode="numeric" value={amount} onChange={(e) => setAmount(e.target.value.replace(/\D/g, ''))} />
                <button className="btn" onClick={() => void topUpWallet(Number(amount) * 100).then(load).catch((e) => setError(e instanceof ApiError ? e.message : 'Top-up failed.'))}>Add demo funds</button>
                <span className="muted">Demo only: no real payment.</span>
              </div>
            )}
          </>
        ) : <p className="sub">Loading…</p>}
      </section>

      {error && <div className="hint error">{error}</div>}
      <section className="card glass">
        <h2>Requests</h2>
        {orders && orders.length === 0 && <p className="sub">Nothing yet. <Link href="/">Analyse a site</Link> to find sites to request links from.</p>}
        <div className="table-card">
          {(orders ?? []).map((o) => {
            const st = STATUS_LABEL[o.status];
            return (
              <Link key={o.id} href={`/orders/${o.id}`} className="o-row">
                <div className="o-main">
                  <div className="d">{o.domain}</div>
                  <div className="s">
                    {o.kind === 'exchange'
                      ? 'Link exchange'
                      : o.kind === 'free'
                        ? o.acceptedTopic
                          ? `Free editorial · "${o.acceptedTopic}"`
                          : 'Free editorial pitch'
                        : o.total !== null
                          ? `Total ${money(o.total, o.currency)}`
                          : 'Waiting for a quote'}
                  </div>
                </div>
                <span className={`chip ${st.tone} status-chip`}>{st.text}</span>
              </Link>
            );
          })}
        </div>
      </section>
    </div>
  );
}

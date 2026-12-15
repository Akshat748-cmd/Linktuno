'use client';

import Link from 'next/link';
import { use, useEffect, useState } from 'react';
import { ApiError, getPayment, mockCompletePayment } from '../../../../lib/api';
import { money } from '../../../../lib/orders-ui';

/** Development stand-in for a payment gateway page. Only works when the backend runs PAYMENT_PROVIDER=mock. */
export default function MockPay({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const [p, setP] = useState<Awaited<ReturnType<typeof getPayment>> | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    void getPayment(id).then(setP).catch((e) => setError(e instanceof ApiError ? e.message : 'Could not load this payment.'));
  }, [id]);

  async function pay() {
    setBusy(true);
    try {
      await mockCompletePayment(id);
      window.location.href = `/orders?paid=${id}`;
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Payment failed.');
      setBusy(false);
    }
  }

  return (
    <div className="col"><section className="card glass">
      <h2>Test payment</h2>
      <p className="sub">This is a fake checkout for development. No real money moves.</p>
      {error && <p className="hint error" role="alert">{error}</p>}
      {p && (
        <>
          <dl className="kv"><dt>Amount</dt><dd>{money(p.amount, p.currency)}</dd><dt>Status</dt><dd>{p.status}</dd></dl>
          <div className="row" style={{ justifyContent: 'flex-start' }}>
            <button className="btn btn-primary btn-lg" disabled={busy || p.status !== 'created'} onClick={() => void pay()}>Pay {money(p.amount, p.currency)}</button>
            <Link href="/orders" className="btn btn-ghost">Cancel</Link>
          </div>
        </>
      )}
    </section></div>
  );
}

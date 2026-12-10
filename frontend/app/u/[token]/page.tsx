'use client';

import Link from 'next/link';
import { use, useEffect, useState } from 'react';
import { Alert } from '../../../components/Icons';
import { ApiError, confirmUnsubscribe, getUnsubscribeInfo } from '../../../lib/api';

/** Public page: opening the link only shows a confirmation; nothing changes until the button is pressed. */
export default function UnsubscribePage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = use(params);
  const [info, setInfo] = useState<{ domain: string; alreadyUnsubscribed: boolean } | null>(null);
  const [invalid, setInvalid] = useState(false);
  const [done, setDone] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    getUnsubscribeInfo(token)
      .then(setInfo)
      .catch((e) => (e instanceof ApiError && e.status === 404 ? setInvalid(true) : setError('Something went wrong. Please try again.')));
  }, [token]);

  async function go() {
    setBusy(true);
    setError(null);
    try {
      await confirmUnsubscribe(token);
      setDone(true);
    } catch {
      setError('Something went wrong. Please try again.');
    }
    setBusy(false);
  }

  return (
    <main style={{ display: 'grid', placeItems: 'center', minHeight: '100dvh', padding: 24 }}>
      <section className="card glass center-msg" style={{ maxWidth: 480 }}>
        {invalid ? (
          <>
            <div className="big-ico"><Alert width={26} height={26} /></div>
            <h2>This link isn&apos;t valid</h2>
            <p className="sub">It may have been copied incompletely.</p>
          </>
        ) : done || info?.alreadyUnsubscribed ? (
          <>
            <h2 data-testid="unsub-done">You&apos;re unsubscribed</h2>
            <p className="sub">You won&apos;t be contacted through Linktuno again.</p>
          </>
        ) : info ? (
          <>
            <h2>Stop these emails?</h2>
            <p className="sub">
              You received a guest-post enquiry for <strong>{info.domain}</strong> sent through Linktuno. Unsubscribe and you won&apos;t be contacted again by anyone using it.
            </p>
            {error && <p className="hint error">{error}</p>}
            <div className="row"><button className="btn btn-primary btn-lg" disabled={busy} onClick={() => void go()}>{busy ? 'Working…' : 'Unsubscribe'}</button></div>
          </>
        ) : (
          <p className="sub">Loading…</p>
        )}
        <div className="row" style={{ marginTop: 18 }}><Link href="/" className="btn btn-ghost">Linktuno</Link></div>
      </section>
    </main>
  );
}

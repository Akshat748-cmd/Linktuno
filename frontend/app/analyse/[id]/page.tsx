'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { use, useEffect, useRef, useState } from 'react';
import { AnalysingCard } from '../../../components/AnalysingCard';
import { useAuth } from '../../../components/AuthModal';
import { CategoryPicker } from '../../../components/CategoryPicker';
import { Alert } from '../../../components/Icons';
import { Results } from '../../../components/Results';
import { ApiError, claimAnalysis, createAnalysis } from '../../../lib/api';
import { clearClaimToken, loadClaimToken, saveClaimToken } from '../../../lib/claim-token';
import { useAnalysis } from '../../../lib/useAnalysis';

export default function AnalysePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const router = useRouter();
  const { user, turnstileSiteKey } = useAuth();
  const { view, phase, refresh } = useAnalysis(id);
  const [retrying, setRetrying] = useState(false);
  const [retryError, setRetryError] = useState<string | null>(null);
  const [claimError, setClaimError] = useState<string | null>(null);
  const claimedKeyRef = useRef<string | null>(null);
  const wasUnlockedRef = useRef(false);

  useEffect(() => {
    if (view?.unlocked) wasUnlockedRef.current = true;
    if (!user && wasUnlockedRef.current) {
      wasUnlockedRef.current = false;
      claimedKeyRef.current = null;
      refresh();
    }
  }, [user, view?.unlocked, refresh]);

  useEffect(() => {
    if (!user || !view || view.unlocked) return;
    const token = loadClaimToken(id);
    if (!token) return;
    const attemptKey = `${id}:${user.id}:${token}`;
    if (claimedKeyRef.current === attemptKey) return;
    claimedKeyRef.current = attemptKey;

    let cancelled = false;
    setClaimError(null);
    claimAnalysis(id, token)
      .then(() => {
        clearClaimToken(id);
        if (!cancelled) refresh();
      })
      .catch((e) => {
        if (!cancelled) {
          setClaimError(e instanceof ApiError ? e.message : 'Could not unlock this analysis.');
        }
      });
    return () => {
      cancelled = true;
    };
  }, [id, user, view, refresh]);

  // Retry rule: re-poll the same analysis, unless it failed or the user asked for a fresh live re-check.
  async function startNew(fresh = false) {
    if (!view) return;
    if (!user && turnstileSiteKey) {
      router.push(`/?url=${encodeURIComponent(view.inputUrl)}`);
      return;
    }
    setRetrying(true);
    setRetryError(null);
    try {
      const res = await createAnalysis(view.inputUrl, undefined, fresh);
      saveClaimToken(res.analysisId, res.claimToken);
      router.push(`/analyse/${res.analysisId}`);
    } catch (e) {
      setRetryError(e instanceof ApiError ? e.message : 'Could not start a new analysis.');
      setRetrying(false);
    }
  }

  return (
    <div className="col">
      {phase === 'loading' && <AnalysingCard view={null} slow={false} />}
      {(phase === 'running' || phase === 'slow') && <AnalysingCard view={view} slow={phase === 'slow'} />}

      {phase === 'needs_category' && view && (
        <CategoryPicker analysisId={id} token={loadClaimToken(id) ?? ''} domain={view.analysedDomain} onDone={refresh} />
      )}

      {phase === 'done' && view && (
        <>
          {claimError && <p className="hint error" style={{ marginTop: 0, marginBottom: 14 }}>{claimError}</p>}
          {retryError && <p className="hint error" style={{ marginTop: 0, marginBottom: 14 }}>{retryError}</p>}
          <Results view={view} onNewAnalysis={() => startNew(false)} onRefreshFresh={() => startNew(true)} refreshing={retrying} />
        </>
      )}

      {phase === 'failed' && (
        <Problem
          title="We couldn't analyse that site"
          message={view?.error?.message ?? 'Something went wrong.'}
          primary={{ label: retrying ? 'Starting…' : 'Try again', onClick: () => startNew(false), disabled: retrying }}
          error={retryError}
        />
      )}

      {phase === 'timeout' && (
        <Problem
          title="This is taking longer than usual"
          message="Your analysis is still running in the background. Check again, or start over."
          primary={{ label: 'Check again', onClick: refresh }}
          error={null}
        />
      )}

      {phase === 'network' && (
        <Problem title="Connection problem" message="We can't reach the server right now." primary={{ label: 'Retry', onClick: refresh }} error={null} />
      )}

      {(phase === 'notfound' || phase === 'forbidden') && (
        <Problem
          title={phase === 'notfound' ? 'Analysis not found' : 'This analysis isn’t available here'}
          message="Results are kept for 24 hours on the device that started them. Run a new analysis to continue."
          primary={{ label: 'Start a new analysis', href: '/' }}
          error={null}
        />
      )}
    </div>
  );
}

function Problem(props: {
  title: string;
  message: string;
  primary: { label: string; onClick?: () => void; href?: string; disabled?: boolean };
  error: string | null;
}) {
  const { primary } = props;
  return (
    <section className="card glass center-msg">
      <div className="big-ico"><Alert width={26} height={26} /></div>
      <h2>{props.title}</h2>
      <p className="sub">{props.message}</p>
      {props.error && <p className="hint error" style={{ marginTop: 0 }}>{props.error}</p>}
      <div className="row">
        {primary.href ? (
          <Link href={primary.href} className="btn btn-primary btn-lg">{primary.label}</Link>
        ) : (
          <button className="btn btn-primary btn-lg" onClick={primary.onClick} disabled={primary.disabled}>{primary.label}</button>
        )}
        <Link href="/" className="btn btn-lg">Use a different site</Link>
      </div>
    </section>
  );
}

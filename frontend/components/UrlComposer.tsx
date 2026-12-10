'use client';

import { normalizeUrl } from '@linktuno/core';
import { useRouter } from 'next/navigation';
import { useMemo, useState, type FormEvent } from 'react';
import { ApiError, createAnalysis } from '../lib/api';
import { markFresh, saveClaimToken } from '../lib/claim-token';
import { ArrowUp, Check, Globe } from './Icons';

export function UrlComposer() {
  const router = useRouter();
  const [value, setValue] = useState('');
  const [busy, setBusy] = useState(false);
  const [serverError, setServerError] = useState<string | null>(null);

  // Client-side validation uses the exact same pure function as the server.
  const check = useMemo(() => (value.trim() ? normalizeUrl(value) : null), [value]);
  const valid = check?.ok === true;

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    if (!valid || busy) return;
    setBusy(true);
    setServerError(null);
    try {
      // Anonymous visitors will also send a Turnstile token here once the widget is wired (live mode).
      const { analysisId, claimToken } = await createAnalysis(value);
      saveClaimToken(analysisId, claimToken);
      markFresh(analysisId);
      router.push(`/analyse/${analysisId}`);
    } catch (err) {
      setServerError(err instanceof ApiError ? err.message : 'Something went wrong. Please try again.');
      setBusy(false);
    }
  }

  let hint: React.ReactNode = <span>No sign-up needed to see your first 3 matches.</span>;
  let hintClass = 'hint';
  if (serverError) {
    hint = serverError;
    hintClass = 'hint error';
  } else if (check && !check.ok) {
    hint = check.message;
    hintClass = 'hint error';
  } else if (check?.ok) {
    hint = (
      <>
        <Check width={16} height={16} style={{ color: 'var(--lagoon)' }} />
        <span>
          Ready to analyse <strong>{check.analysedDomain}</strong>
        </span>
      </>
    );
  }

  return (
    <form onSubmit={onSubmit} noValidate>
      <div className="composer glass">
        <span className="lead-icon"><Globe width={22} height={22} /></span>
        <label className="sr-only" htmlFor="site-url">Your website address</label>
        <input
          id="site-url"
          type="text"
          inputMode="url"
          autoComplete="url"
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          placeholder="yourwebsite.com"
          value={value}
          onChange={(e) => {
            setValue(e.target.value);
            setServerError(null);
          }}
          autoFocus
          maxLength={2048}
          aria-invalid={check ? !check.ok : undefined}
          aria-describedby="site-hint"
        />
        <button type="submit" className="send" disabled={!valid || busy} aria-label="Analyse my site">
          {busy ? <span className="spin" /> : <ArrowUp width={22} height={22} strokeWidth={2.4} />}
        </button>
      </div>
      <div id="site-hint" className={hintClass} aria-live="polite">{hint}</div>
    </form>
  );
}

'use client';

import { normalizeUrl } from '@linktuno/core';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { ApiError, createAnalysis } from '../lib/api';
import { markFresh, saveClaimToken } from '../lib/claim-token';
import { useAuth } from './AuthModal';
import { ArrowUp, Check, Globe } from './Icons';
import { TurnstileWidget } from './TurnstileWidget';

export function UrlComposer() {
  const router = useRouter();
  const { user, turnstileSiteKey } = useAuth();
  const [value, setValue] = useState('');
  const [busy, setBusy] = useState(false);
  const [serverError, setServerError] = useState<string | null>(null);
  const [captchaReset, setCaptchaReset] = useState(0);
  const captchaTokenRef = useRef<string | null>(null);
  const tokenWaiterRef = useRef<{ resolve: (t: string | null) => void } | null>(null);

  useEffect(() => {
    const prefill = new URLSearchParams(window.location.search).get('url');
    if (prefill) setValue(prefill);
    return () => {
      if (tokenWaiterRef.current) {
        tokenWaiterRef.current.resolve(null);
        tokenWaiterRef.current = null;
      }
    };
  }, []);

  const handleToken = useCallback((token: string | null) => {
    captchaTokenRef.current = token;
    if (token && tokenWaiterRef.current) {
      const waiter = tokenWaiterRef.current;
      tokenWaiterRef.current = null;
      waiter.resolve(token);
    }
  }, []);

  const handleCaptchaError = useCallback(() => {
    captchaTokenRef.current = null;
    if (tokenWaiterRef.current) {
      const waiter = tokenWaiterRef.current;
      tokenWaiterRef.current = null;
      waiter.resolve(null);
    }
  }, []);

  const waitForToken = useCallback((timeoutMs = 10_000) => {
    if (captchaTokenRef.current) return Promise.resolve(captchaTokenRef.current);
    return new Promise<string | null>((resolve) => {
      const timer = setTimeout(() => {
        if (tokenWaiterRef.current?.resolve === finish) tokenWaiterRef.current = null;
        resolve(null);
      }, timeoutMs);
      const finish = (tok: string | null) => {
        clearTimeout(timer);
        resolve(tok);
      };
      tokenWaiterRef.current = { resolve: finish };
    });
  }, []);

  // Client-side validation uses the exact same pure function as the server.
  const check = useMemo(() => (value.trim() ? normalizeUrl(value) : null), [value]);
  const valid = check?.ok === true;
  const needCaptcha = !user && Boolean(turnstileSiteKey);

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    if (!valid || busy) return;
    setBusy(true);
    setServerError(null);
    try {
      let token: string | undefined;
      if (needCaptcha) {
        token = captchaTokenRef.current ?? (await waitForToken(10_000)) ?? undefined;
        if (!token) {
          setServerError('Security check could not complete. Please refresh or try again.');
          captchaTokenRef.current = null;
          setCaptchaReset((n) => n + 1);
          setBusy(false);
          return;
        }
      }
      const { analysisId, claimToken } = await createAnalysis(value, token);
      saveClaimToken(analysisId, claimToken);
      markFresh(analysisId);
      router.push(`/analyse/${analysisId}`);
    } catch (err) {
      setServerError(err instanceof ApiError ? err.message : 'Something went wrong. Please try again.');
      if (needCaptcha) {
        captchaTokenRef.current = null;
        setCaptchaReset((n) => n + 1);
      }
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
        <button
          type="submit"
          className="send"
          disabled={!valid || busy}
          aria-label="Analyse my site"
        >
          {busy ? <span className="spin" /> : <ArrowUp width={22} height={22} strokeWidth={2.4} />}
        </button>
      </div>
      <div id="site-hint" className={hintClass} aria-live="polite">{hint}</div>
      {needCaptcha && turnstileSiteKey && (
        <div style={{ display: 'flex', justifyContent: 'center', marginTop: 12 }}>
          <TurnstileWidget
            siteKey={turnstileSiteKey}
            resetKey={captchaReset}
            onToken={handleToken}
            onError={handleCaptchaError}
          />
        </div>
      )}
    </form>
  );
}

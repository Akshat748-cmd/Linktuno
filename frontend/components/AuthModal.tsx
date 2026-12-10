'use client';

import type { UserView } from '@linktuno/shared-types';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
} from 'react';
import {
  ApiError,
  getMe,
  getProviders,
  login,
  logout as apiLogout,
  requestPasswordReset,
  signup,
  startGoogle,
} from '../lib/api';
import { Close, LinkIcon } from './Icons';

type Tab = 'signup' | 'login' | 'forgot';

interface AuthCtx {
  user: UserView | null;
  loading: boolean;
  open: (tab?: Tab) => void;
  logout: () => Promise<void>;
}

const Ctx = createContext<AuthCtx>({
  user: null,
  loading: true,
  open: () => undefined,
  logout: async () => undefined,
});

export const useAuth = () => useContext(Ctx);
export const useAuthModal = () => useContext(Ctx);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [tab, setTab] = useState<Tab | null>(null);
  const [user, setUser] = useState<UserView | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;
    getMe()
      .then((res) => {
        if (!cancelled) setUser(res.user);
      })
      .catch(() => {
        if (!cancelled) setUser(null);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const open = useCallback((t: Tab = 'signup') => setTab(t), []);

  const logout = useCallback(async () => {
    try {
      await apiLogout();
    } finally {
      setUser(null);
    }
  }, []);

  const handleSuccess = useCallback((nextUser: UserView) => {
    setUser(nextUser);
    setTab(null);
  }, []);

  const value = useMemo(() => ({ user, loading, open, logout }), [user, loading, open, logout]);

  return (
    <Ctx.Provider value={value}>
      {children}
      {tab && <AuthModal tab={tab} onTab={setTab} onClose={() => setTab(null)} onSuccess={handleSuccess} />}
    </Ctx.Provider>
  );
}

function AuthModal({
  tab,
  onTab,
  onClose,
  onSuccess,
}: {
  tab: Tab;
  onTab: (t: Tab) => void;
  onClose: () => void;
  onSuccess: (user: UserView) => void;
}) {
  const emailRef = useRef<HTMLInputElement>(null);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState(false);
  const [google, setGoogle] = useState(false);

  useEffect(() => {
    getProviders()
      .then((p) => setGoogle(p.google))
      .catch(() => setGoogle(false));
  }, []);

  useEffect(() => {
    emailRef.current?.focus();
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && !busy && onClose();
    document.addEventListener('keydown', onKey);
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.removeEventListener('keydown', onKey);
      document.body.style.overflow = prev;
    };
  }, [onClose, busy]);

  const isSignup = tab === 'signup';
  const isForgot = tab === 'forgot';

  function switchTab(next: Tab) {
    if (busy) return;
    setError(null);
    setSent(false);
    onTab(next);
  }

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    const trimmedEmail = email.trim();
    if (!trimmedEmail) {
      setError('Enter your email address.');
      return;
    }
    if (isForgot) {
      setBusy(true);
      setError(null);
      try {
        await requestPasswordReset(trimmedEmail);
        setSent(true);
      } catch (err) {
        setError(err instanceof ApiError ? err.message : 'Something went wrong. Please try again.');
      }
      setBusy(false);
      return;
    }
    if (isSignup && password.length < 8) {
      setError('Password must be at least 8 characters.');
      return;
    }
    if (!isSignup && !password) {
      setError('Enter your password.');
      return;
    }

    setBusy(true);
    setError(null);
    try {
      const res = isSignup ? await signup(trimmedEmail, password) : await login(trimmedEmail, password);
      onSuccess(res.user);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Something went wrong. Please try again.');
      setBusy(false);
    }
  }

  return (
    <div className="scrim" onMouseDown={(e) => e.target === e.currentTarget && !busy && onClose()}>
      <div className="modal glass" role="dialog" aria-modal="true" aria-labelledby="auth-title">
        <button
          type="button"
          className="btn btn-ghost close"
          style={{ width: 40, padding: 0 }}
          onClick={onClose}
          disabled={busy}
          aria-label="Close"
        >
          <Close width={18} height={18} />
        </button>
        <div className="brand-mark" style={{ marginBottom: 16 }}>
          <LinkIcon width={18} height={18} />
        </div>
        <h3 id="auth-title">{isForgot ? 'Reset your password' : isSignup ? 'Create your free account' : 'Welcome back'}</h3>
        <p>
          {isForgot
            ? "Enter your email and we'll send you a reset link."
            : isSignup
              ? 'Unlock the full list, set prices and send outreach.'
              : 'Log in to continue where you left off.'}
        </p>

        {!isForgot && (
        <div className="tabs" role="tablist">
          <button type="button" className="tab" role="tab" aria-selected={isSignup} onClick={() => switchTab('signup')}>
            Sign up
          </button>
          <button type="button" className="tab" role="tab" aria-selected={!isSignup} onClick={() => switchTab('login')}>
            Log in
          </button>
        </div>
        )}

        {isForgot && sent ? (
          <div className="auth-error" role="status" style={{ color: 'inherit' }}>
            If an account exists for that email, a reset link is on its way. It is valid for 1 hour.
          </div>
        ) : (
        <form onSubmit={onSubmit} noValidate>
          <label className="field">
            <span className="sr-only">Email</span>
            <input
              ref={emailRef}
              type="email"
              inputMode="email"
              autoComplete="email"
              placeholder="you@company.com"
              value={email}
              onChange={(e) => {
                setEmail(e.target.value);
                if (error) setError(null);
              }}
              disabled={busy}
              required
            />
          </label>
          {!isForgot && (
          <label className="field">
            <span className="sr-only">Password</span>
            <input
              type="password"
              autoComplete={isSignup ? 'new-password' : 'current-password'}
              placeholder={isSignup ? 'Password (min 8 characters)' : 'Password'}
              value={password}
              onChange={(e) => {
                setPassword(e.target.value);
                if (error) setError(null);
              }}
              disabled={busy}
              required
            />
          </label>
          )}
          {error && (
            <div className="auth-error" role="alert">
              {error}
            </div>
          )}
          <button type="submit" className="btn btn-primary" style={{ width: '100%' }} disabled={busy}>
            {isForgot
              ? busy ? 'Sending…' : 'Send reset link'
              : busy ? (isSignup ? 'Creating account…' : 'Logging in…') : isSignup ? 'Create account' : 'Log in'}
          </button>
          {tab === 'login' && (
            <button type="button" className="btn btn-ghost" style={{ width: '100%', marginTop: 8 }} onClick={() => switchTab('forgot')}>
              Forgot password?
            </button>
          )}
          {isForgot && (
            <button type="button" className="btn btn-ghost" style={{ width: '100%', marginTop: 8 }} onClick={() => switchTab('login')}>
              Back to log in
            </button>
          )}
          {google && !isForgot && (
            <button type="button" className="btn btn-ghost" style={{ width: '100%', marginTop: 8 }} onClick={() => void startGoogle()} disabled={busy}>
              Continue with Google
            </button>
          )}
        </form>
        )}
      </div>
    </div>
  );
}

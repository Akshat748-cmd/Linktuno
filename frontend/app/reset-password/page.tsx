'use client';

import Link from 'next/link';
import { useEffect, useState, type FormEvent } from 'react';
import { ApiError, resetPassword } from '../../lib/api';

export default function ResetPasswordPage() {
  const [token, setToken] = useState<string | null>(null);
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    if (params.get('error')) setError('This reset link is invalid or has expired. Request a new one.');
    setToken(params.get('token'));
  }, []);

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    if (busy || !token) return;
    if (password.length < 8) {
      setError('Password must be at least 8 characters.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await resetPassword(password, token);
      setDone(true);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Something went wrong. Please try again.');
    }
    setBusy(false);
  }

  return (
    <main style={{ display: 'grid', placeItems: 'center', minHeight: '100dvh', padding: 24 }}>
      <div className="modal glass" style={{ position: 'relative' }}>
        <h3>Choose a new password</h3>
        {done ? (
          <>
            <p>Your password was updated. All other sessions were signed out.</p>
            <Link href="/" className="btn btn-primary" style={{ width: '100%' }}>
              Continue to Linktuno
            </Link>
          </>
        ) : (
          <form onSubmit={onSubmit} noValidate>
            <label className="field">
              <span className="sr-only">New password</span>
              <input
                type="password"
                autoComplete="new-password"
                placeholder="New password (min 8 characters)"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                disabled={busy || !token}
              />
            </label>
            {error && (
              <div className="auth-error" role="alert">
                {error}
              </div>
            )}
            <button type="submit" className="btn btn-primary" style={{ width: '100%' }} disabled={busy || !token}>
              {busy ? 'Saving…' : 'Update password'}
            </button>
          </form>
        )}
      </div>
    </main>
  );
}

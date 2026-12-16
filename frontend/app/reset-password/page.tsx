'use client';

import Link from 'next/link';
import { useEffect, useState, type FormEvent } from 'react';
import { ApiError, resetPassword, takeResetReturn } from '../../lib/api';

export default function ResetPasswordPage() {
  const [token, setToken] = useState<string | null>(null);
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const [returnTo, setReturnTo] = useState('/');
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    if (params.get('error')) setError('This reset link is invalid or has expired. Request a new one.');
    setToken(params.get('token'));
    setReturnTo(takeResetReturn());
  }, []);

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    if (busy || !token) return;
    if (password.length < 8) {
      setError('Password must be at least 8 characters.');
      return;
    }
    if (password !== confirm) {
      setError('The two passwords do not match.');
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
        {!done && <p>Enter your new password twice to finish resetting.</p>}
        {done ? (
          <>
            <p>Your password was updated. All other sessions were signed out.</p>
            <Link href={returnTo} className="btn btn-primary" style={{ width: '100%' }}>
              {returnTo === '/' ? 'Continue to Linktuno' : 'Back to where you were'}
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
            <label className="field">
              <span className="sr-only">Confirm new password</span>
              <input
                type="password"
                autoComplete="new-password"
                placeholder="Confirm new password"
                value={confirm}
                onChange={(e) => setConfirm(e.target.value)}
                disabled={busy || !token}
              />
            </label>
            {!token && !error && <p className="sub">Open this page from the link in your reset email.</p>}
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

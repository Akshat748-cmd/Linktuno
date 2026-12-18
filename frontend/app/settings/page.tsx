'use client';

import type { ProfileView } from '@linktuno/shared-types';
import Link from 'next/link';
import { useEffect, useState, type FormEvent } from 'react';
import { useAuth } from '../../components/AuthModal';
import {
  ApiError,
  getProfile,
  requestPasswordReset,
  resendVerification,
  updateProfile,
} from '../../lib/api';

export default function SettingsPage() {
  const { user, loading, open } = useAuth();
  const [profile, setProfile] = useState<ProfileView | null>(null);
  const [senderName, setSenderName] = useState('');
  const [senderAddress, setSenderAddress] = useState('');
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [verifySent, setVerifySent] = useState(false);
  const [resetSent, setResetSent] = useState(false);
  const [secBusy, setSecBusy] = useState(false);
  const [secErr, setSecErr] = useState<string | null>(null);

  useEffect(() => {
    if (!user) return;
    let cancelled = false;
    getProfile()
      .then((p) => {
        if (cancelled) return;
        setProfile(p);
        setSenderName(p.senderName ?? '');
        setSenderAddress(p.senderAddress ?? '');
      })
      .catch((e) => {
        if (!cancelled) setError(e instanceof ApiError ? e.message : 'Could not load your profile.');
      });
    return () => {
      cancelled = true;
    };
  }, [user]);

  async function saveProfile(e: FormEvent) {
    e.preventDefault();
    const name = senderName.trim();
    const address = senderAddress.trim();
    if (!name || !address) {
      setError('Enter both your name and postal address.');
      return;
    }
    setSaving(true);
    setError(null);
    setSaved(false);
    try {
      const updated = await updateProfile({ senderName: name, senderAddress: address });
      setProfile(updated);
      setSaved(true);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not save your profile.');
    } finally {
      setSaving(false);
    }
  }

  async function sendVerification() {
    if (!user) return;
    setSecBusy(true);
    setSecErr(null);
    try {
      await resendVerification(user.email);
      setVerifySent(true);
    } catch (err) {
      setSecErr(err instanceof ApiError ? err.message : 'Could not send verification email.');
    } finally {
      setSecBusy(false);
    }
  }

  async function triggerReset() {
    if (!user) return;
    setSecBusy(true);
    setSecErr(null);
    try {
      await requestPasswordReset(user.email);
      setResetSent(true);
    } catch (err) {
      setSecErr(err instanceof ApiError ? err.message : 'Could not send password reset email.');
    } finally {
      setSecBusy(false);
    }
  }

  if (loading) return <div className="col"><section className="card glass"><p className="sub">Loading…</p></section></div>;
  if (!user) {
    return (
      <div className="col">
        <section className="card glass center-msg">
          <h2>Log in to manage settings</h2>
          <div className="row"><button className="btn btn-primary btn-lg" onClick={() => open('login')}>Log in</button></div>
        </section>
      </div>
    );
  }

  const isPro = profile?.plan === 'pro';

  return (
    <div className="col wide">
      <h1 className="res-title">Profile &amp; <span className="grad-text">settings</span></h1>
      <p className="res-sub">Manage your account verification, outreach sender identity, billing info, and password.</p>

      <section className="card glass">
        <h2>Account &amp; plan</h2>
        <dl className="kv" style={{ marginTop: 14 }}>
          <dt>Email address</dt>
          <dd style={{ display: 'flex', alignItems: 'center', justifyContent: 'flex-end', gap: 10, flexWrap: 'wrap' }}>
            <span>{user.email}</span>
            <span className={`chip ${user.emailVerified ? 'ok' : ''}`}>
              <span className="dot" />
              {user.emailVerified ? 'Verified' : 'Unverified'}
            </span>
          </dd>
          <dt>Plan</dt>
          <dd style={{ display: 'flex', alignItems: 'center', justifyContent: 'flex-end', gap: 10, flexWrap: 'wrap' }}>
            <span>{isPro ? 'Pro plan' : 'Free plan (top 12 sites per analysis)'}</span>
            {!isPro && <Link href="/upgrade" className="btn">Upgrade plan</Link>}
          </dd>
          {user.isOperator && (
            <>
              <dt>Role</dt>
              <dd style={{ display: 'flex', alignItems: 'center', justifyContent: 'flex-end', gap: 10 }}>
                <span>Operator access enabled</span>
                <Link href="/operator" className="btn">Open Operator</Link>
              </dd>
            </>
          )}
        </dl>
        {!user.emailVerified && (
          <div style={{ marginTop: 16 }}>
            <button type="button" className="btn" disabled={secBusy || verifySent} onClick={() => void sendVerification()}>
              {verifySent ? 'Verification email sent' : 'Resend verification email'}
            </button>
          </div>
        )}
      </section>

      <section className="card glass">
        <h2>Sender &amp; billing profile</h2>
        <p className="sub" style={{ marginBottom: 16 }}>
          Included in outreach emails you send (required for compliance) and on payment receipts.
        </p>
        <form onSubmit={saveProfile}>
          <label className="field">
            <span>Your name</span>
            <input
              value={senderName}
              onChange={(e) => {
                setSenderName(e.target.value);
                setSaved(false);
              }}
              placeholder="e.g. Asha Rao"
              maxLength={80}
            />
          </label>
          <label className="field">
            <span>Company / postal address</span>
            <textarea
              rows={3}
              value={senderAddress}
              onChange={(e) => {
                setSenderAddress(e.target.value);
                setSaved(false);
              }}
              placeholder="Street, city, postal code, country"
              maxLength={300}
            />
          </label>
          {error && <div className="auth-error">{error}</div>}
          {saved && <div className="notice" style={{ marginTop: 0, marginBottom: 12 }}>Profile saved.</div>}
          <button type="submit" className="btn btn-primary" disabled={saving}>
            {saving ? 'Saving…' : 'Save profile'}
          </button>
        </form>
      </section>

      <section className="card glass">
        <h2>Password &amp; security</h2>
        <p className="sub" style={{ marginBottom: 16 }}>
          Need to change your password? We&apos;ll email a 1-hour reset link to <strong>{user.email}</strong>.
        </p>
        {secErr && <div className="auth-error">{secErr}</div>}
        {resetSent && (
          <div className="notice" style={{ marginTop: 0, marginBottom: 14 }}>
            Password reset link sent to {user.email}.
          </div>
        )}
        <button type="button" className="btn" disabled={secBusy || resetSent} onClick={() => void triggerReset()}>
          {resetSent ? 'Reset link sent' : 'Reset password'}
        </button>
      </section>
    </div>
  );
}

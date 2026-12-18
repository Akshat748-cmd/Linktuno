'use client';

import type { ProfileView } from '@linktuno/shared-types';
import { useState, type FormEvent } from 'react';
import { ApiError, resendVerification, updateProfile } from '../lib/api';

interface Props {
  profile: ProfileView;
  onProfile: (p: ProfileView) => void;
}

const msg = (e: unknown) => (e instanceof ApiError ? e.message : 'Something went wrong. Please try again.');

/** Inline "before you can send" prompts: verify email and complete sender details. */
export function SendReadiness({ profile, onProfile }: Props) {
  const [name, setName] = useState(profile.senderName ?? '');
  const [address, setAddress] = useState(profile.senderAddress ?? '');
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<{ key: string; text: string } | null>(null);
  const [resent, setResent] = useState(false);

  const emailOk = profile.emailVerified;
  const profileOk = profile.profileComplete;

  if (emailOk && profileOk) return null;

  async function run(key: string, fn: () => Promise<void>) {
    setBusy(key);
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError({ key, text: msg(e) });
    }
    setBusy(null);
  }

  const saveProfile = (e: FormEvent) => {
    e.preventDefault();
    void run('profile', async () => onProfile(await updateProfile({ senderName: name.trim() || null, senderAddress: address.trim() || null })));
  };

  return (
    <section className="card glass readiness" aria-label="Before you can send">
      <h2>Before you can send</h2>
      <p className="sub">Two quick checks keep outreach legitimate and protect your sender reputation.</p>

      <div className={`ready-row ${emailOk ? 'ok' : ''}`}>
        <div className="ready-h"><span className="tick">{emailOk ? '✓' : '1'}</span> Verify your email</div>
        {!emailOk && (
          <div className="ready-b">
            <p>We sent a link to <strong>{profile.email}</strong>.</p>
            <div className="row" style={{ justifyContent: 'flex-start' }}>
              <button className="btn" disabled={resent || busy === 'email'} onClick={() => void run('email', async () => { await resendVerification(profile.email); setResent(true); })}>
                {resent ? 'Sent. Check your inbox' : 'Resend link'}
              </button>
              <button className="btn btn-ghost" onClick={() => window.location.reload()}>I&apos;ve verified</button>
            </div>
            {error?.key === 'email' && <div className="hint error">{error.text}</div>}
          </div>
        )}
      </div>

      <div className={`ready-row ${profileOk ? 'ok' : ''}`}>
        <div className="ready-h"><span className="tick">{profileOk ? '✓' : '2'}</span> Your sender details</div>
        {!profileOk && (
          <form className="ready-b" onSubmit={saveProfile}>
            <label className="field"><span className="sr-only">Your name</span>
              <input placeholder="Your name" value={name} maxLength={80} onChange={(e) => setName(e.target.value)} /></label>
            <label className="field"><span className="sr-only">Postal address</span>
              <input placeholder="Postal address (shown in the email footer)" value={address} maxLength={300} onChange={(e) => setAddress(e.target.value)} /></label>
            <button className="btn" type="submit" disabled={busy === 'profile' || !name.trim() || !address.trim()}>{busy === 'profile' ? 'Saving…' : 'Save'}</button>
            {error?.key === 'profile' && <div className="hint error">{error.text}</div>}
          </form>
        )}
      </div>
    </section>
  );
}

'use client';

import type { DomainView, ProfileView } from '@linktuno/shared-types';
import { useState, type FormEvent } from 'react';
import { addDomain, ApiError, resendVerification, updateProfile, verifyDomain } from '../lib/api';

interface Props {
  profile: ProfileView;
  analysedDomain: string;
  domain: DomainView | null;
  onProfile: (p: ProfileView) => void;
  onDomain: (d: DomainView) => void;
}

const msg = (e: unknown) => (e instanceof ApiError ? e.message : 'Something went wrong. Please try again.');

/** Inline "before you can send" prompts: verify email, complete profile, verify the analysed domain. */
export function SendReadiness({ profile, analysedDomain, domain, onProfile, onDomain }: Props) {
  const [name, setName] = useState(profile.senderName ?? '');
  const [address, setAddress] = useState(profile.senderAddress ?? '');
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<{ key: string; text: string } | null>(null);
  const [resent, setResent] = useState(false);

  const emailOk = profile.emailVerified;
  const profileOk = profile.profileComplete;
  const domainOk = Boolean(domain?.verified);
  if (emailOk && profileOk && domainOk) return null;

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
      <p className="sub">Three quick checks keep outreach legitimate and protect your sender reputation.</p>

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

      <div className={`ready-row ${domainOk ? 'ok' : ''}`}>
        <div className="ready-h"><span className="tick">{domainOk ? '✓' : '3'}</span> Prove you own {analysedDomain}</div>
        {!domainOk && (
          <div className="ready-b">
            {!domain ? (
              <button className="btn" disabled={busy === 'add'} onClick={() => void run('add', async () => onDomain(await addDomain(analysedDomain)))}>
                {busy === 'add' ? 'Adding…' : 'Get verification code'}
              </button>
            ) : (
              <>
                <p>Add <strong>one</strong> of these to {domain.domain}, then check:</p>
                <p className="muted">Meta tag in your home page&apos;s &lt;head&gt;:</p>
                <code className="codebox">{domain.methods.metaTag}</code>
                <p className="muted">or a text file at <code>{domain.methods.wellKnown.path}</code> containing:</p>
                <code className="codebox">{domain.methods.wellKnown.content}</code>
                <button className="btn" disabled={busy === 'verify'} onClick={() => void run('verify', async () => onDomain((await verifyDomain(domain.id)).domain))}>
                  {busy === 'verify' ? 'Checking…' : 'Check now'}
                </button>
              </>
            )}
            {(error?.key === 'add' || error?.key === 'verify') && <div className="hint error">{error.text}</div>}
          </div>
        )}
      </div>
    </section>
  );
}

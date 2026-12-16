'use client';

import type { DomainView, ProfileView } from '@linktuno/shared-types';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { addDomain, ApiError, resendVerification, updateProfile, verifyDomain } from '../lib/api';

interface Props {
  profile: ProfileView;
  analysedDomain: string;
  domain: DomainView | null;
  onProfile: (p: ProfileView) => void;
  onDomain: (d: DomainView) => void;
}

/** After a failed check we retry quietly (DNS changes take a few minutes). Kept under the server's 10 checks per 10 minutes. */
const AUTO_RECHECK_MS = 60_000;
const AUTO_RECHECK_MAX = 6;

const msg = (e: unknown) => (e instanceof ApiError ? e.message : 'Something went wrong. Please try again.');

/** Inline "before you can send" prompts: verify email, complete profile, verify the analysed domain. */
export function SendReadiness({ profile, analysedDomain, domain, onProfile, onDomain }: Props) {
  const [name, setName] = useState(profile.senderName ?? '');
  const [address, setAddress] = useState(profile.senderAddress ?? '');
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<{ key: string; text: string } | null>(null);
  const [resent, setResent] = useState(false);
  const [watching, setWatching] = useState(false);
  const [autoTries, setAutoTries] = useState(0);
  const onDomainRef = useRef(onDomain);
  onDomainRef.current = onDomain;

  const emailOk = profile.emailVerified;
  const profileOk = profile.profileComplete;
  const domainOk = Boolean(domain?.verified);

  useEffect(() => {
    if (!watching || !domain || domainOk) return;
    if (autoTries >= AUTO_RECHECK_MAX) {
      setWatching(false);
      return;
    }
    const t = setTimeout(() => {
      verifyDomain(domain.id)
        .then((r) => onDomainRef.current(r.domain))
        .catch(() => undefined)
        .finally(() => setAutoTries((n) => n + 1));
    }, AUTO_RECHECK_MS);
    return () => clearTimeout(t);
  }, [watching, autoTries, domain, domainOk]);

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
                <p>Do <strong>one</strong> of these for {domain.domain}, then check:</p>
                <p className="muted">Easiest if you manage DNS: add a <strong>{domain.methods.dns.type}</strong> record (no change to your website). Name <code>{domain.methods.dns.name}</code>, value:</p>
                <code className="codebox">{domain.methods.dns.value}</code>
                <p className="muted">or a meta tag in your home page&apos;s &lt;head&gt;:</p>
                <code className="codebox">{domain.methods.metaTag}</code>
                <p className="muted">or a text file at <code>{domain.methods.wellKnown.path}</code> containing:</p>
                <code className="codebox">{domain.methods.wellKnown.content}</code>
                <button
                  className="btn"
                  disabled={busy === 'verify'}
                  onClick={() => {
                    setAutoTries(0);
                    setWatching(true);
                    void run('verify', async () => onDomain((await verifyDomain(domain.id)).domain));
                  }}
                >
                  {busy === 'verify' ? 'Checking…' : 'Check now'}
                </button>
                {watching && <p className="muted" role="status">We will check again automatically every minute for a few minutes. DNS changes can take a few minutes; a meta tag or file works instantly.</p>}
              </>
            )}
            {(error?.key === 'add' || error?.key === 'verify') && <div className="hint error">{error.text}</div>}
          </div>
        )}
      </div>
    </section>
  );
}

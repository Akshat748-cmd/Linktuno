'use client';

import Link from 'next/link';
import { useState } from 'react';
import { resendVerification } from '../lib/api';
import { useAuth } from './AuthModal';
import { LinkIcon } from './Icons';

export function Nav() {
  const { user, loading, open, logout } = useAuth();
  const [resent, setResent] = useState(false);
  return (
    <header className="nav">
      <Link href="/" className="brand" aria-label="Linktuno home">
        <span className="brand-mark"><LinkIcon width={18} height={18} /></span>
        Linktuno
      </Link>
      <div className="nav-actions">
        {loading ? null : user ? (
          <>
            <span className="chip ok nav-user" title={user.email}>
              <span className="dot" />
              <span className="nav-email">{user.email}</span>
            </span>
            <Link href="/dashboard" className="btn btn-ghost">Dashboard</Link>
            <Link href="/orders" className="btn btn-ghost">Orders</Link>
            {!user.emailVerified && (
              <button
                className="btn btn-ghost hide-sm"
                disabled={resent}
                onClick={() => void resendVerification(user.email).then(() => setResent(true)).catch(() => undefined)}
              >
                {resent ? 'Verification sent' : 'Verify email'}
              </button>
            )}
            <button className="btn btn-ghost" onClick={() => void logout()}>Log out</button>
          </>
        ) : (
          <>
            <button className="btn btn-ghost hide-sm" onClick={() => open('login')}>Log in</button>
            <button className="btn" onClick={() => open('signup')}>Sign up</button>
          </>
        )}
      </div>
    </header>
  );
}

'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useEffect, useState, type ReactNode } from 'react';
import { resendVerification } from '../lib/api';
import { useAuth } from './AuthModal';
import { Footer } from './Footer';
import { Grid, LinkIcon, Lock, Menu, Plus, Receipt } from './Icons';
import { Nav } from './Nav';

const LINKS = [
  { href: '/dashboard', label: 'Dashboard', Icon: Grid },
  { href: '/orders', label: 'Orders', Icon: Receipt },
];

/** Signed-out visitors get a slim top bar; signed-in users get a ChatGPT-style sidebar with their workspace links. */
export function AppShell({ children }: { children: ReactNode }) {
  const { user, logout } = useAuth();
  const pathname = usePathname();
  const [open, setOpen] = useState(false);
  const [resent, setResent] = useState(false);
  useEffect(() => setOpen(false), [pathname]);

  if (!user) {
    return (
      <div className="guest-shell">
        <Nav />
        <main className="page">{children}</main>
        <Footer />
      </div>
    );
  }

  return (
    <div className="shell">
      <button className="shell-toggle" aria-label="Open menu" onClick={() => setOpen(true)}>
        <Menu width={20} height={20} />
      </button>
      {open && <div className="shell-scrim" onClick={() => setOpen(false)} />}
      <aside className={`sidebar${open ? ' open' : ''}`} aria-label="Main menu">
        <Link href="/" className="brand side-brand" aria-label="Linktuno home">
          <span className="brand-mark"><LinkIcon width={18} height={18} /></span>
          Linktuno
        </Link>
        <Link href="/" className="side-new"><Plus width={18} height={18} /> New analysis</Link>
        <nav className="side-nav">
          {LINKS.map(({ href, label, Icon }) => (
            <Link key={href} href={href} className={`side-link${pathname.startsWith(href) ? ' active' : ''}`}>
              <Icon width={18} height={18} /> {label}
            </Link>
          ))}
          {user.isOperator && (
            <Link href="/operator" className={`side-link${pathname.startsWith('/operator') ? ' active' : ''}`}>
              <Lock width={18} height={18} /> Operator
            </Link>
          )}
        </nav>
        <div className="side-foot">
          {!user.emailVerified && (
            <button
              className="side-link"
              disabled={resent}
              onClick={() => void resendVerification(user.email).then(() => setResent(true)).catch(() => undefined)}
            >
              {resent ? 'Verification sent' : 'Verify email'}
            </button>
          )}
          <button className="side-link" onClick={() => void logout()}>Log out</button>
          <div className="side-user" title={user.email}>
            <span className="side-avatar" aria-hidden="true">{user.email[0]}</span>
            <span className="side-email">{user.email}</span>
          </div>
        </div>
      </aside>
      <div className="shell-main">
        <main className="page">{children}</main>
        <Footer />
      </div>
    </div>
  );
}

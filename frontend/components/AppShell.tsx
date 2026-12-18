'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useEffect, useState, type ReactNode } from 'react';
import { listOrders, opListOrders, resendVerification, type OrderView } from '../lib/api';
import { money } from '../lib/orders-ui';
import { useAuth } from './AuthModal';
import { Footer } from './Footer';
import { CreditCard, Grid, HelpCircle, LinkIcon, Lock, LogOut, Menu, Plus, Receipt, ShieldCheck, Sliders, Sparkle } from './Icons';
import { Nav } from './Nav';

interface SidebarCounts {
  pendingQuotes: number;
  operatorPending: number;
  heldTotal: number;
  heldCurrency: OrderView['currency'];
}

const EMPTY_COUNTS: SidebarCounts = { pendingQuotes: 0, operatorPending: 0, heldTotal: 0, heldCurrency: 'USD' };

/** Signed-out visitors get a slim top bar; signed-in users get a structured SaaS sidebar. */
export function AppShell({ children }: { children: ReactNode }) {
  const { user, logout } = useAuth();
  const pathname = usePathname();
  const [open, setOpen] = useState(false);
  const [resent, setResent] = useState(false);
  const [counts, setCounts] = useState<SidebarCounts>(EMPTY_COUNTS);

  useEffect(() => setOpen(false), [pathname]);

  useEffect(() => {
    if (!user) {
      setCounts(EMPTY_COUNTS);
      return;
    }
    let cancelled = false;
    const loadCounts = async () => {
      const [ordersRes, opRes] = await Promise.all([
        listOrders().catch(() => null),
        user.isOperator ? opListOrders().catch(() => null) : Promise.resolve(null),
      ]);
      if (cancelled) return;
      const myOrders = ordersRes?.orders ?? [];
      const activeEscrow = myOrders.filter(
        (o) => o.kind === 'paid' && (o.status === 'held' || o.status === 'published' || o.status === 'verified') && (o.total ?? 0) > 0,
      );
      setCounts({
        pendingQuotes: myOrders.filter((o) => o.status === 'quoted').length,
        heldTotal: activeEscrow.reduce((sum, o) => sum + (o.total ?? 0), 0),
        heldCurrency: activeEscrow[0]?.currency ?? myOrders[0]?.currency ?? 'USD',
        operatorPending: (opRes?.orders ?? []).filter((o) => o.status === 'matched' || o.status === 'published').length,
      });
    };
    void loadCounts();
    return () => {
      cancelled = true;
    };
  }, [user?.id, user?.isOperator, pathname]);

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

        <div className="side-section">
          <div className="side-section-label">Workspace</div>
          <nav className="side-nav" aria-label="Workspace">
            <Link href="/dashboard" className={`side-link${pathname.startsWith('/dashboard') ? ' active' : ''}`}>
              <Grid width={18} height={18} />
              <span>Dashboard</span>
            </Link>
            <Link href="/orders" className={`side-link${pathname.startsWith('/orders') ? ' active' : ''}`}>
              <Receipt width={18} height={18} />
              <span>Orders</span>
              {counts.pendingQuotes > 0 && <span className="side-badge">{counts.pendingQuotes}</span>}
            </Link>
            <Link href="/payments" className={`side-link${pathname.startsWith('/payments') ? ' active' : ''}`}>
              <CreditCard width={18} height={18} />
              <span>Payments</span>
            </Link>
          </nav>
        </div>

        <div className="side-section">
          <div className="side-section-label">Account</div>
          <nav className="side-nav" aria-label="Account">
            <Link href="/settings" className={`side-link${pathname.startsWith('/settings') ? ' active' : ''}`}>
              <Sliders width={18} height={18} />
              <span>Settings</span>
            </Link>
            {user.isOperator && (
              <Link href="/operator" className={`side-link${pathname.startsWith('/operator') ? ' active' : ''}`}>
                <Lock width={18} height={18} />
                <span>Operator</span>
                {counts.operatorPending > 0 && <span className="side-badge">{counts.operatorPending}</span>}
              </Link>
            )}
            <Link href="/upgrade" className={`side-link${pathname.startsWith('/upgrade') ? ' active' : ''}`}>
              <Sparkle width={18} height={18} />
              <span>Upgrade plan</span>
            </Link>
          </nav>
        </div>

        <div className="side-foot">
          {counts.heldTotal > 0 && (
            <Link href="/payments" className="side-escrow" title="Active funds protected in Linktuno escrow">
              <ShieldCheck width={16} height={16} />
              <span className="side-escrow-label">In escrow</span>
              <span className="side-escrow-val">{money(counts.heldTotal, counts.heldCurrency)}</span>
            </Link>
          )}
          <Link href="/refunds" className={`side-link${pathname.startsWith('/refunds') ? ' active' : ''}`}>
            <HelpCircle width={18} height={18} />
            <span>Help &amp; refunds</span>
          </Link>
          {!user.emailVerified && (
            <button
              className="side-link"
              disabled={resent}
              onClick={() => void resendVerification(user.email).then(() => setResent(true)).catch(() => undefined)}
            >
              {resent ? 'Verification sent' : 'Verify email'}
            </button>
          )}
          <div className="side-user-row">
            <div className="side-user" title={user.email}>
              <span className="side-avatar-wrap" aria-hidden="true">
                <span className="side-avatar">{user.email[0]}</span>
                {user.emailVerified && <span className="side-verified-dot" />}
              </span>
              <div className="side-user-meta">
                <span className="side-email">{user.email}</span>
                <span className="side-user-sub">
                  {user.isOperator ? 'Operator' : user.emailVerified ? 'Verified account' : 'Email unverified'}
                </span>
              </div>
            </div>
            <button
              type="button"
              className="side-logout"
              aria-label="Log out"
              title="Log out"
              onClick={() => void logout()}
            >
              <LogOut width={17} height={17} />
            </button>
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

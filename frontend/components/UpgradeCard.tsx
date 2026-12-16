import Link from 'next/link';
import { Lock } from './Icons';

/** Shown after the last visible site when the plan hides the rest of the list. */
export function UpgradeCard({ locked, shown }: { locked: number; shown: number }) {
  if (locked <= 0) return null;
  return (
    <section className="card glass upgrade-card" aria-label="Upgrade to view the full list">
      <Lock width={22} height={22} style={{ color: 'var(--muted)' }} />
      <h3>You are viewing {shown} sites. {locked} more match your niche.</h3>
      <p className="muted">Upgrade to see the full list, their contacts and reach out to all of them.</p>
      <Link href="/upgrade" className="btn btn-primary btn-lg">Upgrade to view full list</Link>
    </section>
  );
}

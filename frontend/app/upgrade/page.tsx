import Link from 'next/link';
import { SUPPORT_EMAIL } from '../../lib/site';

export const metadata = { title: 'Upgrade · Linktuno' };

export default function Upgrade() {
  const mail = `mailto:${SUPPORT_EMAIL}?subject=${encodeURIComponent('Linktuno: upgrade to the full site list')}`;
  return (
    <div className="col">
      <h1 className="res-title">See the <span className="grad-text">full list</span></h1>
      <p className="res-sub">Free accounts see the top 12 matching sites for every analysis. The full plan unlocks the rest of the list so you can reach out to every site that ranks above you.</p>
      <section className="card glass upgrade-card">
        <ul className="muted" style={{ textAlign: 'left', margin: 0 }}>
          <li>Every matching site for each analysis, not just the first 12</li>
          <li>Contacts found for all of them</li>
          <li>Reach out to as many as you like, same escrow protection</li>
        </ul>
        <a className="btn btn-primary btn-lg" href={mail}>Request an upgrade</a>
        <p className="muted">Online plan checkout is coming soon. Send us a request and we will switch your account on.</p>
        <Link href="/" className="linklike">Back to Linktuno</Link>
      </section>
    </div>
  );
}

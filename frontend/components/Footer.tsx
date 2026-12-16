import Link from 'next/link';
import { SUPPORT_EMAIL } from '../lib/site';

export function Footer() {
  return (
    <footer className="site-footer">
      <span>© Linktuno</span>
      <nav aria-label="Legal">
        <Link href="/terms">Terms</Link>
        <Link href="/privacy">Privacy</Link>
        <Link href="/refunds">Refunds &amp; escrow</Link>
        <a href={`mailto:${SUPPORT_EMAIL}`}>Contact</a>
      </nav>
    </footer>
  );
}

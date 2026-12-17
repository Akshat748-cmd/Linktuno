import Link from 'next/link';
import { SUPPORT_EMAIL } from '../lib/site';

export function Footer() {
  return (
    <footer className="site-footer">
      <span>
        © Linktuno · Powered by{' '}
        <a
          href="https://appicsoftwares.com"
          target="_blank"
          rel="noopener noreferrer"
          style={{ fontWeight: 600, textDecoration: 'underline', textUnderlineOffset: 3 }}
        >
          Appic Softwares
        </a>
      </span>
      <nav aria-label="Legal">
        <Link href="/terms">Terms</Link>
        <Link href="/privacy">Privacy</Link>
        <Link href="/refunds">Refunds &amp; escrow</Link>
        <a href={`mailto:${SUPPORT_EMAIL}`}>Contact</a>
      </nav>
    </footer>
  );
}

import Link from 'next/link';

export function Footer() {
  return (
    <footer className="site-footer">
      <span>© Linktuno</span>
      <nav aria-label="Legal">
        <Link href="/terms">Terms</Link>
        <Link href="/privacy">Privacy</Link>
        <Link href="/refunds">Refunds &amp; escrow</Link>
      </nav>
    </footer>
  );
}

import Link from 'next/link';
import type { ReactNode } from 'react';

/** Shared shell for the policy pages. The banner stays until the company's lawyer has approved the text. */
export function LegalPage({ title, updated, children }: { title: string; updated: string; children: ReactNode }) {
  return (
    <div className="col wide">
      <Link href="/" className="back-link">← Home</Link>
      <h1 className="res-title">{title}</h1>
      <p className="res-sub">Last updated {updated}</p>
      <div className="hint" role="note">Draft for legal review. The company name, address and governing-law details marked in [brackets] must be filled in before launch.</div>
      <section className="card glass legal">{children}</section>
    </div>
  );
}

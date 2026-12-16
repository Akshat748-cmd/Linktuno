import Link from 'next/link';
import type { ReactNode } from 'react';

/** Shared shell for the policy pages. The note shows while the text still has [bracketed] placeholders; pass draft={false} once they are filled in. */
export function LegalPage({ title, updated, children, draft = true }: { title: string; updated: string; children: ReactNode; draft?: boolean }) {
  return (
    <div className="col wide">
      <Link href="/" className="back-link">← Home</Link>
      <h1 className="res-title">{title}</h1>
      <p className="res-sub">Last updated {updated}</p>
      {draft && <div className="hint" role="note">Details in [brackets] are filled in by the company before launch and the text is reviewed by its legal adviser.</div>}
      <section className="card glass legal">{children}</section>
    </div>
  );
}

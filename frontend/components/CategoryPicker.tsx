'use client';

import { CATEGORIES } from '@linktuno/core';
import { useState } from 'react';
import { ApiError, setCategory } from '../lib/api';

export function CategoryPicker({ analysisId, token, domain, onDone }: { analysisId: string; token: string; domain: string; onDone: () => void }) {
  const [selected, setSelected] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit() {
    if (!selected) return;
    setBusy(true);
    setError(null);
    try {
      await setCategory(analysisId, token, selected);
      onDone();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Could not save your choice.');
      setBusy(false);
    }
  }

  return (
    <section className="card glass">
      <span className="chip domain-pill">{domain}</span>
      <h2>What best describes your site?</h2>
      <p className="sub">We couldn&apos;t tell automatically. Pick the closest category and we&apos;ll carry on.</p>
      <div className="cat-grid" role="group" aria-label="Categories">
        {CATEGORIES.filter((c) => c.id !== 'uncategorised').map((c) => (
          <button key={c.id} className="cat" aria-pressed={selected === c.id} onClick={() => setSelected(c.id)}>
            {c.label}
          </button>
        ))}
      </div>
      {error && <div className="hint error" style={{ marginTop: 0, marginBottom: 12, justifyContent: 'flex-start' }}>{error}</div>}
      <button className="btn btn-primary btn-lg" disabled={!selected || busy} onClick={submit}>
        {busy ? 'Saving…' : 'Continue'}
      </button>
    </section>
  );
}

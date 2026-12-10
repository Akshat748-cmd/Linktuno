import { ANALYSIS_STEPS, STEP_LABELS, type AnalysisView } from '@linktuno/shared-types';
import { Check } from './Icons';

export function AnalysingCard({ view, slow }: { view: AnalysisView | null; slow: boolean }) {
  const activeIndex = view?.step ? ANALYSIS_STEPS.indexOf(view.step) : 0;
  const pct = Math.round(((Math.max(activeIndex, 0) + 0.5) / ANALYSIS_STEPS.length) * 100);
  return (
    <section className="card glass" aria-live="polite">
      <span className="chip domain-pill"><span className="dot" style={{ background: 'var(--lagoon)' }} />{view?.analysedDomain ?? 'your site'}</span>
      <h2>Analysing your site…</h2>
      <p className="sub">This takes about 10 seconds. You can keep this tab open.</p>
      <div className="progress" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100}>
        <div style={{ width: `${pct}%` }} />
      </div>
      <ol className="steps">
        {ANALYSIS_STEPS.map((s, i) => {
          const state = i < activeIndex ? 'done' : i === activeIndex ? 'active' : 'pending';
          return (
            <li key={s} className={`step ${state}`}>
              <span className="ico">{state === 'done' ? <Check width={14} height={14} /> : state === 'active' ? <span className="spin" /> : null}</span>
              {STEP_LABELS[s]}
            </li>
          );
        })}
      </ol>
      {slow && <div className="slow-note">Still working. Some sites take a little longer, and we&apos;ll keep going in the background.</div>}
    </section>
  );
}

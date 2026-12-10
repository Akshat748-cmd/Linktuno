'use client';

import type { AnalysisView } from '@linktuno/shared-types';
import { useCallback, useEffect, useState } from 'react';
import { ApiError, getAnalysis } from './api';
import { ANALYSIS_STEPS } from '@linktuno/shared-types';
import { freshSince, loadClaimToken, MIN_ANALYSING_MS } from './claim-token';

export type Phase = 'loading' | 'running' | 'slow' | 'timeout' | 'done' | 'failed' | 'needs_category' | 'notfound' | 'forbidden' | 'network';

const SLOW_AFTER_MS = 90_000;
const GIVE_UP_AFTER_MS = 5 * 60_000;

/** Polls an analysis. After 90s flags "slow", keeps polling until 5 min, then reports a timeout (the job keeps running server-side). */
export function useAnalysis(id: string) {
  const [view, setView] = useState<AnalysisView | null>(null);
  const [phase, setPhase] = useState<Phase>('loading');
  const [nonce, setNonce] = useState(0);
  const [shownStep, setShownStep] = useState(0);
  const refresh = useCallback(() => setNonce((n) => n + 1), []);

  useEffect(() => {
    const token = loadClaimToken(id);
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const startedAt = Date.now();
    const fresh = freshSince(id);
    const minUntil = fresh && Date.now() - fresh < MIN_ANALYSING_MS ? fresh + MIN_ANALYSING_MS : 0;
    const stepMs = MIN_ANALYSING_MS / ANALYSIS_STEPS.length;
    const stepTimer = minUntil
      ? setInterval(() => {
          const i = Math.min(ANALYSIS_STEPS.length - 1, Math.floor((Date.now() - (fresh ?? startedAt)) / stepMs));
          setShownStep(i);
        }, 300)
      : undefined;
    let failures = 0;

    const tick = async () => {
      try {
        const v = await getAnalysis(id, token);
        if (cancelled) return;
        failures = 0;
        setView(v);
        const wait = minUntil - Date.now();
        if (wait > 0 && v.status !== 'failed') {
          setPhase('running');
          timer = setTimeout(tick, wait);
          return;
        }
        if (stepTimer) clearInterval(stepTimer);
        setShownStep(ANALYSIS_STEPS.length - 1);
        if (v.status === 'done') return setPhase('done');
        if (v.status === 'failed') return setPhase('failed');
        if (v.status === 'needs_category') return setPhase('needs_category');
        const elapsed = Date.now() - startedAt;
        if (elapsed > GIVE_UP_AFTER_MS) return setPhase('timeout');
        setPhase(elapsed > SLOW_AFTER_MS ? 'slow' : 'running');
        timer = setTimeout(tick, elapsed > 30_000 ? 3000 : 1100);
      } catch (e) {
        if (cancelled) return;
        if (e instanceof ApiError && e.status === 404) return setPhase('notfound');
        if (e instanceof ApiError && e.status === 403) return setPhase('forbidden');
        failures += 1;
        if (failures >= 5) return setPhase('network');
        timer = setTimeout(tick, 2500);
      }
    };

    setPhase((p) => (p === 'loading' ? p : 'running'));
    void tick();
    return () => {
      cancelled = true;
      clearTimeout(timer);
      if (stepTimer) clearInterval(stepTimer);
    };
  }, [id, nonce]);

  const stepsView = view && shownStep > 0 && (view.status === 'queued' || view.status === 'running' || phase === 'running')
    ? { ...view, step: ANALYSIS_STEPS[Math.max(shownStep, view.step ? ANALYSIS_STEPS.indexOf(view.step) : 0)] ?? view.step }
    : view;
  return { view: stepsView, phase, refresh };
}

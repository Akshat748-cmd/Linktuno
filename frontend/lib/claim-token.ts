// The claim token lets an anonymous visitor resume/claim an analysis. 24h expiry is enforced server-side.
const key = (analysisId: string) => `linktuno.claim.${analysisId}`;

export function saveClaimToken(analysisId: string, token: string): void {
  try {
    localStorage.setItem(key(analysisId), token);
  } catch {
    /* storage blocked: the analysis still works for this tab via the URL, but cannot be resumed */
  }
}

export function loadClaimToken(analysisId: string): string | null {
  try {
    return localStorage.getItem(key(analysisId));
  } catch {
    return null;
  }
}

export function clearClaimToken(analysisId: string): void {
  try {
    localStorage.removeItem(key(analysisId));
  } catch {
    /* ignore */
  }
}

// A just-created analysis gets a minimum "analysing" screen time so the steps are readable (UX only, never sent to the server).
export const MIN_ANALYSING_MS = 8000;
const freshKey = (id: string) => `linktuno.fresh.${id}`;

export function markFresh(id: string): void {
  try {
    sessionStorage.setItem(freshKey(id), String(Date.now()));
  } catch {
    /* ignore */
  }
}

/** Returns the timestamp the analysis was created from this tab, or null for revisits. */
export function freshSince(id: string): number | null {
  try {
    const v = sessionStorage.getItem(freshKey(id));
    return v ? Number(v) : null;
  } catch {
    return null;
  }
}

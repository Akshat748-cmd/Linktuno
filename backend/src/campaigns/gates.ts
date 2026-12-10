import { isVerificationStale } from '@linktuno/core';
import type { SafeFetcher } from '@linktuno/net';
import type { AccountStore, UserDomain } from '../account-store';
import { checkDomainToken } from '../domains/check';
import type { AnalysisStore, StoredAnalysis } from '../store';

export type GateResult =
  | { ok: true; profile: { senderName: string; senderAddress: string }; analysis: StoredAnalysis; domains: UserDomain[] }
  | { ok: false; status: 403; code: 'EMAIL_NOT_VERIFIED' | 'PROFILE_INCOMPLETE' | 'DOMAIN_NOT_VERIFIED' | 'SENDING_SUSPENDED'; message: string };

/**
 * The checks every campaign must pass before it is created AND again before it is sent (FR-S1):
 * verified email, complete profile, not suspended, analysed domain verified (re-verified when older than 30 days).
 */
export async function checkSendGates(deps: {
  user: { id: string; emailVerified: boolean };
  analysis: StoredAnalysis;
  accounts: AccountStore;
  fetcher: SafeFetcher;
}): Promise<GateResult> {
  const { user, analysis, accounts, fetcher } = deps;
  if (!user.emailVerified) return { ok: false, status: 403, code: 'EMAIL_NOT_VERIFIED', message: 'Verify your email address before sending.' };
  const profile = await accounts.getProfile(user.id);
  if (!profile.senderName || !profile.senderAddress) {
    return { ok: false, status: 403, code: 'PROFILE_INCOMPLETE', message: 'Add your name and postal address in your profile before sending.' };
  }
  if (await accounts.isSendingSuspended(user.id)) {
    return { ok: false, status: 403, code: 'SENDING_SUSPENDED', message: 'Sending is paused for your account. Contact support.' };
  }
  const domains = await accounts.listDomains(user.id);
  const own = domains.find((d) => d.domain === analysis.analysedDomain);
  if (!own?.verifiedAt) {
    return { ok: false, status: 403, code: 'DOMAIN_NOT_VERIFIED', message: `Verify that you own ${analysis.analysedDomain} before sending.` };
  }
  if (isVerificationStale(own.verifiedAt)) {
    const result = await checkDomainToken(fetcher, own.domain, own.verifyToken);
    await accounts.recordCheck(own.id, result, new Date());
    if (result !== 'verified') {
      return { ok: false, status: 403, code: 'DOMAIN_NOT_VERIFIED', message: `We could not re-verify ${own.domain}. Check the verification tag is still on your site.` };
    }
  }
  return { ok: true, profile: { senderName: profile.senderName, senderAddress: profile.senderAddress }, analysis, domains };
}

export type { AnalysisStore };

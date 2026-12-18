import type {
  AnalysisView,
  ApiErrorBody,
  ClaimAnalysisResponse,
  CampaignView,
  CreateAnalysisResponse,
  CreateCampaignResponse,
  DomainView,
  ProfileView,
  TargetsPage,
  SessionResponse,
  UserView,
} from '@linktuno/shared-types';

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

async function request<T>(path: string, init: RequestInit = {}, token?: string | null): Promise<T> {
  let res: Response;
  try {
    res = await fetch(path, {
      ...init,
      credentials: 'same-origin',
      headers: {
        ...(init.body ? { 'content-type': 'application/json' } : {}),
        ...(token ? { 'x-claim-token': token } : {}),
      },
      cache: 'no-store',
    });
  } catch {
    throw new ApiError(0, 'NETWORK', "Can't reach the server. Check your connection.");
  }
  if (!res.ok) {
    let body: ApiErrorBody | null = null;
    try {
      body = (await res.json()) as ApiErrorBody;
    } catch {
      /* non-JSON error */
    }
    if (res.status === 429 && !body?.error?.message)
      throw new ApiError(429, 'RATE_LIMITED', 'Too many requests. Please wait a bit and try again.');
    throw new ApiError(res.status, body?.error?.code ?? 'ERROR', body?.error?.message ?? 'Something went wrong.');
  }
  return (await res.json()) as T;
}

export const createAnalysis = (url: string, captchaToken?: string, fresh?: boolean) =>
  request<CreateAnalysisResponse>('/api/analyses', {
    method: 'POST',
    body: JSON.stringify({ url, captchaToken, ...(fresh ? { fresh: true } : {}) }),
  });

export interface AnalysisSummaryView {
  id: string;
  analysedDomain: string;
  niche: string | null;
  category: string | null;
  status: string;
  createdAt: string;
  targetCount: number;
}
export const listMyAnalyses = () => request<{ analyses: AnalysisSummaryView[] }>('/api/analyses');

export const getAnalysis = (id: string, token?: string | null) => request<AnalysisView>(`/api/analyses/${id}`, {}, token);

export const setCategory = (id: string, token: string | null, category: string) =>
  request<{ ok: true }>(`/api/analyses/${id}/category`, { method: 'POST', body: JSON.stringify({ category }) }, token);

export const claimAnalysis = (id: string, claimToken: string) =>
  request<ClaimAnalysisResponse>(`/api/analyses/${id}/claim`, {
    method: 'POST',
    body: JSON.stringify({ claimToken }),
  });

const json = (body: unknown): RequestInit => ({ method: 'POST', body: JSON.stringify(body) });

interface AuthResult {
  user: UserView;
}

/** The page the user is on, as a same-site relative path. Email links send them back here instead of the home page. */
export function currentPath(): string {
  if (typeof window === 'undefined') return '/';
  const p = window.location.pathname + window.location.search;
  return p.startsWith('/') && !p.startsWith('//') && !p.startsWith('/reset-password') ? p : '/';
}

const RESET_RETURN_KEY = 'linktuno:after-reset';
const RESET_RETURN_MAX_AGE_MS = 2 * 60 * 60 * 1000;
/** Remember where a password reset was requested from; the reset page may open in another tab, so this lives in localStorage. */
export function rememberResetReturn(): void {
  try {
    localStorage.setItem(RESET_RETURN_KEY, JSON.stringify({ path: currentPath(), at: Date.now() }));
  } catch {
    /* storage unavailable: the reset page falls back to the home page */
  }
}
export function takeResetReturn(): string {
  try {
    const raw = localStorage.getItem(RESET_RETURN_KEY);
    localStorage.removeItem(RESET_RETURN_KEY);
    const v = raw ? (JSON.parse(raw) as { path?: unknown; at?: unknown }) : null;
    if (v && typeof v.path === 'string' && typeof v.at === 'number' && Date.now() - v.at < RESET_RETURN_MAX_AGE_MS && v.path.startsWith('/') && !v.path.startsWith('//')) return v.path;
  } catch {
    /* ignore */
  }
  return '/';
}

export const signup = async (email: string, password: string, captchaToken?: string): Promise<AuthResult> => {
  const name = email.split('@')[0] || 'User';
  await request(
    '/api/auth/sign-up/email',
    json({ email, password, name, callbackURL: currentPath(), ...(captchaToken ? { captchaToken } : {}) }),
  );
  return getMe().then((r) => ({ user: r.user as UserView }));
};

export const login = async (email: string, password: string): Promise<AuthResult> => {
  await request('/api/auth/sign-in/email', json({ email, password }));
  return getMe().then((r) => ({ user: r.user as UserView }));
};

export const logout = () => request<unknown>('/api/auth/sign-out', json({}));

export const requestPasswordReset = (email: string) => {
  rememberResetReturn();
  return request<unknown>('/api/auth/request-password-reset', json({ email, redirectTo: '/reset-password' }));
};

export const resetPassword = (newPassword: string, token: string) =>
  request<unknown>('/api/auth/reset-password', json({ newPassword, token }));

export const resendVerification = (email: string) =>
  request<unknown>('/api/auth/send-verification-email', json({ email, callbackURL: currentPath() }));

export const getProviders = () => request<{ google: boolean; turnstileSiteKey: string | null }>('/api/auth/providers');

export const startGoogle = async () => {
  const res = await request<{ url?: string }>('/api/auth/sign-in/social', json({ provider: 'google', callbackURL: currentPath() }));
  if (res.url) window.location.assign(res.url);
};

export const getMe = () => request<SessionResponse>('/api/auth/me');

export const getTargets = (id: string, page: number) => request<TargetsPage>(`/api/analyses/${id}/targets?page=${page}`);

export const getProfile = () => request<ProfileView>('/api/me');

export const updateProfile = (patch: { senderName?: string | null; senderAddress?: string | null }) =>
  request<ProfileView>('/api/me', { method: 'PATCH', body: JSON.stringify(patch) });

export const listDomains = () => request<{ domains: DomainView[] }>('/api/domains');

export const addDomain = (domain: string) => request<DomainView>('/api/domains', json({ domain }));

export const verifyDomain = (id: string) => request<{ verified: true; domain: DomainView }>(`/api/domains/${id}/verify`, json({}));

export const createCampaign = (body: unknown) => request<CreateCampaignResponse>('/api/campaigns', json(body));

export const sendCampaign = (id: string) =>
  request<{ queued: number; skipped: number; remaining: number; campaign: CampaignView | null }>(`/api/campaigns/${id}/send`, json({}));

export const getCampaign = (id: string) => request<CampaignView>(`/api/campaigns/${id}`);

export const getUnsubscribeInfo = (token: string) =>
  request<{ domain: string; alreadyUnsubscribed: boolean }>(`/api/unsubscribe/${encodeURIComponent(token)}`);

export const confirmUnsubscribe = (token: string) => request<{ ok: true }>(`/api/unsubscribe/${encodeURIComponent(token)}`, json({}));

// ───────── marketplace (wallet, orders, operator) ─────────
export type OrderStatus =
  | 'matched' | 'contacted' | 'quoted' | 'approved' | 'held' | 'published' | 'verified' | 'released'
  | 'declined' | 'expired' | 'cancelled' | 'failed_verification' | 'refunded';

export type OrderKind = 'paid' | 'exchange' | 'free';

export interface OrderView {
  id: string;
  domain: string;
  kind: OrderKind;
  status: OrderStatus;
  currency: 'INR' | 'USD';
  /** Minor units (paise / cents). */
  publisherPrice: number | null;
  fee: number | null;
  total: number | null;
  budget: number | null;
  exchangeUrls: string[];
  pitchTopics: string[];
  sampleUrls: string[];
  acceptedTopic: string | null;
  anchorText: string | null;
  articleBrief: string | null;
  liveUrl: string | null;
  targetUrl: string | null;
  createdAt?: string;
}
export interface PaymentHistoryItem {
  id: string;
  orderId: string | null;
  orderDomain: string | null;
  orderStatus: string | null;
  publisherPrice: number | null;
  fee: number | null;
  provider: string;
  providerRef: string | null;
  amount: number;
  currency: 'INR' | 'USD';
  status: 'created' | 'succeeded' | 'failed' | 'refunded';
  createdAt: string;
}
export interface OrderEventView { from: OrderStatus | null; to: OrderStatus; actor: string; note: string | null; at: string }
export interface WalletView { currency: 'INR' | 'USD'; available: number; held: number; demoTopUp: boolean; checkout: boolean; perOrderCheckout?: boolean; allowCustomOutreachEmail?: boolean; minTopUp: number; maxTopUp: number }
export interface OrderMessageView { direction: 'in' | 'out'; from?: string | null; subject: string; body: string; at: string }

export interface PublisherReplyCardView {
  orderId: string;
  domain: string;
  customerDomain: string;
  kind: OrderKind;
  status: OrderStatus;
  currency: 'INR' | 'USD';
  targetUrl: string | null;
  exchangeUrls: string[];
  pitchTopics: string[];
  sampleUrls: string[];
  acceptedTopic: string | null;
  anchorText: string | null;
  articleBrief: string | null;
  publisherPrice: number | null;
  liveUrl?: string | null;
  /** True when payout details are already saved for this site (null when payouts are not enabled). */
  payoutOnFile?: boolean | null;
}

export type PayoutDetailsBody =
  | { method: 'bank'; accountHolder: string; bankName: string; accountNumber: string; routingCode: string; country: string; pan?: string; gstin?: string }
  | { method: 'paypal'; paypalEmail: string; pan?: string; gstin?: string };
export interface PayableView {
  domain: string;
  currency: 'INR' | 'USD';
  owed: number;
  cooling: number;
  eligible: number;
  nextEligibleAt: string | null;
  details: PayoutDetailsBody | null;
}

export const getTopicIdeas = (analysisId: string) =>
  request<{ topics: string[] }>(`/api/analyses/${analysisId}/topic-ideas`, json({}));

export const getWallet = () => request<WalletView>('/api/wallet');
export const listPayments = () => request<{ payments: PaymentHistoryItem[] }>('/api/payments');
export const topUpWallet = (amount: number) => request<{ available: number }>('/api/wallet/top-up', json({ amount }));
export const startCheckout = (amount: number) => request<{ paymentId: string; checkoutUrl: string }>('/api/wallet/checkout', json({ amount }));
export const getPayment = (id: string) => request<{ id: string; status: 'created' | 'succeeded' | 'failed' | 'refunded'; amount: number; currency: 'INR' | 'USD'; provider: string }>(`/api/payments/${id}`);
export const capturePayment = (id: string) =>
  request<{ id: string; status: 'created' | 'succeeded' | 'failed' | 'refunded'; amount: number; currency: 'INR' | 'USD'; provider: string }>(
    `/api/payments/${id}/capture`,
    json({}),
  );
export const startOrderCheckout = (id: string) => request<{ paymentId: string; checkoutUrl: string }>(`/api/orders/${id}/checkout`, json({}));
export const mockCompletePayment = (id: string) => request<{ status: string }>(`/api/payments/${id}/mock-complete`, json({}));
export const placeOrders = (body: {
  analysisId: string;
  targetIds: string[];
  kind: OrderKind;
  targetUrl: string;
  budgets: Record<string, number>;
  customEmails?: Record<string, string>;
  exchangeUrls: string[];
  pitchTopics?: string[];
  sampleUrls?: string[];
  anchorText?: string;
  articleBrief?: string;
}) => request<{ orders: OrderView[] }>('/api/orders', json(body));
export const listOrders = () => request<{ orders: OrderView[] }>('/api/orders');
export const getOrder = (id: string) => request<{ order: OrderView; events: OrderEventView[] }>(`/api/orders/${id}`);
export const approveOrder = (id: string) => request<{ order: OrderView }>(`/api/orders/${id}/approve`, json({}));
export const updateOrderBrief = (id: string, brief: { anchorText: string | null; articleBrief: string | null }) =>
  request<{ order: OrderView }>(`/api/orders/${id}/brief`, { method: 'PATCH', body: JSON.stringify(brief) });
export const cancelOrder = (id: string) => request<{ order: OrderView }>(`/api/orders/${id}/cancel`, json({}));

export const getPublisherReplyCard = (orderId: string, sig: string) =>
  request<PublisherReplyCardView>(`/api/outreach/reply/${encodeURIComponent(orderId)}/${encodeURIComponent(sig)}`);
export const submitPublisherReplyCard = (orderId: string, sig: string, body: unknown) =>
  request<{ ok: true; order: OrderView }>(`/api/outreach/reply/${encodeURIComponent(orderId)}/${encodeURIComponent(sig)}`, json(body));

export const opListOrders = (status?: OrderStatus) => request<{ orders: OrderView[] }>(`/api/operator/orders${status ? `?status=${status}` : ''}`);
export const opMessages = (id: string) => request<{ messages: OrderMessageView[]; replyUrl?: string }>(`/api/operator/orders/${id}/messages`);
export const opAction = (id: string, action: 'contacted' | 'quote' | 'published' | 'verify' | 'decline' | 'refund', body: unknown = {}) =>
  request<{ order: OrderView }>(`/api/operator/orders/${id}/${action}`, json(body));

export const savePublisherPayout = (orderId: string, sig: string, body: PayoutDetailsBody) =>
  request<{ ok: true }>(`/api/outreach/payout/${encodeURIComponent(orderId)}/${encodeURIComponent(sig)}`, json(body));
export const opPayables = () => request<{ payables: PayableView[] }>('/api/operator/payouts');
export const opMarkPaid = (body: { domain: string; amount: number; reference: string }) =>
  request<{ ok: true; applied: boolean }>('/api/operator/payouts/paid', json(body));

export interface QuotaStatusView {
  key: 'serp' | 'email' | 'llm' | 'db';
  label: string;
  unit: string;
  window: 'day' | 'month' | 'total' | 'gauge';
  windowLabel: string;
  used: number;
  limit: number;
  remaining: number;
  pct: number;
  level: 'ok' | 'warn50' | 'warn75' | 'critical90';
}
export interface QuotaSnapshotView {
  recipients: string[];
  thresholds: number[];
  quotas: QuotaStatusView[];
}
export const opQuotas = () => request<QuotaSnapshotView>('/api/operator/quotas');
export const opSendTestQuotaAlert = () => request<{ ok: true; sentTo: string[] }>('/api/operator/quotas/test', json({}));

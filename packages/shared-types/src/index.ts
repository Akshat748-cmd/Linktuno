import { CATEGORY_IDS } from '@linktuno/core';
import { z } from 'zod';

export const ANALYSIS_STEPS = ['fetching_site', 'detecting_niche', 'finding_competitors', 'finding_contacts'] as const;
export type AnalysisStep = (typeof ANALYSIS_STEPS)[number];

export const STEP_LABELS: Record<AnalysisStep, string> = {
  fetching_site: 'Fetching your site',
  detecting_niche: 'Detecting your niche',
  finding_competitors: 'Finding sites in your niche',
  finding_contacts: 'Finding contacts',
};

export const AnalysisStatusSchema = z.enum(['queued', 'running', 'needs_category', 'done', 'failed']);
export type AnalysisStatusValue = z.infer<typeof AnalysisStatusSchema>;

export const ANALYSIS_ERROR_CODES = ['UNREACHABLE', 'BOT_BLOCKED', 'JS_ONLY', 'INTERNAL'] as const;
export type AnalysisErrorCode = (typeof ANALYSIS_ERROR_CODES)[number];

// ---- requests ----
export const ValidateUrlRequest = z.object({ url: z.string().max(4096) });
export const CreateAnalysisRequest = z.object({
  url: z.string().max(4096),
  captchaToken: z.string().max(4096).optional(),
  /** Bypass the 24h domain cache and run a fresh live SERP + contact check. */
  fresh: z.boolean().optional(),
});
export const SetCategoryRequest = z.object({ category: z.enum(CATEGORY_IDS) });
const noLineBreaks = (v: string) => !/[\r\n\u2028\u2029]/.test(v);
export const UpdateProfileRequest = z
  .object({
    senderName: z.string().trim().min(1, 'Enter your name.').max(80).refine(noLineBreaks, 'No line breaks.').nullable(),
    senderAddress: z.string().trim().min(1).max(300).refine((v) => !/[\u2028\u2029]/.test(v), 'Invalid characters.').nullable(),
  })
  .partial()
  .strict();
export const AddDomainRequest = z.object({ domain: z.string().trim().min(1).max(253) }).strict();
export const SignupRequest = z.object({
  email: z.string().trim().email('Enter a valid email address.').max(320),
  password: z.string().min(8, 'Password must be at least 8 characters.').max(128, 'Password is too long.'),
});
export const LoginRequest = z.object({
  email: z.string().trim().email('Enter a valid email address.').max(320),
  password: z.string().min(1, 'Enter your password.').max(128),
});
export const ClaimAnalysisRequest = z.object({
  claimToken: z.string().min(1).max(512),
});

// ---- responses ----
export interface UserView {
  id: string;
  email: string;
  emailVerified: boolean;
  isOperator?: boolean;
}

export interface AuthResponse {
  user: UserView;
}

export interface SessionResponse {
  user: UserView | null;
}

export interface ClaimAnalysisResponse {
  ok: true;
}

export interface ValidateUrlResponse {
  valid: boolean;
  normalizedUrl?: string;
  analysedDomain?: string;
  reason?: string;
  message?: string;
}

export interface CreateAnalysisResponse {
  analysisId: string;
  claimToken: string;
}

export type SiteTypeValue = 'competitor' | 'blog' | 'listicle' | 'directory' | 'other';

export interface PublisherCatalogHint {
  acceptsPaid: boolean;
  paidPriceMinor: number | null;
  currency: 'INR' | 'USD';
  acceptsExchange: boolean;
  acceptsFree: boolean;
  turnaroundDays: number | null;
}

/** Plaintext contact emails are NEVER part of any view. Only availability, masked hint + source. */
export interface TargetView {
  id: string;
  domain: string;
  title: string;
  nicheLabel: string;
  category: string;
  categoryLabel: string;
  siteType: SiteTypeValue;
  metrics: Record<string, number | string>;
  /** Search phrases this site ranks for (best first) and the industries it says it works in. */
  rankingKeywords: { keyword: string; position: number; yourPosition: number | null }[];
  /** Real count of ranking keywords; larger than rankingKeywords.length when the preview is trimmed. */
  rankingKeywordsTotal?: number;
  industries: { id: string; label: string }[];
  acceptsGuestPosts: boolean | null;
  contactAvailable: boolean;
  /** Masked mailbox preview (e.g. `ed***@site.com`) so users trust the contact without exposing raw emails. */
  contactMask: string | null;
  /** pending = lookup still running (only for an owner's list right after claim). */
  contactStatus: 'pending' | 'found' | 'none' | 'error';
  contactSource: string | null;
  /** Present when this publisher has already replied once and opted into the Linktuno catalog. */
  catalog?: PublisherCatalogHint | null;
}

export const TARGETS_PAGE_SIZE = 20;

export interface TargetsPage {
  items: TargetView[];
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
  /** Targets in the whole analysis that have a usable contact (selectable). */
  selectable: number;
  /** Sites beyond the plan's limit that are not included in `items`/`total`. */
  lockedCount?: number;
  /** Targets whose contact lookup is still running; the client polls while this is > 0. */
  pending: number;
}

export interface AnalysisView {
  id: string;
  status: AnalysisStatusValue;
  step: AnalysisStep | null;
  inputUrl: string;
  analysedDomain: string;
  /** Set when the site redirected to a different registrable domain. */
  redirectedFrom: string | null;
  niche: string | null;
  category: string | null;
  categoryLabel: string | null;
  /** Authority / rank of the user's own analysed domain (used for link-exchange peer matching). */
  ownRank: number | null;
  /** Google search phrases checked during competitor/publisher discovery. */
  checkedKeywords?: string[];
  /** How many of the checked keywords the user's own site appeared on in Google's top results (null when unknown). */
  ownKeywordsRanked?: number | null;
  needsCategory: boolean;
  error: { code: AnalysisErrorCode; message: string } | null;
  competitors: TargetView[];
  totalFound: number;
  /** Sites hidden behind a plan upgrade (signed-in owner on the free plan). */
  lockedCount?: number;
  unlocked: boolean;
  /** True while PROVIDER_MODE=mock so the UI can label demo data. */
  demoData: boolean;
}

export interface ApiErrorBody {
  error: { code: string; message: string; reason?: string };
}

export interface ProfileView {
  email: string;
  emailVerified: boolean;
  senderName: string | null;
  senderAddress: string | null;
  /** Name and postal address are both set (required to send). */
  profileComplete: boolean;
  plan?: 'free' | 'pro';
}

export interface DomainView {
  id: string;
  domain: string;
  verified: boolean;
  verifiedAt: string | null;
  lastCheckedAt: string | null;
  verifyToken: string;
  methods: { metaTag: string; wellKnown: { path: string; content: string }; dns: { type: 'TXT'; name: string; value: string } };
}

// ───────────── campaigns (screen 6) ─────────────
const priceInput = z.union([z.string().max(20), z.number()]);

export const CreateCampaignRequest = z
  .object({
    analysisId: z.string().uuid(),
    currency: z.enum(['INR', 'USD']),
    targets: z
      .array(z.object({ targetId: z.string().uuid(), price: priceInput.nullable().optional() }).strict())
      .min(1, 'Select at least one site.')
      .max(500),
    /** category id -> default price for targets without their own price */
    categoryDefaults: z.record(z.string().max(60), priceInput).default({}),
    subject: z.string().max(1000),
    body: z.string().max(10_000),
    linkExchange: z
      .object({ enabled: z.boolean(), urls: z.array(z.string().max(500)).max(10) })
      .default({ enabled: false, urls: [] }),
  })
  .strict();
export type CreateCampaignRequestBody = z.infer<typeof CreateCampaignRequest>;

export interface CampaignTargetView {
  targetId: string;
  domain: string;
  priceMinor: number;
  status: string;
}

export interface CampaignView {
  id: string;
  analysisId: string;
  status: 'draft' | 'sending' | 'completed';
  currency: 'INR' | 'USD';
  subject: string;
  body: string;
  linkExchange: { enabled: boolean; urls: string[] };
  targets: CampaignTargetView[];
  counts: Record<string, number>;
  /** Sum of prices of recipients that will actually be contacted (duplicates excluded). */
  totalOfferedMinor: number;
}

export interface CreateCampaignResponse {
  campaign: CampaignView;
  /** Rendered with the first recipient's values and the fixed footer. */
  sample: { subject: string; text: string };
  quota: { cap: number; remaining: number };
  /** Selected targets dropped as duplicates of another recipient address. */
  duplicates: number;
}

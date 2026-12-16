/** A search phrase a target site ranks for. `yourPosition` is null when the customer does not rank in the top results for it. */
export interface RankingKeyword {
  keyword: string;
  position: number;
  yourPosition: number | null;
}

export interface TargetDetails {
  /** Keywords the site ranks for, best first (those where it beats the customer come first). */
  rankingKeywords?: RankingKeyword[];
  /** Industry ids (see core INDUSTRIES) read from the site's own homepage. */
  industries?: string[];
  /** Site role for outreach routing: blog, listicle, directory, competitor, or other. */
  siteType?: 'competitor' | 'blog' | 'listicle' | 'directory' | 'other';
  /** Pre-masked contact preview (e.g. `ed***@domain.com`) so API reads never need to decrypt `contact_email_enc`. */
  contactMask?: string | null;
}

export interface Candidate {
  details?: TargetDetails;
  domain: string;
  title: string;
  nicheLabel: string;
  category: string;
  metrics: Record<string, number | string>;
  acceptsGuestPosts: boolean | null;
}

export interface SerpProvider {
  /** True when the source searches by the user's own keywords; the pipeline then derives them (model or heuristics). */
  readonly needsKeywords?: boolean;
  findCompetitors(q: { niche: string; category: string; ownDomain: string; limit: number; keywords?: string[] }): Promise<Candidate[]>;
}

export interface Contact {
  email: string;
  source: 'hunter' | 'contact_page';
  /** The page the address was read from (contact_page source only). */
  pageUrl?: string;
}

export interface ContactProvider {
  findContact(domain: string): Promise<Contact | null>;
}

export interface CaptchaProvider {
  verify(token: string | undefined, remoteIp: string): Promise<boolean>;
}

export interface OutboundEmail {
  to: string;
  replyTo: string;
  subject: string;
  text: string;
  html?: string;
  headers: Record<string, string>;
}

export interface EmailProvider {
  send(msg: OutboundEmail, opts: { idempotencyKey: string }): Promise<{ messageId: string }>;
}

export interface Providers {
  /** Optional authority lookup (rank / spam score). null/absent = candidates are shown without metrics. */
  metrics?: import('./metrics').MetricsProvider | null;
  serp: SerpProvider;
  contacts: ContactProvider;
  captcha: CaptchaProvider;
  email: EmailProvider;
  /** Optional chat model for keyword extraction and site labelling. null/absent = built-in heuristics only. */
  llm?: import('./llm').LlmProvider | null;
  /** True when any provider is a deterministic fake. The UI labels results as demo data. */
  isMock: boolean;
}

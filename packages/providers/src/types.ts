export interface Candidate {
  domain: string;
  title: string;
  nicheLabel: string;
  category: string;
  metrics: Record<string, number | string>;
  acceptsGuestPosts: boolean | null;
}

export interface SerpProvider {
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
  headers: Record<string, string>;
}

export interface EmailProvider {
  send(msg: OutboundEmail, opts: { idempotencyKey: string }): Promise<{ messageId: string }>;
}

export interface Providers {
  serp: SerpProvider;
  contacts: ContactProvider;
  captcha: CaptchaProvider;
  email: EmailProvider;
  /** Optional chat model for keyword extraction and site labelling. null/absent = built-in heuristics only. */
  llm?: import('./llm').LlmProvider | null;
  /** True when any provider is a deterministic fake. The UI labels results as demo data. */
  isMock: boolean;
}

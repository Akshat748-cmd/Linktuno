import { registrableDomain, sameRegistrableDomain } from '@linktuno/core';
import { SafeFetchError, type SafeFetcher } from '@linktuno/net';
import { extractEmails, rankEmails } from './emails';
import { RobotsRules } from './robots';
import type { Contact, ContactProvider } from './types';

declare module './types' {
  interface Contact {
    /** True when the discovered contact page (or a live fetched path) is an editorial/contributor URL. */
    acceptsGuestPosts?: boolean;
  }
  interface TargetDetails {
    /** Public page URL where the contact address was found. */
    contactPageUrl?: string;
  }
}

/** Pages that usually carry a contact address, most promising first. */
export const CONTACT_PATHS = ['/write-for-us', '/contact', '/contact-us', '/guest-post', '/contribute', '/advertise', '/about', '/'];

const EDITORIAL_CONTACT_PATH_RE = /\/(write-for-us|guest-post|contribute|advertise|media-kit|sponsored)(?:\/|$)/i;

export function isEditorialContactPath(urlOrPath: string | undefined): boolean {
  if (!urlOrPath) return false;
  try {
    const pathname = /^https?:\/\//i.test(urlOrPath) ? new URL(urlOrPath).pathname : urlOrPath;
    return EDITORIAL_CONTACT_PATH_RE.test(pathname);
  } catch {
    return EDITORIAL_CONTACT_PATH_RE.test(urlOrPath);
  }
}

export interface SiteContactOptions {
  fetcher: SafeFetcher;
  /** MX lookup; true when the mail domain can receive mail. Defaults to "assume yes" (tests, offline). */
  hasMx?: (domain: string) => Promise<boolean>;
  /** Our crawler's robots.txt product token, e.g. "LinktunoBot". */
  agentToken?: string;
  /** Hard cap on pages fetched per site (default 5). */
  maxPages?: number;
  paths?: string[];
  /** Stop opening more pages after this long per site (default 12 s): one slow site must not hold up a whole analysis. */
  deadlineMs?: number;
}

/**
 * Finds a contact address by reading the target site's own public pages. No vendor, no guessing: an address is
 * returned only if it is literally on a page we fetched (robots.txt respected), on a domain that accepts mail.
 */
export class SiteContactProvider implements ContactProvider {
  constructor(private readonly opts: SiteContactOptions) {}

  async findContact(domain: string): Promise<Contact | null> {
    const { fetcher, hasMx, agentToken = 'LinktunoBot', maxPages = 5, paths = CONTACT_PATHS, deadlineMs = 12_000 } = this.opts;
    const started = Date.now();
    const origin = `https://${domain}`;

    let robots: RobotsRules | null = null;
    try {
      const res = await fetcher(`${origin}/robots.txt`, { acceptContentTypes: ['text/plain', 'text/html'], maxBytes: 200_000, timeoutMs: 6000 });
      if (res.status === 200) robots = new RobotsRules(res.text(), agentToken);
    } catch {
      /* no robots.txt, or unreachable: continue, the page fetches below will fail the same way */
    }

    const candidates: { email: string; page: string; editorial: boolean }[] = [];
    let foundEditorialPath = false;
    let fetched = 0;
    for (const path of paths) {
      if (fetched >= maxPages || Date.now() - started > deadlineMs) break;
      if (robots && !robots.allows(path)) continue;
      const page = `${origin}${path}`;
      try {
        fetched++;
        const res = await fetcher(page, { acceptContentTypes: ['text/html', 'application/xhtml+xml'], timeoutMs: 8000 });
        if (res.status !== 200) continue;
        if (!sameRegistrableDomain(new URL(res.finalUrl).hostname, domain)) continue;
        const editorial = isEditorialContactPath(path) || isEditorialContactPath(res.finalUrl);
        if (editorial) foundEditorialPath = true;
        for (const email of extractEmails(res.text())) candidates.push({ email, page, editorial });
      } catch (err) {
        if (err instanceof SafeFetchError && (err.code === 'SSRF_BLOCKED' || err.code === 'INVALID_URL')) return null;
        // timeouts, TLS and DNS problems: try the next page
      }
      // A role mailbox on the site's own domain is already the best answer; stop crawling.
      if (candidates.some((c) => bestPossible(c.email, domain))) break;
    }

    for (const email of rankEmails(candidates.map((c) => c.email), domain)) {
      const mailDomain = email.split('@')[1] as string;
      if (hasMx && !(await hasMx(mailDomain))) continue;
      const match = candidates.find((c) => c.email === email);
      const page = match?.page;
      const acceptsGuestPosts = Boolean(match?.editorial || isEditorialContactPath(page) || foundEditorialPath);
      return { email, source: 'contact_page', ...(page ? { pageUrl: page } : {}), acceptsGuestPosts };
    }
    return null;
  }
}

function bestPossible(email: string, siteDomain: string): boolean {
  const [local = '', mailDomain = ''] = email.split('@');
  const own = registrableDomain(mailDomain) === (registrableDomain(siteDomain) ?? siteDomain);
  return own && /^(guest|guestpost|guest-post|contribute|contributor|submissions?|submit|write|writers?|pitch|editor|editors|editorial)$/.test(local);
}

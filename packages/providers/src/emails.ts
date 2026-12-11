import { registrableDomain } from '@linktuno/core';
import * as cheerio from 'cheerio';

const EMAIL_RE = /[a-z0-9][a-z0-9._%+-]{0,63}@(?:[a-z0-9-]+\.)+[a-z]{2,24}/gi;
/** "name [at] site [dot] com", "name (at) site (dot) com" */
const OBFUSCATED_RE = /([a-z0-9._%+-]{1,64})\s*[[(]\s*at\s*[\])]\s*((?:[a-z0-9-]+\s*[[(]\s*dot\s*[\])]\s*)+[a-z]{2,24})/gi;

/** File-name lookalikes and placeholder/third-party addresses that are never a site's contact. */
const JUNK_DOMAINS = new Set([
  'example.com', 'example.org', 'domain.com', 'yourdomain.com', 'email.com', 'sentry.io', 'sentry-next.wixpress.com',
  'wixpress.com', 'godaddy.com', 'cloudflare.com', 'schema.org', 'w3.org',
]);
const JUNK_LOCAL = /^(no-?reply|do-?not-?reply|donotreply|mailer-daemon|postmaster|abuse|privacy|dmca|unsubscribe|bounce|webmaster|root)$/i;
const FILE_TLDS = /\.(png|jpe?g|gif|svg|webp|avif|ico|css|js|woff2?|ttf|map)$/i;

/** Cloudflare "email protection": the address is hex-encoded in data-cfemail (first byte is the XOR key). */
export function decodeCfEmail(hex: string): string | null {
  if (!/^[0-9a-f]{4,}$/i.test(hex) || hex.length % 2 !== 0) return null;
  const key = parseInt(hex.slice(0, 2), 16);
  let out = '';
  for (let i = 2; i < hex.length; i += 2) out += String.fromCharCode(parseInt(hex.slice(i, i + 2), 16) ^ key);
  return out.includes('@') ? out : null;
}

function clean(raw: string): string | null {
  let e = raw.trim().toLowerCase();
  try {
    e = decodeURIComponent(e);
  } catch {
    /* keep as is */
  }
  e = e.replace(/^mailto:/, '').split('?')[0]!.trim().replace(/[.,;:)>\]]+$/, '');
  if (!/^[a-z0-9][a-z0-9._%+-]{0,63}@(?:[a-z0-9-]+\.)+[a-z]{2,24}$/.test(e)) return null;
  const [local, domain] = e.split('@') as [string, string];
  if (FILE_TLDS.test(domain) || FILE_TLDS.test(e)) return null;
  if (JUNK_DOMAINS.has(domain) || JUNK_LOCAL.test(local)) return null;
  return e;
}

/** Every plausible contact address visible on one page (mailto links, text, obfuscated text, Cloudflare-encoded). Deduplicated. */
export function extractEmails(html: string): string[] {
  const found = new Set<string>();
  const add = (raw: string) => {
    const e = clean(raw);
    if (e) found.add(e);
  };
  const $ = cheerio.load(html);

  $('a[href^="mailto:" i]').each((_, el) => {
    for (const part of ($(el).attr('href') ?? '').slice(7).split(',')) add(part);
  });
  $('[data-cfemail]').each((_, el) => {
    const decoded = decodeCfEmail($(el).attr('data-cfemail') ?? '');
    if (decoded) add(decoded);
  });
  $('a[href*="/cdn-cgi/l/email-protection#"]').each((_, el) => {
    const decoded = decodeCfEmail(($(el).attr('href') ?? '').split('#')[1] ?? '');
    if (decoded) add(decoded);
  });

  $('script, style, noscript, svg').remove();
  const text = $('body').text().replace(/\s+/g, ' ');
  for (const m of text.matchAll(EMAIL_RE)) add(m[0]);
  for (const m of text.matchAll(OBFUSCATED_RE)) add(`${m[1]}@${(m[2] ?? '').replace(/\s*[[(]\s*dot\s*[\])]\s*/gi, '.')}`);
  return [...found];
}

/** Role mailboxes that actually read pitches, best first. Anything else scores by being on the site's own domain. */
const ROLE_ORDER = [
  /^(guest|guestpost|guest-post|contribute|contributor|contributors|submissions?|submit|write|writers?|pitch|pitches)$/,
  /^(editor|editors|editorial|content|news|newsroom)$/,
  /^(partners?|partnerships?|advertis(e|ing)|ads|sponsor(ed|ship|ships)?|marketing|media|pr|outreach|collab|collaborate)$/,
  /^(contact|contactus|hello|hi|hey|team|info|office|enquiries|enquiry|support|admin)$/,
];

export function scoreEmail(email: string, siteDomain: string): number {
  const [local = '', domain = ''] = email.split('@');
  const ownDomain = registrableDomain(domain) === (registrableDomain(siteDomain) ?? siteDomain);
  let role = ROLE_ORDER.findIndex((re) => re.test(local));
  if (role === -1) role = ROLE_ORDER.length; // a person's address: usable, but below role mailboxes
  // Same-domain addresses always beat third-party ones (gmail, agencies); role order decides within each group.
  return (ownDomain ? 0 : 100) + role;
}

/** Best address first. */
export function rankEmails(emails: string[], siteDomain: string): string[] {
  return [...new Set(emails)].sort((a, b) => scoreEmail(a, siteDomain) - scoreEmail(b, siteDomain) || a.localeCompare(b));
}

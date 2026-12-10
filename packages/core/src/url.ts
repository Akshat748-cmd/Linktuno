import { parse } from 'tldts';

export type UrlRejectReason =
  | 'EMPTY'
  | 'TOO_LONG'
  | 'INVALID'
  | 'UNSUPPORTED_SCHEME'
  | 'CREDENTIALS'
  | 'PORT_NOT_ALLOWED'
  | 'IP_HOST'
  | 'LOCALHOST'
  | 'NO_PUBLIC_SUFFIX';

export type NormalizeResult =
  | { ok: true; normalizedUrl: string; host: string; analysedDomain: string }
  | { ok: false; reason: UrlRejectReason; message: string };

export const MAX_URL_LENGTH = 2048;

const MESSAGES: Record<UrlRejectReason, string> = {
  EMPTY: 'Enter your website address.',
  TOO_LONG: 'That address is too long.',
  INVALID: "That doesn't look like a valid website address.",
  UNSUPPORTED_SCHEME: 'Only http and https addresses are supported.',
  CREDENTIALS: 'Remove the username or password from the address.',
  PORT_NOT_ALLOWED: 'Only the standard web ports (80 and 443) are supported.',
  IP_HOST: 'Use a domain name, not an IP address.',
  LOCALHOST: 'Local addresses cannot be analysed.',
  NO_PUBLIC_SUFFIX: 'That domain does not have a valid public ending such as .com or .in.',
};

const SCHEME_RE = /^[a-z][a-z0-9+.-]*:\/\//i;
const IPV4_RE = /^\d{1,3}(?:\.\d{1,3}){3}$/;

function reject(reason: UrlRejectReason): NormalizeResult {
  return { ok: false, reason, message: MESSAGES[reason] };
}

function stripWww(host: string): string {
  return host.startsWith('www.') ? host.slice(4) : host;
}

/**
 * Normalise user input into a canonical URL + registrable domain.
 * Pure (no I/O) so it runs identically in the browser and on the server.
 * Registrable domain uses the Public Suffix List INCLUDING the private section,
 * so foo.blogspot.com and x.github.io stay as-is.
 */
export function normalizeUrl(input: string): NormalizeResult {
  const raw = input.trim();
  if (!raw) return reject('EMPTY');
  if (raw.length > MAX_URL_LENGTH) return reject('TOO_LONG');

  const candidate = SCHEME_RE.test(raw) ? raw : `https://${raw}`;
  let url: URL;
  try {
    url = new URL(candidate);
  } catch {
    return reject('INVALID');
  }

  if (url.protocol !== 'http:' && url.protocol !== 'https:') return reject('UNSUPPORTED_SCHEME');
  if (url.username || url.password) return reject('CREDENTIALS');
  if (url.port && url.port !== '80' && url.port !== '443') return reject('PORT_NOT_ALLOWED');

  // WHATWG parser already lowercases and converts IDN to punycode.
  let host = url.hostname.toLowerCase().replace(/\.$/, '');
  if (!host) return reject('INVALID');
  if (host.startsWith('[') || IPV4_RE.test(host)) return reject('IP_HOST');
  if (host === 'localhost' || host.endsWith('.localhost')) return reject('LOCALHOST');

  const stripped = stripWww(host);
  const parsed = parse(stripped, { allowPrivateDomains: true });
  if (parsed.isIp) return reject('IP_HOST');
  if (!parsed.domain || !(parsed.isIcann || parsed.isPrivate)) return reject('NO_PUBLIC_SUFFIX');
  host = stripped;

  const path = url.pathname === '/' ? '' : url.pathname;
  return {
    ok: true,
    normalizedUrl: `${url.protocol}//${host}${path}${url.search}`,
    host,
    analysedDomain: parsed.domain,
  };
}

/** Registrable domain (PSL incl. private section) of a hostname, or null. */
export function registrableDomain(host: string): string | null {
  const h = host.toLowerCase().replace(/\.$/, '');
  const parsed = parse(stripWww(h), { allowPrivateDomains: true });
  if (parsed.isIp || !parsed.domain || !(parsed.isIcann || parsed.isPrivate)) return null;
  return parsed.domain;
}

export function sameRegistrableDomain(a: string, b: string): boolean {
  const da = registrableDomain(a);
  const db = registrableDomain(b);
  return da !== null && da === db;
}

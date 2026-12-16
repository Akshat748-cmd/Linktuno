// Domain ownership verification: pure helpers (token generation lives in the backend, which has crypto).

export const VERIFY_META_NAME = 'linktuno-verify';
export const VERIFY_FILE_PATH = '/.well-known/linktuno-verify.txt';
export const VERIFY_STALE_DAYS = 30;
/** DNS method: a TXT record at `_linktuno-verify.<domain>` whose value is `linktuno-verify=<token>`. No change to the website itself. */
export const VERIFY_DNS_LABEL = '_linktuno-verify';
export const verifyDnsValue = (token: string) => `linktuno-verify=${token}`;

/** Instructions shown to the user for a given token. */
export function verificationMethods(token: string) {
  return {
    metaTag: `<meta name="${VERIFY_META_NAME}" content="${token}">`,
    wellKnown: { path: VERIFY_FILE_PATH, content: token },
    dns: { type: 'TXT' as const, name: VERIFY_DNS_LABEL, value: verifyDnsValue(token) },
  };
}

/** True when the HTML contains <meta name="linktuno-verify" content="TOKEN"> (attribute order and quotes flexible). */
export function htmlHasVerifyMeta(html: string, token: string): boolean {
  const tags = html.match(/<meta\b[^>]*>/gi) ?? [];
  for (const tag of tags) {
    const name = /\bname\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(tag);
    const content = /\bcontent\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(tag);
    const n = name?.[1] ?? name?.[2] ?? name?.[3];
    const c = content?.[1] ?? content?.[2] ?? content?.[3];
    if (n?.toLowerCase() === VERIFY_META_NAME && c?.trim() === token) return true;
  }
  return false;
}

/** True when the well-known file body is exactly the token (surrounding whitespace ignored). */
export function fileHasVerifyToken(body: string, token: string): boolean {
  return body.trim() === token;
}

/** True when any TXT record (a record may be split into several strings) equals the expected value. */
export function dnsRecordsHaveToken(records: string[][], token: string): boolean {
  const want = verifyDnsValue(token);
  return records.some((parts) => parts.join('').trim().replace(/^"|"$/g, '') === want);
}

export function isVerificationStale(verifiedAt: Date | null, now = new Date()): boolean {
  return !verifiedAt || now.getTime() - verifiedAt.getTime() > VERIFY_STALE_DAYS * 86_400_000;
}

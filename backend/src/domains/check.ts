import { dnsRecordsHaveToken, fileHasVerifyToken, htmlHasVerifyMeta, VERIFY_DNS_LABEL, VERIFY_FILE_PATH } from '@linktuno/core';
import type { SafeFetcher } from '@linktuno/net';
import type { CheckResult } from '../account-store';
import { getTxtResolver, type TxtResolver } from './dns';

/**
 * Looks for the token three ways: a DNS TXT record (needs no website change), then, via safeFetch on the apex and www hosts,
 * a well-known file or a meta tag on the home page.
 */
export async function checkDomainToken(fetcher: SafeFetcher, domain: string, token: string, resolver: TxtResolver | null = getTxtResolver()): Promise<CheckResult> {
  if (resolver) {
    const records = await resolver(`${VERIFY_DNS_LABEL}.${domain}`).catch(() => [] as string[][]);
    if (dnsRecordsHaveToken(records, token)) return 'verified';
  }
  let reachedAny = false;
  for (const host of [domain, `www.${domain}`]) {
    try {
      const file = await fetcher(`https://${host}${VERIFY_FILE_PATH}`, { maxBytes: 4096, acceptContentTypes: ['text/'] });
      reachedAny = true;
      if (file.status === 200 && fileHasVerifyToken(file.text(), token)) return 'verified';
    } catch {
      /* fall through to the home page / next host */
    }
    try {
      const page = await fetcher(`https://${host}/`, { acceptContentTypes: ['text/html', 'application/xhtml+xml'] });
      reachedAny = true;
      if (page.status === 200 && htmlHasVerifyMeta(page.text(), token)) return 'verified';
    } catch {
      /* try next host */
    }
  }
  return reachedAny ? 'missing' : 'unreachable';
}

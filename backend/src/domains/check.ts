import { fileHasVerifyToken, htmlHasVerifyMeta, VERIFY_FILE_PATH } from '@linktuno/core';
import type { SafeFetcher } from '@linktuno/net';
import type { CheckResult } from '../account-store';

/** Fetches the domain (apex, then www) via safeFetch and looks for the token (meta tag or well-known file). */
export async function checkDomainToken(fetcher: SafeFetcher, domain: string, token: string): Promise<CheckResult> {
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

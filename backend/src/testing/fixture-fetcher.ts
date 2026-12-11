import type { Db } from '@linktuno/db';
import type { SafeFetcher } from '@linktuno/net';
import { sql } from 'drizzle-orm';

const PAGE = `<html><head><title>Cloud API Platform</title></head><body><h1>Cloud software for developers</h1><p>${'Our SaaS platform gives developers a simple API for cloud software. Build your startup app with our developer tools, API keys and cloud hosting. '.repeat(3)}</p></body></html>`;

/**
 * End-to-end test double for safeFetch (enabled only with FETCH_FIXTURES=true, never in production):
 * every site is a tech-niche page, and a domain's well-known verification file contains the token that was
 * issued for it, so a browser test can complete domain verification without owning a real website.
 */
export function createFixtureFetcher(db: Db): SafeFetcher {
  return async (url) => {
    const u = new URL(url);
    const host = u.hostname.replace(/^www\./, '');
    let body = PAGE;
    let type = 'text/html';
    let status = 200;
    if (u.pathname === '/e2e-post') {
      // A publisher's live post that links to whatever page the test passes in ?link=
      body = `<html><body><h1>Sponsored</h1><a href="${(u.searchParams.get('link') ?? '').replace(/"/g, '')}">partner</a></body></html>`;
    }
    if (u.pathname === '/.well-known/linktuno-verify.txt') {
      const res = await db.execute(sql`select verify_token from user_domains where domain = ${host} order by last_checked_at asc nulls first limit 1`);
      const token = (res.rows[0] as { verify_token?: string } | undefined)?.verify_token;
      type = 'text/plain';
      body = token ?? '';
      if (!token) status = 404;
    }
    return { status, headers: { 'content-type': type }, body: Buffer.from(body), text: () => body, finalUrl: url, redirects: 0 };
  };
}

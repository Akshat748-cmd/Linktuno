import type { SafeFetcher } from '@linktuno/net';
import { SafeFetchError } from '@linktuno/net';
import { describe, expect, it } from 'vitest';
import { decodeCfEmail, extractEmails, rankEmails } from './emails';
import { RobotsRules } from './robots';
import { SiteContactProvider } from './site-contacts';

/** Encodes like Cloudflare's email protection so the decoder can be checked both ways. */
function cfEncode(email: string, key = 0x2b): string {
  return key.toString(16).padStart(2, '0') + [...email].map((c) => (c.charCodeAt(0) ^ key).toString(16).padStart(2, '0')).join('');
}

const page = (body: string) => `<html><body>${body}</body></html>`;

describe('extractEmails', () => {
  it('reads mailto links (with subject params), plain text and Cloudflare-protected addresses', () => {
    const html = page(`
      <a href="mailto:Editor@Blog.com?subject=Hi">write</a>
      <p>Pitches: submissions@blog.com.</p>
      <a class="__cf_email__" data-cfemail="${cfEncode('guest@blog.com')}">[email protected]</a>
      <a href="/cdn-cgi/l/email-protection#${cfEncode('ads@blog.com')}">x</a>`);
    expect(extractEmails(html).sort()).toEqual(['ads@blog.com', 'editor@blog.com', 'guest@blog.com', 'submissions@blog.com']);
  });

  it('reads "name [at] site [dot] com" style obfuscation', () => {
    expect(extractEmails(page('Mail: hello [at] blog [dot] co [dot] uk'))).toContain('hello@blog.co.uk');
    expect(extractEmails(page('Mail: hello (at) blog (dot) com'))).toContain('hello@blog.com');
  });

  it('drops junk: image file names, placeholders, no-reply, tracking vendors', () => {
    const html = page(`logo@2x.png banner@3x.jpg you@example.com noreply@blog.com abuse@blog.com a1b2c3@sentry.io real@blog.com
      <script>var x = "hidden@blog.com"</script>`);
    expect(extractEmails(html)).toEqual(['real@blog.com']);
  });

  it('decodes cf emails and rejects garbage hex', () => {
    expect(decodeCfEmail(cfEncode('a@b.co'))).toBe('a@b.co');
    expect(decodeCfEmail('zz')).toBeNull();
    expect(decodeCfEmail(cfEncode('no-at-sign'))).toBeNull();
  });
});

describe('rankEmails', () => {
  it('own-domain role mailboxes win; guest/editor beat info; people and third parties come last', () => {
    const ranked = rankEmails(['jane.doe@blog.com', 'info@blog.com', 'someone@gmail.com', 'editor@blog.com', 'guest@blog.com', 'ads@blog.com'], 'blog.com');
    expect(ranked).toEqual(['guest@blog.com', 'editor@blog.com', 'ads@blog.com', 'info@blog.com', 'jane.doe@blog.com', 'someone@gmail.com']);
  });
  it('treats www.site as the same domain', () => {
    expect(rankEmails(['x@gmail.com', 'info@blog.com'], 'www.blog.com')[0]).toBe('info@blog.com');
  });
});

describe('RobotsRules', () => {
  const txt = `
    User-agent: *
    Disallow: /private
    Disallow: /contact
    Allow: /contact-us
    User-agent: LinktunoBot
    Disallow: /about$
  `;
  it('uses our own group when present, ignoring the * group', () => {
    const r = new RobotsRules(txt, 'LinktunoBot');
    expect(r.allows('/about')).toBe(false);
    expect(r.allows('/about-us')).toBe(true);
    expect(r.allows('/contact')).toBe(true); // the * group does not apply to us
  });
  it('falls back to *, longest match wins, Allow beats Disallow on ties', () => {
    const r = new RobotsRules(txt, 'SomeoneElse');
    expect(r.allows('/private/x')).toBe(false);
    expect(r.allows('/contact')).toBe(false);
    expect(r.allows('/contact-us')).toBe(true);
    expect(r.allows('/')).toBe(true);
  });
  it('an empty or missing Disallow allows everything', () => {
    expect(new RobotsRules('User-agent: *\nDisallow:', 'LinktunoBot').allows('/anything')).toBe(true);
  });
  it('handles pathological wildcard chains in linear time (ReDoS-safe)', () => {
    const evil = 'User-agent: *\nDisallow: ' + '/*a'.repeat(30) + '$\n';
    const r = new RobotsRules(evil, 'LinktunoBot');
    const start = Date.now();
    expect(r.allows('/' + 'a'.repeat(80) + 'b')).toBe(true);
    expect(Date.now() - start).toBeLessThan(50);
  });
});

function site(pages: Record<string, string>, robots?: string): { fetcher: SafeFetcher; hits: string[] } {
  const hits: string[] = [];
  const fetcher: SafeFetcher = async (url) => {
    const path = new URL(url).pathname;
    hits.push(path);
    const body = path === '/robots.txt' ? robots : pages[path];
    const status = body === undefined ? 404 : 200;
    const text = body ?? '';
    return { status, headers: {}, body: Buffer.from(text), text: () => text, finalUrl: url, redirects: 0 };
  };
  return { fetcher, hits };
}

describe('SiteContactProvider', () => {
  it('returns the best address from the site and says which page it came from', async () => {
    const { fetcher } = site({
      '/contact': page('<p>info@blog.com</p>'),
      '/write-for-us': page('<p>Send pitches to <a href="mailto:guest@blog.com">guest@blog.com</a></p>'),
    });
    const c = await new SiteContactProvider({ fetcher }).findContact('blog.com');
    expect(c).toEqual({ email: 'guest@blog.com', source: 'contact_page', pageUrl: 'https://blog.com/write-for-us', acceptsGuestPosts: true });
  });

  it('sets acceptsGuestPosts=false when contact comes only from non-editorial pages like /contact', async () => {
    const { fetcher } = site({ '/contact': page('<p>info@company.com</p>') });
    const c = await new SiteContactProvider({ fetcher }).findContact('company.com');
    expect(c).toEqual({ email: 'info@company.com', source: 'contact_page', pageUrl: 'https://company.com/contact', acceptsGuestPosts: false });
  });

  it('recognises /guest-post, /contribute, /advertise, /media-kit, and /sponsored as editorial paths', async () => {
    for (const editorialPath of ['/guest-post', '/contribute', '/advertise', '/media-kit', '/sponsored']) {
      const { fetcher } = site({ [editorialPath]: page('<p>editor@pub.com</p>') });
      const c = await new SiteContactProvider({ fetcher, paths: [editorialPath] }).findContact('pub.com');
      expect(c).toMatchObject({ email: 'editor@pub.com', pageUrl: `https://pub.com${editorialPath}`, acceptsGuestPosts: true });
    }
  });

  it('stops crawling as soon as a guest/editor mailbox on the own domain is found', async () => {
    const { fetcher, hits } = site({ '/write-for-us': page('guest@blog.com'), '/contact': page('info@blog.com') });
    await new SiteContactProvider({ fetcher }).findContact('blog.com');
    expect(hits).not.toContain('/contact');
  });

  it('never invents an address: a site with none yields null', async () => {
    const { fetcher } = site({ '/': page('Welcome to our blog'), '/contact': page('Use the form below.') });
    expect(await new SiteContactProvider({ fetcher }).findContact('blog.com')).toBeNull();
  });

  it('respects robots.txt', async () => {
    const { fetcher, hits } = site({ '/contact': page('info@blog.com'), '/about': page('team@blog.com') }, 'User-agent: *\nDisallow: /contact');
    const c = await new SiteContactProvider({ fetcher }).findContact('blog.com');
    expect(hits).not.toContain('/contact');
    expect(c?.email).toBe('team@blog.com');
  });

  it('skips addresses whose domain cannot receive mail and falls through to the next one', async () => {
    const { fetcher } = site({ '/contact': page('hello@deadmail.invalid and info@blog.com') });
    const hasMx = async (d: string) => d !== 'deadmail.invalid';
    const c = await new SiteContactProvider({ fetcher, hasMx }).findContact('blog.com');
    expect(c?.email).toBe('info@blog.com');
  });

  it('caps the number of pages fetched', async () => {
    const { fetcher, hits } = site({});
    await new SiteContactProvider({ fetcher, maxPages: 3 }).findContact('blog.com');
    expect(hits.filter((p) => p !== '/robots.txt')).toHaveLength(3);
  });

  it('survives network failures and gives up on SSRF-blocked hosts', async () => {
    let n = 0;
    const flaky: SafeFetcher = async (url) => {
      if (new URL(url).pathname === '/robots.txt') throw new SafeFetchError('TIMEOUT', 'x');
      if (n++ === 0) throw new SafeFetchError('TIMEOUT', 'x');
      const text = page('editor@blog.com');
      return { status: 200, headers: {}, body: Buffer.from(text), text: () => text, finalUrl: url, redirects: 0 };
    };
    expect((await new SiteContactProvider({ fetcher: flaky }).findContact('blog.com'))?.email).toBe('editor@blog.com');

    const blocked: SafeFetcher = async () => {
      throw new SafeFetchError('SSRF_BLOCKED', 'private address');
    };
    expect(await new SiteContactProvider({ fetcher: blocked }).findContact('internal.test')).toBeNull();
  });

  it('gives up opening more pages once the per-site deadline has passed', async () => {
    let fetches = 0;
    const slow: SafeFetcher = async (url) => {
      fetches++;
      await new Promise((r) => setTimeout(r, 30));
      return { status: url.endsWith('/robots.txt') ? 404 : 200, headers: {}, body: Buffer.from(''), text: () => page('<p>nothing</p>'), finalUrl: url, redirects: 0 };
    };
    const r = await new SiteContactProvider({ fetcher: slow, deadlineMs: 50 }).findContact('slow.example');
    expect(r).toBeNull();
    expect(fetches).toBeLessThan(6); // robots.txt + a couple of pages, not all eight
  });
});

import http from 'node:http';
import type { AddressInfo } from 'node:net';
import zlib from 'node:zlib';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { isBlockedIp } from './ip-policy';
import { createSafeFetch, SafeFetchError, type ResolvedAddress } from './safe-fetch';

describe('isBlockedIp', () => {
  it.each([
    '127.0.0.1', '10.1.2.3', '172.16.5.5', '172.31.255.255', '192.168.1.1', '169.254.169.254',
    '100.64.0.1', '0.0.0.0', '224.0.0.1', '255.255.255.255', '::1', '::', 'fe80::1', 'fc00::1',
    'fd12:3456::1', 'ff02::1', '::ffff:127.0.0.1', '::ffff:7f00:1', '64:ff9b::7f00:1', 'not-an-ip',
  ])('blocks %s', (ip) => {
    expect(isBlockedIp(ip)).toBe(true);
  });
  it.each(['8.8.8.8', '1.1.1.1', '93.184.216.34', '2606:4700:4700::1111', '172.32.0.1'])('allows %s', (ip) => {
    expect(isBlockedIp(ip)).toBe(false);
  });
});

// ---- local test server (loopback allowed ONLY in this test's injected policy) ----
let server: http.Server;
let port = 0;
const LOOPBACK: ResolvedAddress[] = [{ address: '127.0.0.1', family: 4 }];

beforeAll(async () => {
  server = http.createServer((req, res) => {
    const url = req.url ?? '/';
    if (url === '/ok') {
      res.setHeader('content-type', 'text/html');
      res.end('<html>hello</html>');
    } else if (url === '/ua') {
      res.end(String(req.headers['user-agent']));
    } else if (url === '/redirect-internal') {
      res.statusCode = 302;
      res.setHeader('location', `http://internal.test:${port}/ok`);
      res.end();
    } else if (url === '/loop') {
      res.statusCode = 302;
      res.setHeader('location', '/loop');
      res.end();
    } else if (url === '/big') {
      res.end(Buffer.alloc(3000, 'a'));
    } else if (url === '/bomb') {
      res.setHeader('content-encoding', 'gzip');
      res.end(zlib.gzipSync(Buffer.alloc(5 * 1024 * 1024, 0)));
    } else if (url === '/hang') {
      /* never respond */
    } else {
      res.statusCode = 404;
      res.end('nope');
    }
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  port = (server.address() as AddressInfo).port;
});
afterAll(() => {
  server.closeAllConnections();
  server.close();
});

function testFetcher(resolveMap: Record<string, ResolvedAddress[]>, counter?: { calls: number }) {
  return createSafeFetch({
    allowedPorts: [port],
    // Only loopback is exempted, and only for the fake hostnames below.
    isBlockedIp: (a) => a !== '127.0.0.1' && isBlockedIp(a),
    resolve: async (host) => {
      if (counter) counter.calls += 1;
      const r = resolveMap[host];
      if (!r) throw new Error('nxdomain');
      return r;
    },
    userAgent: 'LinktunoBot/1.0 (+https://example.test/bot)',
  });
}

describe('safeFetch', () => {
  it('fetches a public-resolving host and sends an identifying User-Agent', async () => {
    const f = testFetcher({ 'app.test': LOOPBACK });
    const res = await f(`http://app.test:${port}/ua`);
    expect(res.status).toBe(200);
    expect(res.text()).toBe('LinktunoBot/1.0 (+https://example.test/bot)');
  });

  it('blocks hosts that resolve to private IPs (default policy)', async () => {
    const f = createSafeFetch({ resolve: async () => [{ address: '10.0.0.5', family: 4 }] });
    await expect(f('http://intranet.example.com/')).rejects.toMatchObject({ code: 'SSRF_BLOCKED' });
  });

  it('blocks if ANY resolved address is private (mixed answers)', async () => {
    const f = createSafeFetch({
      resolve: async () => [
        { address: '93.184.216.34', family: 4 },
        { address: '169.254.169.254', family: 4 },
      ],
    });
    await expect(f('http://mixed.example.com/')).rejects.toMatchObject({ code: 'SSRF_BLOCKED' });
  });

  it('blocks IP-literal hosts, bad ports, bad schemes and credentials', async () => {
    const f = createSafeFetch({ resolve: async () => [{ address: '93.184.216.34', family: 4 }] });
    await expect(f('http://93.184.216.34/')).rejects.toMatchObject({ code: 'SSRF_BLOCKED' });
    await expect(f('http://[::1]/')).rejects.toMatchObject({ code: 'SSRF_BLOCKED' });
    await expect(f('http://example.com:8080/')).rejects.toMatchObject({ code: 'SSRF_BLOCKED' });
    await expect(f('ftp://example.com/')).rejects.toMatchObject({ code: 'INVALID_URL' });
    await expect(f('http://u:p@example.com/')).rejects.toMatchObject({ code: 'INVALID_URL' });
  });

  it('re-validates every redirect hop (redirect to a private host is blocked)', async () => {
    const f = testFetcher({
      'app.test': LOOPBACK,
      'internal.test': [{ address: '192.168.0.10', family: 4 }],
    });
    await expect(f(`http://app.test:${port}/redirect-internal`)).rejects.toMatchObject({ code: 'SSRF_BLOCKED' });
  });

  it('caps redirects', async () => {
    const f = testFetcher({ 'app.test': LOOPBACK });
    await expect(f(`http://app.test:${port}/loop`)).rejects.toMatchObject({ code: 'TOO_MANY_REDIRECTS' });
  });

  it('pins the validated IP: DNS is resolved once per hop and never re-resolved at connect', async () => {
    const counter = { calls: 0 };
    const f = testFetcher({ 'app.test': LOOPBACK }, counter);
    await f(`http://app.test:${port}/ok`);
    expect(counter.calls).toBe(1);
  });

  it('enforces the decoded size limit, including compression bombs', async () => {
    const f = testFetcher({ 'app.test': LOOPBACK });
    await expect(f(`http://app.test:${port}/big`, { maxBytes: 1000 })).rejects.toMatchObject({ code: 'RESPONSE_TOO_LARGE' });
    await expect(f(`http://app.test:${port}/bomb`, { maxBytes: 1024 * 1024 })).rejects.toMatchObject({ code: 'RESPONSE_TOO_LARGE' });
  });

  it('times out slow servers', async () => {
    const f = testFetcher({ 'app.test': LOOPBACK });
    const err = await f(`http://app.test:${port}/hang`, { timeoutMs: 200 }).catch((e) => e);
    expect(err).toBeInstanceOf(SafeFetchError);
    expect((err as SafeFetchError).code).toBe('TIMEOUT');
  });

  it('can restrict content types', async () => {
    const f = testFetcher({ 'app.test': LOOPBACK });
    await expect(f(`http://app.test:${port}/big`, { acceptContentTypes: ['text/html'] })).rejects.toMatchObject({
      code: 'CONTENT_TYPE_NOT_ALLOWED',
    });
  });
});

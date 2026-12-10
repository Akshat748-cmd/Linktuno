import dns from 'node:dns/promises';
import http from 'node:http';
import https from 'node:https';
import { isIP } from 'node:net';
import type { Readable } from 'node:stream';
import zlib from 'node:zlib';
import { isBlockedIp } from './ip-policy';

export type SafeFetchErrorCode =
  | 'INVALID_URL'
  | 'SSRF_BLOCKED'
  | 'DNS_FAILED'
  | 'TOO_MANY_REDIRECTS'
  | 'TIMEOUT'
  | 'RESPONSE_TOO_LARGE'
  | 'CONTENT_TYPE_NOT_ALLOWED'
  | 'NETWORK_ERROR';

export class SafeFetchError extends Error {
  constructor(
    readonly code: SafeFetchErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'SafeFetchError';
  }
}

export interface ResolvedAddress {
  address: string;
  family: 4 | 6;
}

export interface SafeFetchOptions {
  /** Defaults to 10 000 ms for the whole call including redirects. */
  timeoutMs?: number;
  /** Decoded response size cap. Defaults to 2 MB. */
  maxBytes?: number;
  maxRedirects?: number;
  headers?: Record<string, string>;
  /** If set, the final response content-type must start with one of these. */
  acceptContentTypes?: string[];
}

export interface SafeFetchResponse {
  status: number;
  headers: Record<string, string>;
  body: Buffer;
  text: () => string;
  finalUrl: string;
  redirects: number;
}

export type SafeFetcher = (url: string, options?: SafeFetchOptions) => Promise<SafeFetchResponse>;

export interface SafeFetchConfig {
  /** Identifying User-Agent with a contact URL. */
  userAgent?: string;
  allowedPorts?: number[];
  /** Injectable for tests. */
  resolve?: (hostname: string) => Promise<ResolvedAddress[]>;
  /** Injectable for tests ONLY. Production always uses the default policy. */
  isBlockedIp?: (address: string) => boolean;
}

const DEFAULTS = { timeoutMs: 10_000, maxBytes: 2 * 1024 * 1024, maxRedirects: 5 };

async function defaultResolve(hostname: string): Promise<ResolvedAddress[]> {
  const rows = await dns.lookup(hostname, { all: true, verbatim: true });
  return rows.map((r) => ({ address: r.address, family: r.family === 6 ? 6 : 4 }));
}

/**
 * The single gate for every outbound HTTP request to a user-influenced host.
 *  - resolves DNS and rejects if ANY returned address is private/reserved
 *  - connects to the exact IP it validated (pinned), so DNS rebinding cannot swap it
 *  - re-validates every redirect hop (max 5)
 *  - 10 s overall timeout, 2 MB decoded-size cap (gzip/brotli bombs included)
 *  - identifying User-Agent
 */
export function createSafeFetch(config: SafeFetchConfig = {}): SafeFetcher {
  const userAgent = config.userAgent ?? 'LinktunoBot/1.0 (+https://linktuno.example/bot)';
  const allowedPorts = new Set(config.allowedPorts ?? [80, 443]);
  const resolve = config.resolve ?? defaultResolve;
  const blockedCheck = config.isBlockedIp ?? isBlockedIp;

  async function resolveAndCheck(url: URL): Promise<ResolvedAddress> {
    const host = url.hostname;
    if (host.startsWith('[') || isIP(host) !== 0) {
      throw new SafeFetchError('SSRF_BLOCKED', 'IP-literal hosts are not allowed.');
    }
    let addresses: ResolvedAddress[];
    try {
      addresses = await resolve(host);
    } catch {
      throw new SafeFetchError('DNS_FAILED', `Could not resolve ${host}.`);
    }
    if (addresses.length === 0) throw new SafeFetchError('DNS_FAILED', `No addresses for ${host}.`);
    for (const a of addresses) {
      if (blockedCheck(a.address)) throw new SafeFetchError('SSRF_BLOCKED', `${host} resolves to a blocked address.`);
    }
    return addresses[0] as ResolvedAddress;
  }

  function parseAndCheckUrl(raw: string): URL {
    let url: URL;
    try {
      url = new URL(raw);
    } catch {
      throw new SafeFetchError('INVALID_URL', 'Invalid URL.');
    }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new SafeFetchError('INVALID_URL', 'Only http(s) is allowed.');
    if (url.username || url.password) throw new SafeFetchError('INVALID_URL', 'Credentials in URL are not allowed.');
    const port = url.port ? Number(url.port) : url.protocol === 'https:' ? 443 : 80;
    if (!allowedPorts.has(port)) throw new SafeFetchError('SSRF_BLOCKED', `Port ${port} is not allowed.`);
    return url;
  }

  function requestOnce(
    url: URL,
    ip: ResolvedAddress,
    remainingMs: number,
    maxBytes: number,
    headers: Record<string, string>,
  ): Promise<{ status: number; headers: Record<string, string>; body: Buffer }> {
    return new Promise((resolvePromise, reject) => {
      const lib = url.protocol === 'https:' ? https : http;
      let settled = false;
      const done = (fn: () => void) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        fn();
      };

      const req = lib.request(
        {
          protocol: url.protocol,
          hostname: url.hostname,
          port: url.port || undefined,
          path: `${url.pathname}${url.search}`,
          method: 'GET',
          headers: {
            'user-agent': userAgent,
            accept: 'text/html,application/xhtml+xml,text/plain;q=0.9,*/*;q=0.5',
            'accept-encoding': 'gzip, deflate, br',
            ...headers,
          },
          // Pinning: the socket connects to the IP we already validated, never re-resolving.
          lookup: ((_host: string, options: { all?: boolean }, cb: (...args: unknown[]) => void) => {
            if (options && options.all) cb(null, [{ address: ip.address, family: ip.family }]);
            else cb(null, ip.address, ip.family);
          }) as never,
          // TLS: certificate is validated against the original hostname (SNI), not the IP.
          servername: url.hostname,
        },
        (res) => {
          const status = res.statusCode ?? 0;
          const flat: Record<string, string> = {};
          for (const [k, v] of Object.entries(res.headers)) flat[k] = Array.isArray(v) ? v.join(', ') : (v ?? '');

          if (status >= 300 && status < 400) {
            res.resume();
            return done(() => resolvePromise({ status, headers: flat, body: Buffer.alloc(0) }));
          }

          const encoding = (flat['content-encoding'] ?? '').toLowerCase();
          let stream: Readable = res;
          if (encoding === 'gzip' || encoding === 'x-gzip') stream = res.pipe(zlib.createGunzip());
          else if (encoding === 'deflate') stream = res.pipe(zlib.createInflate());
          else if (encoding === 'br') stream = res.pipe(zlib.createBrotliDecompress());

          const chunks: Buffer[] = [];
          let total = 0;
          stream.on('data', (chunk: Buffer) => {
            total += chunk.length;
            if (total > maxBytes) {
              req.destroy();
              stream.destroy();
              done(() => reject(new SafeFetchError('RESPONSE_TOO_LARGE', 'Response exceeded the size limit.')));
              return;
            }
            chunks.push(chunk);
          });
          stream.on('end', () => done(() => resolvePromise({ status, headers: flat, body: Buffer.concat(chunks) })));
          stream.on('error', () => done(() => reject(new SafeFetchError('NETWORK_ERROR', 'Response stream failed.'))));
        },
      );

      const timer = setTimeout(() => {
        req.destroy();
        done(() => reject(new SafeFetchError('TIMEOUT', 'Request timed out.')));
      }, Math.max(1, remainingMs));

      req.on('error', () => done(() => reject(new SafeFetchError('NETWORK_ERROR', 'Connection failed.'))));
      req.end();
    });
  }

  return async function safeFetch(rawUrl, options = {}) {
    const timeoutMs = options.timeoutMs ?? DEFAULTS.timeoutMs;
    const maxBytes = options.maxBytes ?? DEFAULTS.maxBytes;
    const maxRedirects = options.maxRedirects ?? DEFAULTS.maxRedirects;
    const deadline = Date.now() + timeoutMs;

    let current = parseAndCheckUrl(rawUrl);
    let redirects = 0;
    // Strip caller headers (could carry cookies/auth) as soon as we leave the origin.
    let callerHeaders = options.headers ?? {};
    const originalOrigin = current.origin;

    for (;;) {
      const ip = await resolveAndCheck(current);
      const remaining = deadline - Date.now();
      if (remaining <= 0) throw new SafeFetchError('TIMEOUT', 'Request timed out.');
      const res = await requestOnce(current, ip, remaining, maxBytes, callerHeaders);

      if (res.status >= 300 && res.status < 400 && res.headers['location']) {
        if (redirects >= maxRedirects) throw new SafeFetchError('TOO_MANY_REDIRECTS', 'Too many redirects.');
        redirects += 1;
        let next: URL;
        try {
          next = new URL(res.headers['location'], current);
        } catch {
          throw new SafeFetchError('INVALID_URL', 'Invalid redirect location.');
        }
        current = parseAndCheckUrl(next.toString());
        if (current.origin !== originalOrigin) callerHeaders = {};
        continue;
      }

      if (options.acceptContentTypes) {
        const ct = (res.headers['content-type'] ?? '').toLowerCase();
        if (!options.acceptContentTypes.some((t) => ct.startsWith(t))) {
          throw new SafeFetchError('CONTENT_TYPE_NOT_ALLOWED', `Unexpected content type: ${ct || 'unknown'}.`);
        }
      }

      const body = res.body;
      return {
        status: res.status,
        headers: res.headers,
        body,
        text: () => body.toString('utf8'),
        finalUrl: current.toString(),
        redirects,
      };
    }
  };
}

/** Production instance. User-Agent contact URL comes from the app config via createSafeFetch. */
export const safeFetch: SafeFetcher = createSafeFetch();

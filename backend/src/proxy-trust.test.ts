import Fastify from 'fastify';
import { describe, expect, it } from 'vitest';
import { proxyTrust } from './app';

async function ipSeen(hops: number, xff: string, env: 'production' | 'development' = 'production') {
  const app = Fastify({ trustProxy: proxyTrust({ NODE_ENV: env, TRUST_PROXY_HOPS: hops }) });
  app.get('/ip', async (req) => ({ ip: req.ip }));
  const res = await app.inject({ url: '/ip', remoteAddress: '10.0.0.9', headers: { 'x-forwarded-for': xff } });
  await app.close();
  return (res.json() as { ip: string }).ip;
}

describe('client IP behind proxies', () => {
  // Vercel rewrite -> Render LB: "<client>, <vercel egress>", socket = Render LB.
  it('2 hops (Vercel + Render) resolves the real client', async () => {
    expect(await ipSeen(2, '203.0.113.7, 76.76.21.1')).toBe('203.0.113.7');
  });
  it('a client-forged X-Forwarded-For entry is not trusted beyond the configured hops', async () => {
    expect(await ipSeen(2, '1.1.1.1, 203.0.113.7, 76.76.21.1')).toBe('203.0.113.7');
  });
  it('1 hop (single load balancer) uses the last entry', async () => {
    expect(await ipSeen(1, '1.1.1.1, 203.0.113.7')).toBe('203.0.113.7');
  });
  it('outside production the header is ignored', async () => {
    expect(await ipSeen(2, '203.0.113.7, 76.76.21.1', 'development')).toBe('10.0.0.9');
  });
});

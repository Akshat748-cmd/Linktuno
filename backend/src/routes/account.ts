import { randomBytes } from 'node:crypto';
import { normalizeUrl, verificationMethods } from '@linktuno/core';
import type { SafeFetcher } from '@linktuno/net';
import { AddDomainRequest, UpdateProfileRequest, type ApiErrorBody, type DomainView, type ProfileView } from '@linktuno/shared-types';
import type { FastifyInstance } from 'fastify';
import type { AccountStore, UserDomain } from '../account-store';
import { checkDomainToken } from '../domains/check';
import type { Auth } from '../auth/create-auth';
import type { Limiter } from '../infra/limiter';
import { resolveSessionUser } from './auth';

export interface AccountRouteDeps {
  auth: Auth;
  accounts: AccountStore;
  fetcher: SafeFetcher;
  limiter: Limiter;
}

const err = (code: string, message: string): ApiErrorBody => ({ error: { code, message } });

export const toDomainView = (d: UserDomain): DomainView => ({
  id: d.id,
  domain: d.domain,
  verified: d.verifiedAt !== null,
  verifiedAt: d.verifiedAt?.toISOString() ?? null,
  lastCheckedAt: d.lastCheckedAt?.toISOString() ?? null,
  verifyToken: d.verifyToken,
  methods: verificationMethods(d.verifyToken),
});

export function registerAccountRoutes(app: FastifyInstance, deps: AccountRouteDeps): void {
  const { auth, accounts, fetcher, limiter } = deps;

  const profileView = async (user: { id: string; email: string; emailVerified: boolean }): Promise<ProfileView> => {
    const p = await accounts.getProfile(user.id);
    return {
      email: user.email,
      emailVerified: user.emailVerified,
      senderName: p.senderName,
      senderAddress: p.senderAddress,
      profileComplete: Boolean(p.senderName && p.senderAddress),
      plan: p.plan === 'pro' ? 'pro' : 'free',
    };
  };

  app.get('/api/me', async (req, reply) => {
    const user = await resolveSessionUser(req, auth);
    if (!user) return reply.code(401).send(err('UNAUTHORIZED', 'Please log in.'));
    reply.header('cache-control', 'no-store');
    return profileView(user);
  });

  app.patch('/api/me', async (req, reply) => {
    const user = await resolveSessionUser(req, auth);
    if (!user) return reply.code(401).send(err('UNAUTHORIZED', 'Please log in.'));
    const body = UpdateProfileRequest.safeParse(req.body);
    if (!body.success) return reply.code(400).send(err('BAD_REQUEST', body.error.issues[0]?.message ?? 'Invalid profile.'));
    const patch = Object.fromEntries(Object.entries(body.data).filter(([, v]) => v !== undefined));
    await accounts.updateProfile(user.id, patch);
    return profileView(user);
  });

  app.get('/api/domains', async (req, reply) => {
    const user = await resolveSessionUser(req, auth);
    if (!user) return reply.code(401).send(err('UNAUTHORIZED', 'Please log in.'));
    return { domains: (await accounts.listDomains(user.id)).map(toDomainView) };
  });

  app.post('/api/domains', async (req, reply) => {
    const user = await resolveSessionUser(req, auth);
    if (!user) return reply.code(401).send(err('UNAUTHORIZED', 'Please log in.'));
    const body = AddDomainRequest.safeParse(req.body);
    if (!body.success) return reply.code(400).send(err('BAD_REQUEST', 'A domain is required.'));
    const n = normalizeUrl(body.data.domain);
    if (!n.ok) return reply.code(400).send(err('INVALID_DOMAIN', n.message));
    if (await accounts.verifiedByOther(user.id, n.analysedDomain)) {
      return reply.code(409).send(err('DOMAIN_TAKEN', 'This domain is already verified by another account.'));
    }
    const row = await accounts.addDomain(user.id, n.analysedDomain, randomBytes(24).toString('hex'));
    return reply.code(201).send(toDomainView(row));
  });

  app.post<{ Params: { id: string } }>('/api/domains/:id/verify', async (req, reply) => {
    const user = await resolveSessionUser(req, auth);
    if (!user) return reply.code(401).send(err('UNAUTHORIZED', 'Please log in.'));
    const hit = await limiter.hit(`verify-domain:${user.id}`, 10, 600);
    if (!hit.allowed) {
      reply.header('retry-after', String(hit.retryAfterSec));
      return reply.code(429).send(err('RATE_LIMITED', 'Too many verification attempts. Try again in a few minutes.'));
    }
    const domain = await accounts.getDomain(req.params.id);
    if (!domain || domain.userId !== user.id) return reply.code(403).send(err('FORBIDDEN', 'You do not have access to this domain.'));
    if (await accounts.verifiedByOther(user.id, domain.domain)) {
      return reply.code(409).send(err('DOMAIN_TAKEN', 'This domain is already verified by another account.'));
    }

    const result = await checkDomainToken(fetcher, domain.domain, domain.verifyToken);
    const updated = await accounts.recordCheck(domain.id, result, new Date());
    if (result !== 'verified') {
      const msg =
        result === 'unreachable'
          ? "We couldn't reach that website. Check the domain and try again."
          : 'We could not find the verification yet. Add the DNS record, meta tag or file, then check again. DNS changes can take a few minutes; a meta tag or file is checked instantly.';
      return reply.code(422).send(err(result === 'unreachable' ? 'UNREACHABLE' : 'TOKEN_NOT_FOUND', msg));
    }
    return { verified: true, domain: updated ? toDomainView(updated) : toDomainView(domain) };
  });
}

import { createHmac } from 'node:crypto';
import type { Db } from '@linktuno/db';
import helmet from '@fastify/helmet';
import rateLimit from '@fastify/rate-limit';
import { normalizeUrl, utcDay } from '@linktuno/core';
import { createSafeFetch, type SafeFetcher } from '@linktuno/net';
import { PgMetricsCache } from './stores/pg-metrics-cache';
import { createProviders, DISCOVERY_FINGERPRINT, suggestEditorialTopics, type Providers } from '@linktuno/providers';
import {
  ClaimAnalysisRequest,
  CreateAnalysisRequest,
  SetCategoryRequest,
  TARGETS_PAGE_SIZE,
  type TargetsPage,
  ValidateUrlRequest,
  type ApiErrorBody,
  type ClaimAnalysisResponse,
  type CreateAnalysisResponse,
  type ValidateUrlResponse,
} from '@linktuno/shared-types';
import Fastify, { type FastifyInstance, type FastifyRequest } from 'fastify';
import type { Redis } from 'ioredis';
import { InlineRunner, type AnalysisRunner } from './analysis/runner';
import { InMemoryAccountStore, type AccountStore } from './account-store';
import { InMemoryCampaignStore, type CampaignStore } from './campaign-store';
import { createAuth, type Auth } from './auth/create-auth';
import { resolvePaymentCurrency, type Config } from './config';
import { MemoryLimiter, type Limiter } from './infra/limiter';
import { ConsoleMailer, createConfiguredMailer, type Mailer } from './infra/mailer';
import { QuotaAlertService, withEmailProviderQuota, withMailerQuota } from './infra/quota-alerts';
import { COST, MemorySpendTracker, type SpendTracker } from './infra/spend';
import { registerAccountRoutes } from './routes/account';
import { InlineSendDispatcher } from './campaigns/inline-dispatcher';
import { SendPipeline } from './campaigns/send-pipeline';
import { registerCampaignRoutes } from './routes/campaigns';
import { OutreachService } from './orders/outreach';
import { PublisherCatalogRepo } from './orders/publisher-catalog';
import { registerOutreachRoutes } from './routes/outreach';
import { createEmailProvider } from './infra/email-provider';
import { registerMarketplaceRoutes } from './routes/marketplace';
import { OrderError, OrderService } from './orders/order-service';
import type { EmailEventType } from './campaign-store';
import { captureError } from './infra/monitoring';
import { createLinkChecker } from './orders/link-check';
import { createPaymentProvider } from './payments';
import { PaymentService } from './payments/service';
import { registerPaymentRoutes } from './routes/payments';
import { registerPayoutRoutes } from './routes/payouts';
import { PayoutService } from './payouts/service';
import { createCipher } from './infra/keys';
import { PgLedgerRepo } from './stores/pg-ledger-repo';
import { registerSendingRoutes, type SendDispatcher } from './routes/sending';
import { registerAuthRoutes, resolveSessionUser } from './routes/auth';
import { claimTokenMatches, hashClaimToken, InMemoryAnalysisStore, type AnalysisStore } from './store';
import { hasTargetContact, toAnalysisView, toTargetView } from './views';

export interface AppDeps {
  config: Config;
  /** Postgres handle (auth adapter). Omit for in-memory dev/test. */
  db?: Db;
  redis?: Redis;
  store?: AnalysisStore;
  accounts?: AccountStore;
  campaigns?: CampaignStore;
  /** outbox = /send writes outbox rows (a worker sends); inline = this process sends (dev/test). */
  sendMode?: 'outbox' | 'inline';
  dispatcher?: SendDispatcher;
  auth?: Auth;
  mailer?: Mailer;
  quotas?: QuotaAlertService;
  limiter?: Limiter;
  spend?: SpendTracker;
  providers?: Providers;
  fetcher?: SafeFetcher;
  /** Hook run for each order a customer places (Step 3: queue the outreach email). */
  onOrderPlaced?: (order: import('./orders/order-service').Order) => void | Promise<void>;
  runner?: AnalysisRunner;
  /** Dependency probes for GET /api/ready. */
  readiness?: Record<string, () => Promise<void>>;
}

function err(code: string, message: string, reason?: string): ApiErrorBody {
  return { error: { code, message, ...(reason ? { reason } : {}) } };
}

function startOfUtcDay(now = new Date()): Date {
  return new Date(`${utcDay(now)}T00:00:00.000Z`);
}

export function resolveCachePolicy(config: Pick<Config, 'NODE_ENV' | 'DOMAIN_CACHE_MINUTES' | 'SERP_PROVIDER' | 'METRICS_PROVIDER' | 'SERP_LOCATION_CODE' | 'SERP_LANGUAGE'>): {
  cacheScope: string | undefined;
  cacheTtlMs: number | undefined;
} {
  const cacheScope =
    config.SERP_PROVIDER !== 'mock' || config.METRICS_PROVIDER !== 'none'
      ? `${DISCOVERY_FINGERPRINT}:${config.SERP_PROVIDER}:${config.METRICS_PROVIDER}:${config.SERP_LOCATION_CODE}:${config.SERP_LANGUAGE}`
      : undefined;
  const minutes =
    config.DOMAIN_CACHE_MINUTES ??
    (config.NODE_ENV === 'development' ? 0 : config.NODE_ENV === 'production' ? 30 : undefined);
  return { cacheScope, cacheTtlMs: minutes !== undefined ? minutes * 60_000 : undefined };
}

export async function buildApp(deps: AppDeps): Promise<FastifyInstance> {
  const { config } = deps;
  const app = Fastify({
    logger: {
      level: config.NODE_ENV === 'test' ? 'silent' : config.LOG_LEVEL,
      redact: ['req.headers.authorization', 'req.headers.cookie', 'req.headers["x-claim-token"]'],
    },
    // Client IP (rate limits) comes from X-Forwarded-For, trusting exactly TRUST_PROXY_HOPS proxies in production.
    trustProxy: proxyTrust(config),
    bodyLimit: 64 * 1024,
  });

  const store = deps.store ?? new InMemoryAnalysisStore(config.HASH_SECRET);
  const accounts = deps.accounts ?? new InMemoryAccountStore();
  const campaigns = deps.campaigns ?? new InMemoryCampaignStore();
  const limiter = deps.limiter ?? new MemoryLimiter();
  const spend = deps.spend ?? new MemorySpendTracker();
  const rawMailer = deps.mailer ?? createConfiguredMailer(config) ?? new ConsoleMailer(app.log);
  const quotas =
    deps.quotas ??
    new QuotaAlertService({
      config,
      mailer: rawMailer,
      ...(deps.redis ? { redis: deps.redis } : {}),
      log: app.log,
    });
  const mailer = config.SMTP_URL || config.BREVO_API_KEY || config.RESEND_API_KEY ? withMailerQuota(rawMailer, quotas) : rawMailer;
  const auth = deps.auth ?? createAuth({ config, mailer, log: app.log, ...(deps.db ? { db: deps.db } : {}) });
  const fetcher = deps.fetcher ?? createSafeFetch({ userAgent: `LinktunoBot/1.0 (+${config.BOT_CONTACT_URL})` });
  const providers = deps.providers ?? createProviders(config, { fetcher, ...(deps.db ? { metricsCache: new PgMetricsCache(deps.db) } : {}) });
  const rawEmailProvider = createEmailProvider(config, providers);
  const trackedEmailProvider = ['smtp', 'brevo', 'resend'].includes(config.EMAIL_PROVIDER) ? withEmailProviderQuota(rawEmailProvider, quotas) : rawEmailProvider;
  const { cacheScope, cacheTtlMs } = resolveCachePolicy(config);
  const runner =
    deps.runner ??
    new InlineRunner({
      store,
      providers,
      fetcher,
      stepDelayMs: config.STEP_DELAY_MS,
      keywordCount: config.ANALYSIS_KEYWORDS,
      profileSites: config.SERP_PROVIDER !== 'mock',
      quality: { minRank: config.MIN_RANK, maxSpam: config.MAX_SPAM_SCORE, lookups: config.METRICS_LOOKUPS },
      ...(cacheScope ? { cacheScope } : {}),
      ...(cacheTtlMs !== undefined ? { cacheTtlMs } : {}),
      spend,
      quotas,
      serpCallsPerKeyword: config.SERP_PROVIDER === 'serpapi',
      log: app.log,
    });

  await app.register(helmet, { contentSecurityPolicy: false }); // CSP is set by the frontend (HTML origin)
  await app.register(rateLimit, {
    global: true,
    max: 120,
    timeWindow: '1 minute',
    // Shared counters across instances when Redis is available.
    ...(deps.redis ? { redis: deps.redis, nameSpace: 'rl-global:' } : {}),
  });

  // CSRF: cookie-authenticated, state-changing requests must originate from our own web origin.
  // Applies to /api/auth/* too, on top of the library's own check (which it disables when NODE_ENV=test).
  // Webhooks and HMAC-signed publisher opt-out/reply links are authenticated by signature instead.
  const publicOrigin = new URL(config.PUBLIC_URL).origin;
  app.addHook('onRequest', async (req, reply) => {
    if (!['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) return;
    if (
      !req.url.startsWith('/api/') ||
      req.url.startsWith('/api/webhooks/') ||
      req.url.startsWith('/api/outreach/unsubscribe/') ||
      req.url.startsWith('/api/outreach/reply/')
    ) {
      return;
    }
    const origin = req.headers.origin;
    const bad = origin ? origin !== publicOrigin : Boolean(req.headers.cookie);
    if (bad) {
      // Most often a deploy misconfiguration: PUBLIC_URL differs from the site's real URL.
      req.log.warn({ origin: origin ?? null, expected: publicOrigin }, 'rejected cross-site request (check PUBLIC_URL)');
      return reply.code(403).send(err('BAD_ORIGIN', 'Cross-site requests are not allowed.'));
    }
  });

  // Report server errors (5xx) to monitoring; the response itself is unchanged. No bodies or headers are attached.
  app.addHook('onError', async (req, _reply, error) => {
    if ((error.statusCode ?? 500) >= 500) captureError(error, { route: req.routeOptions?.url, method: req.method });
  });

  registerAuthRoutes(app, { auth, config, limiter, captcha: providers.captcha });
  registerAccountRoutes(app, { auth, accounts, fetcher, limiter });
  registerCampaignRoutes(app, { auth, config, store, accounts, campaigns, fetcher });
  let onUnmatchedEvent: ((ev: { messageId: string; type: EmailEventType }) => Promise<unknown>) | undefined;
  const catalog = deps.db ? new PublisherCatalogRepo(deps.db.$client) : null;
  if (deps.db && catalog) {
    // Marketplace (wallet, orders, operator tools) needs Postgres: money moves in database transactions.
    const pool = deps.db.$client;
    const orders = new OrderService(pool, {
      feeBps: config.FEE_BPS,
      minFee: config.MIN_FEE_MINOR,
      minFeeByCurrency: { INR: config.MIN_FEE_MINOR, USD: config.MIN_FEE_USD_MINOR },
      maxFeeByCurrency: {
        ...(config.MAX_FEE_INR_MINOR > 0 ? { INR: config.MAX_FEE_INR_MINOR } : {}),
        ...(config.MAX_FEE_USD_MINOR > 0 ? { USD: config.MAX_FEE_USD_MINOR } : {}),
      },
    });
    const paymentProvider = createPaymentProvider(config);
    const ledger = new PgLedgerRepo(pool);
    const outreach = new OutreachService({ pool, orders, catalog, analyses: store, accounts, campaigns, email: trackedEmailProvider, mailer, config, log: app.log });
    const paymentService = paymentProvider
      ? new PaymentService(
          pool,
          ledger,
          paymentProvider,
          config.PUBLIC_URL,
          resolvePaymentCurrency(config),
          async (orderId, userId) => {
            try {
              const o = await orders.approve(orderId, userId);
              await outreach.sendApprovedNotice(o).catch((e) => app.log.error({ err: e, orderId: o.id }, 'approved publisher notice failed'));
            } catch (e) {
              // Concurrent webhook + browser capture or already-approved order: safe to ignore BAD_TRANSITION.
              if (!(e instanceof OrderError && e.code === 'BAD_TRANSITION')) throw e;
            }
          },
        )
      : null;

    registerMarketplaceRoutes(app, {
      auth, config, store, accounts, orders, providers, spend, siteLimitFor,
      ledger,
      linkChecker: createLinkChecker(fetcher),
      // First email goes out as soon as the order is placed; a failure is logged and the operator can retry from the queue.
      onOrderPlaced: deps.onOrderPlaced ?? (async (o) => {
        try {
          await outreach.send(o);
        } catch (e) {
          app.log.error({ err: e, orderId: o.id }, 'outreach failed');
        }
      }),
      onOrderQuoted: async (o) => {
        await outreach.notifyBuyerQuoteReady(o).catch((e) => app.log.error({ err: e, orderId: o.id }, 'buyer quote alert failed'));
      },
      onOrderApproved: async (o) => {
        await outreach.sendApprovedNotice(o).catch((e) => app.log.error({ err: e, orderId: o.id }, 'approved publisher notice failed'));
      },
      onOrderCompleted: async (o) => {
        await outreach.notifyBuyerOrderCompleted(o).catch((e) => app.log.error({ err: e, orderId: o.id }, 'buyer completion alert failed'));
      },
      onOrderRefunded: async (o) => {
        if (paymentService) {
          try {
            await paymentService.refundOrderPayment(o.id, `Order ${o.status}`);
          } catch (e) {
            app.log.error({ err: e, orderId: o.id }, 'order refund-to-source failed');
          }
        }
        if (o.status === 'failed_verification' || o.status === 'refunded') {
          await outreach.notifyBuyerOrderRefunded(o).catch((e) => app.log.error({ err: e, orderId: o.id }, 'buyer refund alert failed'));
        }
      },
    });
    const payouts = new PayoutService(pool, ledger, createCipher(config), config.PAYOUT_COOLING_DAYS);
    registerOutreachRoutes(app, { auth, config, outreach, payouts });
    registerPayoutRoutes(app, { auth, config, payouts });
    onUnmatchedEvent = (ev) => outreach.recordDelivery(ev.messageId, ev.type);
    if (paymentService) {
      registerPaymentRoutes(app, {
        auth,
        config,
        payments: paymentService,
        orders,
      });
    }
  }

  const sendMode = deps.sendMode ?? 'inline';
  const dispatcher: SendDispatcher =
    deps.dispatcher ??
    new InlineSendDispatcher(
      new SendPipeline({ campaigns, analyses: store, accounts, email: trackedEmailProvider, config, log: app.log }),
      app.log,
    );
  registerSendingRoutes(app, { auth, config, store, accounts, campaigns, fetcher, dispatcher, useOutbox: sendMode === 'outbox', ...(onUnmatchedEvent ? { onUnmatchedEvent } : {}), log: app.log });
  // RFC 8058 one-click unsubscribe is POSTed by mail providers as a form body.
  app.addContentTypeParser('application/x-www-form-urlencoded', { parseAs: 'string' }, (_req, body, done) => done(null, body));

  const ipHash = (ip: string) => createHmac('sha256', config.HASH_SECRET).update(`${utcDay()}|${ip}`).digest('hex');

  app.get('/api/health', async () => ({ ok: true, mode: config.PROVIDER_MODE }));

  app.get('/api/ready', async (_req, reply) => {
    const results: Record<string, 'ok' | 'fail'> = {};
    for (const [name, probe] of Object.entries(deps.readiness ?? {})) {
      try {
        await probe();
        results[name] = 'ok';
      } catch {
        results[name] = 'fail';
      }
    }
    const ready = Object.values(results).every((v) => v === 'ok');
    return reply.code(ready ? 200 : 503).send({ ready, checks: results });
  });

  // Operator-only free-tier quota dashboard + test alert button.
  const needQuotaOperator = async (req: FastifyRequest) => {
    const u = await resolveSessionUser(req, auth);
    if (!u) return { code: 401 as const, body: err('UNAUTHORIZED', 'Please log in.') };
    if (!u.emailVerified || !config.OPERATOR_EMAILS.includes(u.email.toLowerCase())) {
      return { code: 403 as const, body: err('FORBIDDEN', 'Operator access only.') };
    }
    return { code: 200 as const };
  };

  app.get('/api/operator/quotas', async (req, reply) => {
    const gate = await needQuotaOperator(req);
    if (gate.code !== 200) return reply.code(gate.code).send(gate.body);
    reply.header('cache-control', 'no-store');
    return {
      recipients: quotas.recipients,
      thresholds: quotas.thresholds,
      quotas: await quotas.snapshot(deps.db?.$client),
    };
  });

  app.post('/api/operator/quotas/test', async (req, reply) => {
    const gate = await needQuotaOperator(req);
    if (gate.code !== 200) return reply.code(gate.code).send(gate.body);
    try {
      const res = await quotas.sendTestAlert(deps.db?.$client);
      return { ok: true, sentTo: res.sentTo, quotas: res.quotas };
    } catch (e) {
      return reply.code(400).send(err('BAD_INPUT', e instanceof Error ? e.message : 'Could not send test alert.'));
    }
  });

  app.post('/api/validate-url', { config: { rateLimit: { max: 60, timeWindow: '1 minute' } } }, async (req, reply) => {
    const body = ValidateUrlRequest.safeParse(req.body);
    if (!body.success) return reply.code(400).send(err('BAD_REQUEST', 'A url string is required.'));
    const r = normalizeUrl(body.data.url);
    const res: ValidateUrlResponse = r.ok
      ? { valid: true, normalizedUrl: r.normalizedUrl, analysedDomain: r.analysedDomain }
      : { valid: false, reason: r.reason, message: r.message };
    return res;
  });

  app.post('/api/analyses', async (req, reply) => {
    const body = CreateAnalysisRequest.safeParse(req.body);
    if (!body.success) return reply.code(400).send(err('BAD_REQUEST', 'A url string is required.'));

    const url = normalizeUrl(body.data.url);
    if (!url.ok) return reply.code(400).send(err('INVALID_URL', url.message, url.reason));

    const sessionUser = await resolveSessionUser(req, auth);

    // Per-caller limits: anonymous 5/hour per IP, logged-in 30/day per user.
    if (sessionUser) {
      const used = await store.countCreatedSince(sessionUser.id, startOfUtcDay());
      if (used >= config.LOGGED_IN_ANALYSES_PER_DAY) {
        return reply.code(429).send(err('DAILY_LIMIT', `You've reached today's limit of ${config.LOGGED_IN_ANALYSES_PER_DAY} analyses. It resets at midnight UTC.`));
      }
    } else {
      const r = await limiter.hit(`anon-analyses:${req.ip}`, config.ANALYSES_PER_HOUR, 3600);
      if (!r.allowed) {
        reply.header('retry-after', String(r.retryAfterSec));
        return reply.code(429).send(err('RATE_LIMITED', 'Too many analyses from this network. Create a free account or try again later.'));
      }
      const human = await providers.captcha.verify(body.data.captchaToken, req.ip);
      if (!human) return reply.code(403).send(err('CAPTCHA_FAILED', 'Please complete the verification and try again.'));
    }

    // Global provider-spend guard.
    if (config.GLOBAL_DAILY_SPEND_LIMIT > 0 && (await spend.today()) >= config.GLOBAL_DAILY_SPEND_LIMIT) {
      return reply.code(429).send(err('SPEND_LIMIT', "We're at capacity for today. Please try again tomorrow."));
    }

    const { analysis, claimToken } = await store.create({
      inputUrl: url.normalizedUrl,
      analysedDomain: url.analysedDomain,
      ipHash: ipHash(req.ip),
      userId: sessionUser?.id ?? null,
      ...(body.data.fresh ? { fresh: true } : {}),
    });
    try {
      await runner.start(analysis.id);
    } catch (e) {
      req.log.error({ err: e, analysisId: analysis.id }, 'could not enqueue analysis');
      await store.update(analysis.id, { status: 'failed', error: { code: 'INTERNAL', message: 'Something went wrong on our side. Please try again.' } });
      return reply.code(503).send(err('UNAVAILABLE', 'We could not start the analysis. Please try again in a moment.'));
    }
    const res: CreateAnalysisResponse = { analysisId: analysis.id, claimToken };
    return reply.code(201).send(res);
  });

  // Dashboard: the signed-in user's own analyses (summaries only: no targets, no contact data).
  app.get('/api/analyses', async (req, reply) => {
    const user = await resolveSessionUser(req, auth);
    if (!user) return reply.code(401).send(err('UNAUTHORIZED', 'Please log in.'));
    const items = await store.listByUser(user.id, 50);
    reply.header('cache-control', 'no-store');
    return {
      analyses: items.map((a) => ({ ...a, createdAt: a.createdAt.toISOString() })),
    };
  });

  /** How many sites a user may see/order per analysis: everything on a paid plan, FREE_SITE_LIMIT otherwise. */
  async function siteLimitFor(userId: string | null | undefined): Promise<number> {
    if (userId && deps.db) {
      const r = await deps.db.$client.query('select plan from users where id = $1', [userId]);
      if (r.rows[0]?.plan === 'pro') return Infinity;
    }
    return config.FREE_SITE_LIMIT;
  }

  // Access = authenticated owner OR valid, unexpired claim token. Never decrypts contact emails (ADR-006).
  async function authorise(id: string, req: FastifyRequest) {
    const analysis = await store.get(id, { decryptContacts: false });
    if (!analysis) return { status: 404 as const };
    const sessionUser = await resolveSessionUser(req, auth);
    if (sessionUser && analysis.userId === sessionUser.id) {
      return { status: 200 as const, analysis, unlocked: true };
    }
    const token = typeof req.headers['x-claim-token'] === 'string' ? req.headers['x-claim-token'] : undefined;
    if (!claimTokenMatches(analysis, token)) return { status: 403 as const };
    return { status: 200 as const, analysis, unlocked: false };
  }

  app.get<{ Params: { id: string } }>('/api/analyses/:id', async (req, reply) => {
    const a = await authorise(req.params.id, req);
    if (a.status === 404) return reply.code(404).send(err('NOT_FOUND', 'Analysis not found.'));
    if (a.status === 403) return reply.code(403).send(err('FORBIDDEN', 'You do not have access to this analysis.'));
    const catalogMap = catalog ? await catalog.getMany(a.analysis.targets.map((t) => t.domain)) : undefined;
    reply.header('cache-control', 'no-store');
    const limit = a.unlocked ? await siteLimitFor(a.analysis.userId) : undefined;
    return toAnalysisView(a.analysis, providers.isMock, a.unlocked, catalogMap, limit);
  });

  // Full list for the analysis OWNER only (a claim token is not enough). Plaintext emails are never decrypted or serialised.
  app.get<{ Params: { id: string }; Querystring: { page?: string } }>('/api/analyses/:id/targets', async (req, reply) => {
    const user = await resolveSessionUser(req, auth);
    if (!user) return reply.code(401).send(err('UNAUTHORIZED', 'Please log in.'));
    const analysis = await store.get(req.params.id, { decryptContacts: false });
    if (!analysis) return reply.code(404).send(err('NOT_FOUND', 'Analysis not found.'));
    if (analysis.userId !== user.id) return reply.code(403).send(err('FORBIDDEN', 'You do not have access to this analysis.'));
    const raw = Number(req.query.page ?? 1);
    if (!Number.isInteger(raw) || raw < 1 || raw > 10_000) return reply.code(400).send(err('BAD_REQUEST', 'Invalid page.'));
    const limit = await siteLimitFor(user.id);
    const allowed = analysis.targets.slice(0, limit);
    const total = allowed.length;
    const totalPages = Math.max(1, Math.ceil(total / TARGETS_PAGE_SIZE));
    const start = (raw - 1) * TARGETS_PAGE_SIZE;
    const slice = allowed.slice(start, start + TARGETS_PAGE_SIZE);
    const catalogMap = catalog ? await catalog.getMany(slice.map((t) => t.domain)) : undefined;
    const res: TargetsPage = {
      items: slice.map((t) => toTargetView(t, catalogMap)),
      page: raw,
      pageSize: TARGETS_PAGE_SIZE,
      total,
      totalPages,
      selectable: allowed.filter(hasTargetContact).length,
      lockedCount: Math.max(0, analysis.targets.length - allowed.length),
      pending: allowed.filter((t) => t.contactStatus === 'pending').length,
    };
    reply.header('cache-control', 'no-store');
    return res;
  });

  app.post<{ Params: { id: string } }>('/api/analyses/:id/topic-ideas', async (req, reply) => {
    const user = await resolveSessionUser(req, auth);
    if (!user) return reply.code(401).send(err('UNAUTHORIZED', 'Please log in.'));
    const analysis = await store.get(req.params.id, { decryptContacts: false });
    if (!analysis) return reply.code(404).send(err('NOT_FOUND', 'Analysis not found.'));
    if (analysis.userId !== user.id) return reply.code(403).send(err('FORBIDDEN', 'You do not have access to this analysis.'));
    if (providers.llm) {
      await spend.add(COST.llmCall);
      await quotas.record('llm', 1);
    }
    const topics = await suggestEditorialTopics(providers.llm, {
      ownDomain: analysis.analysedDomain,
      niche: analysis.niche ?? analysis.category ?? analysis.analysedDomain,
      targetDomains: analysis.targets.slice(0, 8).map((t) => t.domain),
    });
    return { topics };
  });

  app.post<{ Params: { id: string } }>('/api/analyses/:id/category', async (req, reply) => {
    const body = SetCategoryRequest.safeParse(req.body);
    if (!body.success) return reply.code(400).send(err('BAD_REQUEST', 'Choose a valid category.'));
    const a = await authorise(req.params.id, req);
    if (a.status === 404) return reply.code(404).send(err('NOT_FOUND', 'Analysis not found.'));
    if (a.status === 403) return reply.code(403).send(err('FORBIDDEN', 'You do not have access to this analysis.'));
    const ok = await store.setCategoryIfAwaiting(a.analysis.id, body.data.category);
    if (!ok) return reply.code(409).send(err('NOT_AWAITING', 'This analysis is not waiting for a category.'));
    await runner.resume(a.analysis.id);
    return { ok: true };
  });

  app.post<{ Params: { id: string } }>('/api/analyses/:id/claim', async (req, reply) => {
    const sessionUser = await resolveSessionUser(req, auth);
    if (!sessionUser) return reply.code(401).send(err('UNAUTHORIZED', 'Please log in or sign up first.'));

    const body = ClaimAnalysisRequest.safeParse(req.body);
    if (!body.success) return reply.code(400).send(err('BAD_REQUEST', 'A valid claim token is required.'));

    const analysis = await store.get(req.params.id, { decryptContacts: false });
    if (!analysis) return reply.code(404).send(err('NOT_FOUND', 'Analysis not found.'));

    // Re-claiming your own analysis is a harmless no-op (e.g. double effect on page load).
    if (analysis.userId === sessionUser.id) {
      const res: ClaimAnalysisResponse = { ok: true };
      return res;
    }
    if (analysis.userId !== null || !claimTokenMatches(analysis, body.data.claimToken)) {
      return reply.code(403).send(err('FORBIDDEN', 'You do not have access to claim this analysis.'));
    }

    // Atomic claim: exactly one concurrent caller wins; the loser gets 409.
    const claimed = await store.claim(analysis.id, sessionUser.id, hashClaimToken(body.data.claimToken));
    if (!claimed) return reply.code(409).send(err('ALREADY_CLAIMED', 'This analysis was already claimed.'));

    // Contacts for the targets hidden from the anonymous preview are looked up in the background.
    if (analysis.targets.some((t) => t.contactStatus === 'pending')) await runner.enrichContacts(analysis.id);

    const res: ClaimAnalysisResponse = { ok: true };
    return res;
  });

  return app;
}

/** Fastify trustProxy: trust the nearest `TRUST_PROXY_HOPS` hops (production only), so req.ip is the real client. */
export function proxyTrust(config: Pick<Config, 'NODE_ENV' | 'TRUST_PROXY_HOPS'>): false | ((addr: string, hop: number) => boolean) {
  if (config.NODE_ENV !== 'production' || config.TRUST_PROXY_HOPS === 0) return false;
  const hops = config.TRUST_PROXY_HOPS;
  return (_addr, hop) => hop < hops;
}

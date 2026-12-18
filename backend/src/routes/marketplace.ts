import { detectSiteType, type Providers } from '@linktuno/providers';
import { userAvailable, userHeld, topUp, type LedgerCurrency, type OrderStatus } from '@linktuno/core';
import type { ApiErrorBody } from '@linktuno/shared-types';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { AccountStore } from '../account-store';
import type { Auth } from '../auth/create-auth';
import { resolveMinTopUp, resolvePaymentCurrency, type Config } from '../config';
import { COST, type SpendTracker } from '../infra/spend';
import { OrderError, OrderService, type LinkChecker, type Order } from '../orders/order-service';
import { PgLedgerRepo } from '../stores/pg-ledger-repo';
import type { AnalysisStore } from '../store';
import { resolveSessionUser, type SessionUser } from './auth';

export interface MarketplaceRouteDeps {
  accounts: AccountStore;
  auth: Auth;
  config: Config;
  store: AnalysisStore;
  orders: OrderService;
  ledger: PgLedgerRepo;
  linkChecker: LinkChecker;
  providers?: Providers;
  /** Per-user cap on orderable sites per analysis (plan gating). */
  siteLimitFor?: (userId: string) => Promise<number>;
  spend?: SpendTracker;
  /** Called when a customer places an order, so the outreach email can be queued (Step 3). */
  onOrderPlaced?: (order: Order) => void | Promise<void>;
  /** Called after an order transitions into a refunded/cancelled/declined/failed_verification state so per-order gateway payments can refund back to source. */
  onOrderRefunded?: (order: Order) => void | Promise<void>;
  /** Called when an order is quoted (by operator), so the buyer receives a quote-ready email notification. */
  onOrderQuoted?: (order: Order) => void | Promise<void>;
  /** Called when a buyer approves & locks escrow (`held`), so the publisher receives the 2nd escrow-funded email. */
  onOrderApproved?: (order: Order) => void | Promise<void>;
  /** Called when a live link passes verification (`released`), so the buyer receives a completion email. */
  onOrderCompleted?: (order: Order) => void | Promise<void>;
}

const err = (code: string, message: string): ApiErrorBody => ({ error: { code, message } });
const STATUS: Record<OrderError['code'], number> = { NOT_FOUND: 404, FORBIDDEN: 403, BAD_TRANSITION: 409, NO_QUOTE: 409, INSUFFICIENT_FUNDS: 402, BAD_INPUT: 400 };

export const MAX_EXCHANGE_RANK_GAP = 25;

function isValidHttpUrl(raw: string): boolean {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return false;
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;
  if (u.username || u.password) return false;
  const host = u.hostname.toLowerCase();
  return host.includes('.') && !host.startsWith('.') && !host.endsWith('.');
}

const Money = z.number().int().min(0).max(100_000_000_00);
const PlaceOrders = z.object({
  analysisId: z.string().uuid(),
  targetIds: z.array(z.string().uuid()).min(1).max(20),
  kind: z.enum(['paid', 'exchange', 'free']).default('paid'),
  targetUrl: z.string().url().max(2000),
  /** targetId -> most the customer will pay, minor units. */
  budgets: z.record(z.string().uuid(), Money).default({}),
  /** Optional dev/staging override email per targetId for testing 3-role flows (gated by ALLOW_CUSTOM_OUTREACH_EMAIL). */
  customEmails: z.record(z.string().uuid(), z.string().trim().email().max(254)).default({}),
  /** Pages offered in a link exchange. */
  exchangeUrls: z.array(z.string().url().max(2000)).max(3).default([]),
  /** Proposed editorial article headlines when `kind = 'free'`. */
  pitchTopics: z.array(z.string().trim().min(6).max(160)).max(5).default([]),
  /** Optional writing samples when `kind = 'free'`. */
  sampleUrls: z.array(z.string().url().max(2000)).max(3).default([]),
  /** Optional: exact anchor text for the link, and a brief or draft for the publisher. Both can be edited later. */
  anchorText: z.string().trim().max(80).optional(),
  articleBrief: z.string().trim().max(4000).optional(),
});

const BriefBody = z.object({
  anchorText: z.string().trim().max(80).nullable().optional(),
  articleBrief: z.string().trim().max(4000).nullable().optional(),
});

export function toOrderView(o: Order) {
  return {
    id: o.id,
    domain: o.domain,
    kind: o.kind,
    budget: o.budget,
    exchangeUrls: o.exchangeUrls,
    pitchTopics: o.pitchTopics,
    sampleUrls: o.sampleUrls,
    acceptedTopic: o.acceptedTopic,
    anchorText: o.anchorText,
    articleBrief: o.articleBrief,
    status: o.status,
    currency: o.currency,
    publisherPrice: o.publisherPrice,
    fee: o.fee,
    total: o.total,
    liveUrl: o.liveUrl,
    targetUrl: o.targetUrl,
    createdAt: o.createdAt,
  };
}

export function registerMarketplaceRoutes(app: FastifyInstance, deps: MarketplaceRouteDeps): void {
  const { auth, config, store, accounts, orders, ledger, linkChecker } = deps;

  const handle = (reply: FastifyReply, e: unknown) => {
    if (e instanceof OrderError) return reply.code(STATUS[e.code]).send(err(e.code, e.message));
    throw e;
  };
  const needUser = async (req: FastifyRequest, reply: FastifyReply): Promise<SessionUser | null> => {
    const u = await resolveSessionUser(req, auth);
    if (!u) void reply.code(401).send(err('UNAUTHORIZED', 'Please log in.'));
    return u;
  };
  const needOperator = async (req: FastifyRequest, reply: FastifyReply): Promise<SessionUser | null> => {
    const u = await needUser(req, reply);
    if (!u) return null;
    if (!u.emailVerified || !config.OPERATOR_EMAILS.includes(u.email.toLowerCase())) {
      void reply.code(403).send(err('FORBIDDEN', 'Operator access only.'));
      return null;
    }
    return u;
  };
  const idOf = (req: FastifyRequest) => z.string().uuid().safeParse((req.params as { id?: string }).id);

  // ───────── wallet ─────────
  const currency: LedgerCurrency = resolvePaymentCurrency(config);
  app.get('/api/wallet', async (req, reply) => {
    const u = await needUser(req, reply);
    if (!u) return;
    reply.header('cache-control', 'no-store');
    const perOrderCheckout = config.PAYMENT_PROVIDER === 'paypal';
    return {
      currency,
      available: await ledger.balance(userAvailable(u.id)),
      held: await ledger.balance(userHeld(u.id)),
      demoTopUp: config.WALLET_DEMO_TOPUP === 'true',
      checkout: config.PAYMENT_PROVIDER !== 'none' && !perOrderCheckout,
      perOrderCheckout,
      allowCustomOutreachEmail: config.ALLOW_CUSTOM_OUTREACH_EMAIL === 'true',
      minTopUp: resolveMinTopUp(config),
      maxTopUp: config.MAX_TOPUP_MINOR,
    };
  });

  app.post('/api/wallet/top-up', async (req, reply) => {
    const u = await needUser(req, reply);
    if (!u) return;
    if (config.WALLET_DEMO_TOPUP !== 'true') return reply.code(403).send(err('TOPUP_DISABLED', 'Adding funds is not available yet.'));
    const body = z.object({ amount: Money.min(100) }).safeParse(req.body);
    if (!body.success) return reply.code(400).send(err('BAD_INPUT', 'amount must be a whole number of minor units.'));
    await ledger.append(topUp({ userId: u.id, amount: body.data.amount, currency, reference: `demo:${u.id}:${Date.now()}:${Math.random().toString(36).slice(2)}` }));
    return { available: await ledger.balance(userAvailable(u.id)) };
  });

  // ───────── customer orders ─────────
  app.post('/api/orders', async (req, reply) => {
    const u = await needUser(req, reply);
    if (!u) return;
    const body = PlaceOrders.safeParse(req.body);
    if (!body.success) return reply.code(400).send(err('BAD_INPUT', 'Choose at least one site and give the page you want linked.'));
    const analysis = await store.get(body.data.analysisId, { decryptContacts: false });
    if (!analysis || analysis.userId !== u.id) return reply.code(404).send(err('NOT_FOUND', 'Analysis not found.'));
    const byId = new Map(analysis.targets.map((t) => [t.id, t]));
    const chosen = [...new Set(body.data.targetIds)].map((id) => byId.get(id));
    if (chosen.some((t) => !t)) return reply.code(400).send(err('BAD_INPUT', 'One of the sites is not part of this analysis.'));
    const allowedIds = new Set(analysis.targets.slice(0, deps.siteLimitFor ? await deps.siteLimitFor(u.id) : Infinity).map((t) => t.id));
    if (chosen.some((t) => !allowedIds.has(t!.id))) return reply.code(402).send(err('UPGRADE_REQUIRED', 'These sites are part of the full list. Upgrade to reach out to them.'));
    if (!u.emailVerified) return reply.code(403).send(err('EMAIL_NOT_VERIFIED', 'Verify your email address before sending.'));
    const profile = await accounts.getProfile(u.id);
    if (!profile.senderName || !profile.senderAddress) {
      return reply.code(403).send(err('PROFILE_INCOMPLETE', 'Add your name and postal address in your profile before sending.'));
    }
    if (await accounts.isSendingSuspended(u.id)) {
      return reply.code(403).send(err('SENDING_SUSPENDED', 'Sending is paused for your account. Contact support.'));
    }
    if (!isValidHttpUrl(body.data.targetUrl)) {
      return reply.code(400).send(err('BAD_INPUT', 'Enter a valid http(s) URL for the page you want linked.'));
    }
    for (const rawTarget of chosen) {
      const t = rawTarget as NonNullable<typeof rawTarget>;
      const siteType = t.details?.siteType ?? detectSiteType(t.domain, t.title);
      if (siteType === 'competitor') {
        return reply.code(400).send(err('BAD_INPUT', `Direct competitors (${t.domain}) cannot be selected for outreach.`));
      }
    }
    if (body.data.kind === 'exchange') {
      if (body.data.exchangeUrls.length === 0 || !body.data.exchangeUrls.every(isValidHttpUrl)) {
        return reply.code(400).send(err('BAD_INPUT', 'For a link exchange, offer 1-3 valid http(s) page URLs.'));
      }
      let ownRank = analysis.ownRank ?? null;
      if (ownRank === null && deps.providers?.metrics) {
        try {
          const ownRes = await deps.providers.metrics.getMetrics(analysis.analysedDomain);
          if (!ownRes.fromCache) await deps.spend?.add(COST.metricsLookup);
          ownRank = ownRes.metrics?.rank ?? null;
          if (ownRank !== null) await store.update(analysis.id, { ownRank });
        } catch {
          ownRank = null;
        }
      }
      for (const rawTarget of chosen) {
        const t = rawTarget as NonNullable<typeof rawTarget>;
        const tRank = typeof t.metrics['rank'] === 'number' ? t.metrics['rank'] : null;
        if (tRank !== null && typeof ownRank === 'number' && tRank - ownRank > MAX_EXCHANGE_RANK_GAP) {
          return reply.code(400).send(
            err(
              'BAD_INPUT',
              `Authority gap is too wide for a peer link exchange with ${t.domain} (Rank ${Math.round(tRank)} vs your Rank ${Math.round(ownRank)}). Request a paid placement or editorial pitch instead.`,
            ),
          );
        }
      }
    }
    if (body.data.kind === 'free') {
      if (body.data.pitchTopics.length === 0) {
        return reply.code(400).send(err('BAD_INPUT', 'Add at least one editorial topic idea for a free guest-post pitch.'));
      }
      if (!body.data.sampleUrls.every(isValidHttpUrl)) {
        return reply.code(400).send(err('BAD_INPUT', 'Writing sample URLs must be valid http(s) URLs.'));
      }
    }
    const placed: Order[] = [];
    for (const t of chosen) {
      const target = t as NonNullable<typeof t>;
      const o = await orders.create({
        userId: u.id,
        domain: target.domain,
        kind: body.data.kind,
        currency,
        analysisId: analysis.id,
        targetUrl: body.data.targetUrl,
        exchangeUrls: body.data.kind === 'exchange' ? body.data.exchangeUrls : [],
        pitchTopics: body.data.kind === 'free' ? body.data.pitchTopics : [],
        sampleUrls: body.data.kind === 'free' ? body.data.sampleUrls : [],
        anchorText: body.data.anchorText ?? null,
        articleBrief: body.data.articleBrief ?? null,
        contactEmailOverride: config.ALLOW_CUSTOM_OUTREACH_EMAIL === 'true' ? (body.data.customEmails[target.id]?.trim() || null) : null,
        ...(body.data.kind === 'paid' && body.data.budgets[target.id] !== undefined ? { budget: body.data.budgets[target.id] as number } : {}),
      });
      placed.push(o);
      await deps.onOrderPlaced?.(o);
    }
    return reply.code(201).send({ orders: placed.map(toOrderView) });
  });

  app.get('/api/orders', async (req, reply) => {
    const u = await needUser(req, reply);
    if (!u) return;
    reply.header('cache-control', 'no-store');
    return { orders: (await orders.listForUser(u.id)).map(toOrderView) };
  });

  app.get('/api/orders/:id', async (req, reply) => {
    const u = await needUser(req, reply);
    const id = idOf(req);
    if (!u) return;
    if (!id.success) return reply.code(404).send(err('NOT_FOUND', 'Order not found.'));
    try {
      const o = await orders.get(id.data, u.id);
      return { order: toOrderView(o), events: await orders.events(o.id) };
    } catch (e) {
      return handle(reply, e);
    }
  });

  app.post('/api/orders/:id/approve', async (req, reply) => {
    const u = await needUser(req, reply);
    const id = idOf(req);
    if (!u) return;
    if (!u.emailVerified) return reply.code(403).send(err('EMAIL_NOT_VERIFIED', 'Verify your email before approving a quote.'));
    if (!id.success) return reply.code(404).send(err('NOT_FOUND', 'Order not found.'));
    try {
      const o = await orders.approve(id.data, u.id);
      await deps.onOrderApproved?.(o);
      return { order: toOrderView(o) };
    } catch (e) {
      return handle(reply, e);
    }
  });

  app.patch('/api/orders/:id/brief', async (req, reply) => {
    const u = await needUser(req, reply);
    const id = idOf(req);
    if (!u) return;
    if (!id.success) return reply.code(404).send(err('NOT_FOUND', 'Order not found.'));
    const body = BriefBody.safeParse(req.body);
    if (!body.success) return reply.code(400).send(err('BAD_INPUT', 'Anchor text must be 80 characters or fewer and the brief 4000 or fewer.'));
    try {
      return { order: toOrderView(await orders.setBrief(id.data, u.id, body.data)) };
    } catch (e) {
      return handle(reply, e);
    }
  });

  app.post('/api/orders/:id/cancel', async (req, reply) => {
    const u = await needUser(req, reply);
    const id = idOf(req);
    if (!u) return;
    if (!id.success) return reply.code(404).send(err('NOT_FOUND', 'Order not found.'));
    try {
      const o = await orders.close(id.data, 'cancelled', 'customer', u.id);
      await deps.onOrderRefunded?.(o);
      return { order: toOrderView(o) };
    } catch (e) {
      return handle(reply, e);
    }
  });

  // ───────── operator ─────────
  const op = async (req: FastifyRequest, reply: FastifyReply, fn: (id: string, body: unknown) => Promise<Order>) => {
    const u = await needOperator(req, reply);
    const id = idOf(req);
    if (!u) return;
    if (!id.success) return reply.code(404).send(err('NOT_FOUND', 'Order not found.'));
    try {
      return { order: toOrderView(await fn(id.data, req.body)) };
    } catch (e) {
      return handle(reply, e);
    }
  };

  app.get('/api/operator/orders', async (req, reply) => {
    if (!(await needOperator(req, reply))) return;
    const status = z.string().optional().safeParse((req.query as { status?: string }).status);
    return { orders: (await orders.listByStatus(status.success ? (status.data as OrderStatus | undefined) : undefined)).map(toOrderView) };
  });
  app.post('/api/operator/orders/:id/contacted', (req, reply) => op(req, reply, (id) => orders.contacted(id)));
  app.post('/api/operator/orders/:id/quote', (req, reply) =>
    op(req, reply, async (id, b) => {
      const p = z.object({ price: Money }).safeParse(b);
      if (!p.success) throw new OrderError('BAD_INPUT', 'price must be a whole number of minor units (0 for a link exchange).');
      const o = await orders.recordQuote(id, p.data.price, 'operator');
      await deps.onOrderQuoted?.(o);
      return o;
    }),
  );
  app.post('/api/operator/orders/:id/published', (req, reply) =>
    op(req, reply, (id, b) => {
      const p = z.object({ liveUrl: z.string().url().max(2000) }).safeParse(b);
      if (!p.success) throw new OrderError('BAD_INPUT', 'liveUrl must be a valid URL.');
      return orders.markPublished(id, p.data.liveUrl, 'operator');
    }),
  );
  app.post('/api/operator/orders/:id/verify', (req, reply) =>
    op(req, reply, async (id) => {
      const o = await orders.verifyAndRelease(id, linkChecker, {
        requirePublisherDomain: config.NODE_ENV === 'production' && config.FETCH_FIXTURES !== 'true',
      });
      if (o.status === 'released') await deps.onOrderCompleted?.(o);
      if (o.status === 'failed_verification') await deps.onOrderRefunded?.(o);
      return o;
    }),
  );
  app.post('/api/operator/orders/:id/decline', (req, reply) =>
    op(req, reply, async (id) => {
      const o = await orders.close(id, 'declined', 'operator');
      await deps.onOrderRefunded?.(o);
      return o;
    }),
  );
  app.post('/api/operator/orders/:id/refund', (req, reply) =>
    op(req, reply, async (id, b) => {
      const o = await orders.refundAfterRelease(id, z.object({ note: z.string().max(300) }).safeParse(b).data?.note ?? 'operator refund');
      await deps.onOrderRefunded?.(o);
      return o;
    }),
  );
}

import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import type { ApiErrorBody } from '@linktuno/shared-types';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Auth } from '../auth/create-auth';
import type { Config } from '../config';
import { OrderError } from '../orders/order-service';
import { orderIdFromAddress, replySig, replySigValid, unsubscribeSigValid, type OutreachService } from '../orders/outreach';
import { PayoutDetailsInput, PayoutError, type PayoutService } from '../payouts/service';
import { toOrderView } from './marketplace';
import { resolveSessionUser } from './auth';

const err = (code: string, message: string): ApiErrorBody => ({ error: { code, message } });
const TOLERANCE_SEC = 300;
const Reply = z.object({ id: z.string().min(1).max(200), to: z.string().min(3).max(500), from: z.string().min(3).max(500), subject: z.string().max(500).default(''), text: z.string().max(100_000).default('') });

const PAYOUT_ALLOWED_STATUSES = new Set(['held', 'published', 'verified', 'released']);

const PublisherReplyBody = z.discriminatedUnion('action', [
  z.object({
    action: z.literal('quote'),
    priceMinor: z.number().int().min(100).max(100_000_000_00),
    turnaroundDays: z.number().int().min(1).max(90).nullable().optional(),
    alsoAcceptsExchange: z.boolean().optional(),
    alsoAcceptsFree: z.boolean().optional(),
    catalogOptIn: z.boolean().optional(),
    notes: z.string().max(240).optional(),
  }),
  z.object({
    action: z.literal('accept_exchange'),
    exchangeWantUrl: z.string().url().max(500).optional(),
    turnaroundDays: z.number().int().min(1).max(90).nullable().optional(),
    catalogOptIn: z.boolean().optional(),
    notes: z.string().max(240).optional(),
  }),
  z.object({
    action: z.literal('accept_free'),
    acceptedTopic: z.string().trim().min(6).max(160),
    turnaroundDays: z.number().int().min(1).max(90).nullable().optional(),
    catalogOptIn: z.boolean().optional(),
    notes: z.string().max(240).optional(),
  }),
  z.object({ action: z.literal('mark_published'), liveUrl: z.string().url().max(2000) }),
  z.object({ action: z.literal('decline'), notes: z.string().max(240).optional() }),
  z.object({ action: z.literal('unsubscribe') }),
]);

export const signInbound = (secret: string, ts: number, raw: string | Buffer) => createHmac('sha256', secret).update(`inbound.${ts}.`).update(raw).digest('hex');

/** Constant-time Bearer token comparison using SHA-256 digests so buffer lengths always match. */
export function bearerMatches(header: string | undefined, secret: string): boolean {
  const m = /^Bearer\s+(.+)$/i.exec(header?.trim() ?? '');
  if (!m?.[1]) return false;
  const a = createHash('sha256').update(m[1]).digest();
  const b = createHash('sha256').update(secret).digest();
  return timingSafeEqual(a, b);
}

const BrevoInboundBody = z.object({
  items: z
    .array(
      z.object({
        Uuid: z.string().min(1).max(200).optional(),
        MessageId: z.string().min(1).max(200).optional(),
        Subject: z.string().max(500).optional(),
        From: z.object({ Address: z.string().min(3).max(500), Name: z.string().max(200).optional() }).optional(),
        To: z.array(z.object({ Address: z.string().min(3).max(500) })).optional(),
        RawTextBody: z.string().max(100_000).optional(),
        ExtractedMarkdownMessage: z.string().max(100_000).optional(),
      }),
    )
    .min(1)
    .max(100),
});

export function registerOutreachRoutes(app: FastifyInstance, deps: { auth: Auth; config: Config; outreach: OutreachService; payouts?: PayoutService }): void {
  const { auth, config, outreach, payouts } = deps;

  // Publisher opt-out. GET shows nothing destructive-by-prefetch-risk: link scanners may GET, so GET only confirms; POST suppresses.
  app.get('/api/outreach/unsubscribe/:orderId/:sig', async (req, reply) => {
    const { orderId, sig } = req.params as { orderId: string; sig: string };
    if (!z.string().uuid().safeParse(orderId).success || !unsubscribeSigValid(config.HASH_SECRET, orderId, sig)) return reply.code(404).type('text/plain').send('Not found');
    return reply.type('text/html').send(
      `<!doctype html><meta charset="utf-8"><title>Opt out</title><body style="font-family:sans-serif;max-width:480px;margin:60px auto"><h1>Opt out</h1><p>Stop all emails from ${config.PLATFORM_NAME} to this address?</p><form method="post"><button>Yes, opt me out</button></form></body>`,
    );
  });
  app.post('/api/outreach/unsubscribe/:orderId/:sig', async (req, reply) => {
    const { orderId, sig } = req.params as { orderId: string; sig: string };
    if (!z.string().uuid().safeParse(orderId).success || !unsubscribeSigValid(config.HASH_SECRET, orderId, sig)) return reply.code(404).send(err('NOT_FOUND', 'Not found.'));
    await outreach.unsubscribe(orderId);
    return reply.type('text/html').send('<!doctype html><meta charset="utf-8"><body style="font-family:sans-serif;max-width:480px;margin:60px auto"><h1>Done</h1><p>You will not be contacted again.</p></body>');
  });

  // 1-Click Publisher Reply Card (read-only GET + signed POST). Populates `publisher_catalog` and advances the order.
  app.get('/api/outreach/reply/:orderId/:sig', async (req, reply) => {
    const { orderId, sig } = req.params as { orderId: string; sig: string };
    if (!z.string().uuid().safeParse(orderId).success || !replySigValid(config.HASH_SECRET, orderId, sig)) {
      return reply.code(404).send(err('NOT_FOUND', 'Reply link is invalid or expired.'));
    }
    const view = await outreach.getReplyView(orderId);
    if (!view) return reply.code(404).send(err('NOT_FOUND', 'Order not found.'));
    reply.header('cache-control', 'no-store');
    const canShowPayout = PAYOUT_ALLOWED_STATUSES.has(view.status);
    return { ...view, payoutOnFile: canShowPayout && payouts ? await payouts.hasDetails(view.domain) : null };
  });

  // Publisher gives payout details once, strictly after the buyer funds escrow. Saved details cannot be overwritten from here.
  app.post('/api/outreach/payout/:orderId/:sig', { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } }, async (req, reply) => {
    const { orderId, sig } = req.params as { orderId: string; sig: string };
    if (!payouts) return reply.code(404).send(err('NOT_FOUND', 'Not available.'));
    if (!z.string().uuid().safeParse(orderId).success || !replySigValid(config.HASH_SECRET, orderId, sig)) {
      return reply.code(404).send(err('NOT_FOUND', 'Reply link is invalid or expired.'));
    }
    const body = PayoutDetailsInput.safeParse(req.body);
    if (!body.success) return reply.code(400).send(err('BAD_INPUT', body.error.issues[0]?.message ?? 'Invalid payout details.'));
    const view = await outreach.getReplyView(orderId);
    if (!view) return reply.code(404).send(err('NOT_FOUND', 'Order not found.'));
    if (!PAYOUT_ALLOWED_STATUSES.has(view.status)) {
      return reply.code(409).send(err('ESCROW_NOT_FUNDED', 'Payout details are only collected once the buyer has funded escrow.'));
    }
    try {
      await payouts.saveFirst(view.domain, body.data);
      return { ok: true };
    } catch (e) {
      if (e instanceof PayoutError) return reply.code(409).send(err(e.code, e.message));
      throw e;
    }
  });

  app.post('/api/outreach/reply/:orderId/:sig', { config: { rateLimit: { max: 20, timeWindow: '1 minute' } } }, async (req, reply) => {
    const { orderId, sig } = req.params as { orderId: string; sig: string };
    if (!z.string().uuid().safeParse(orderId).success || !replySigValid(config.HASH_SECRET, orderId, sig)) {
      return reply.code(404).send(err('NOT_FOUND', 'Reply link is invalid or expired.'));
    }
    const body = PublisherReplyBody.safeParse(req.body);
    if (!body.success) {
      return reply.code(400).send(err('BAD_INPUT', body.error.issues[0]?.message ?? 'Invalid reply details.'));
    }
    try {
      const updated = await outreach.submitReply(orderId, body.data);
      return { ok: true, order: toOrderView(updated) };
    } catch (e) {
      if (e instanceof OrderError) {
        const code = e.code === 'NOT_FOUND' ? 404 : e.code === 'BAD_TRANSITION' ? 409 : 400;
        return reply.code(code).send(err(e.code, e.message));
      }
      throw e;
    }
  });

  // Operator reads the thread to decide the quote.
  app.get('/api/operator/orders/:id/messages', async (req, reply) => {
    const u = await resolveSessionUser(req, auth);
    if (!u) return reply.code(401).send(err('UNAUTHORIZED', 'Please log in.'));
    if (!u.emailVerified || !config.OPERATOR_EMAILS.includes(u.email.toLowerCase())) return reply.code(403).send(err('FORBIDDEN', 'Operator access only.'));
    const id = z.string().uuid().safeParse((req.params as { id?: string }).id);
    if (!id.success) return reply.code(404).send(err('NOT_FOUND', 'Order not found.'));
    const replyUrl = `${config.PUBLIC_URL.replace(/\/$/, '')}/p/${id.data}/${replySig(config.HASH_SECRET, id.data)}`;
    return { messages: await outreach.messages(id.data, true), replyUrl };
  });

  // Operator sends Email #2 (signed deal/escrow portal link) once a publisher replies positively.
  app.post('/api/operator/orders/:id/send-deal-link', async (req, reply) => {
    const u = await resolveSessionUser(req, auth);
    if (!u) return reply.code(401).send(err('UNAUTHORIZED', 'Please log in.'));
    if (!u.emailVerified || !config.OPERATOR_EMAILS.includes(u.email.toLowerCase())) {
      return reply.code(403).send(err('FORBIDDEN', 'Operator access only.'));
    }
    const id = z.string().uuid().safeParse((req.params as { id?: string }).id);
    if (!id.success) return reply.code(404).send(err('NOT_FOUND', 'Order not found.'));
    try {
      const result = await outreach.sendDealLink(id.data);
      if (!result.sent) {
        const code = result.reason === 'BAD_STATUS' ? 409 : 400;
        const messages: Record<typeof result.reason, string> = {
          SENDING_DISABLED: 'Outreach sending is disabled.',
          NO_CONTACT: 'No publisher contact email found for this order.',
          SUPPRESSED: 'This publisher email is suppressed (opted out or bounced).',
          BAD_STATUS: 'Deal portal link can only be sent for matched, contacted, or quoted orders.',
        };
        return reply.code(code).send(err(result.reason, messages[result.reason]));
      }
      return { ok: true, messageId: result.messageId, replyUrl: result.replyUrl };
    } catch (e) {
      if (e instanceof OrderError) {
        const code = e.code === 'NOT_FOUND' ? 404 : e.code === 'BAD_TRANSITION' ? 409 : 400;
        return reply.code(code).send(err(e.code, e.message));
      }
      throw e;
    }
  });

  // Inbound mail provider -> us. HMAC over the exact bytes, 5-minute window, idempotent by message id.
  void app.register(async (scope) => {
    scope.addContentTypeParser('application/json', { parseAs: 'buffer' }, (_req, body, done) => done(null, body));
    scope.post('/api/webhooks/inbound-email', async (req, reply) => {
      const raw = req.body as Buffer;
      const header = String(req.headers['x-linktuno-signature'] ?? '');
      const t = /(?:^|,)t=(\d+)/.exec(header)?.[1];
      const v1 = /(?:^|,)v1=([0-9a-f]{64})/.exec(header)?.[1];
      if (!t || !v1) return reply.code(401).send(err('BAD_SIGNATURE', 'Missing signature.'));
      if (Math.abs(Date.now() / 1000 - Number(t)) > TOLERANCE_SEC) return reply.code(401).send(err('BAD_SIGNATURE', 'Stale signature.'));
      const expected = Buffer.from(signInbound(config.WEBHOOK_SECRET, Number(t), raw), 'hex');
      const given = Buffer.from(v1, 'hex');
      if (expected.length !== given.length || !timingSafeEqual(expected, given)) return reply.code(401).send(err('BAD_SIGNATURE', 'Invalid signature.'));
      let json: unknown;
      try {
        json = JSON.parse(raw.toString('utf8'));
      } catch {
        return reply.code(400).send(err('BAD_REQUEST', 'Invalid JSON.'));
      }
      const parsed = Reply.safeParse(json);
      if (!parsed.success) return reply.code(400).send(err('BAD_REQUEST', 'Invalid message.'));
      const stored = await outreach.recordReply(parsed.data);
      return { ok: true, stored };
    });
  });

  // Brevo Inbound Parsing webhook (standard JSON body, Bearer token auth).
  app.post('/api/webhooks/brevo/inbound', async (req, reply) => {
    if (!config.BREVO_WEBHOOK_TOKEN) return reply.code(404).send(err('NOT_FOUND', 'Brevo inbound webhook is not configured.'));
    if (!bearerMatches(req.headers.authorization, config.BREVO_WEBHOOK_TOKEN)) {
      return reply.code(401).send(err('BAD_SIGNATURE', 'Invalid webhook token.'));
    }
    const parsed = BrevoInboundBody.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send(err('BAD_REQUEST', 'Invalid Brevo inbound payload.'));

    let stored = 0;
    for (const item of parsed.data.items) {
      const id = item.Uuid ?? item.MessageId;
      const to = item.To?.find((x) => orderIdFromAddress(x.Address))?.Address ?? item.To?.[0]?.Address;
      const from = item.From?.Name ? `${item.From.Name} <${item.From.Address}>` : item.From?.Address;
      const text = item.ExtractedMarkdownMessage ?? item.RawTextBody ?? '';
      if (!id || !to || !from) continue;
      if (await outreach.recordReply({ id, to, from, subject: item.Subject ?? '', text })) {
        stored += 1;
      }
    }
    return { ok: true, stored };
  });
}

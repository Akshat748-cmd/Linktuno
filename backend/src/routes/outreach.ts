import { createHmac, timingSafeEqual } from 'node:crypto';
import type { ApiErrorBody } from '@linktuno/shared-types';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Auth } from '../auth/create-auth';
import type { Config } from '../config';
import { unsubscribeSigValid, type OutreachService } from '../orders/outreach';
import { resolveSessionUser } from './auth';

const err = (code: string, message: string): ApiErrorBody => ({ error: { code, message } });
const TOLERANCE_SEC = 300;
const Reply = z.object({ id: z.string().min(1).max(200), to: z.string().min(3).max(500), from: z.string().min(3).max(500), subject: z.string().max(500).default(''), text: z.string().max(100_000).default('') });

export const signInbound = (secret: string, ts: number, raw: string | Buffer) => createHmac('sha256', secret).update(`inbound.${ts}.`).update(raw).digest('hex');

export function registerOutreachRoutes(app: FastifyInstance, deps: { auth: Auth; config: Config; outreach: OutreachService }): void {
  const { auth, config, outreach } = deps;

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

  // Operator reads the thread to decide the quote.
  app.get('/api/operator/orders/:id/messages', async (req, reply) => {
    const u = await resolveSessionUser(req, auth);
    if (!u) return reply.code(401).send(err('UNAUTHORIZED', 'Please log in.'));
    if (!u.emailVerified || !config.OPERATOR_EMAILS.includes(u.email.toLowerCase())) return reply.code(403).send(err('FORBIDDEN', 'Operator access only.'));
    const id = z.string().uuid().safeParse((req.params as { id: string }).id);
    if (!id.success) return reply.code(404).send(err('NOT_FOUND', 'Order not found.'));
    return { messages: await outreach.messages(id.data, true) };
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
}

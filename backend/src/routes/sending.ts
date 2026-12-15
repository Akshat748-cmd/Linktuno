import { createHmac, timingSafeEqual } from 'node:crypto';
import { utcDay } from '@linktuno/core';
import type { SafeFetcher } from '@linktuno/net';
import type { ApiErrorBody } from '@linktuno/shared-types';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { AccountStore } from '../account-store';
import type { Auth } from '../auth/create-auth';
import type { CampaignStore, EmailEventType } from '../campaign-store';
import { checkSendGates } from '../campaigns/gates';
import { evaluateUserHealth } from '../campaigns/send-pipeline';
import type { Config } from '../config';
import type { AnalysisStore } from '../store';
import { toCampaignView } from './campaigns';
import { resolveSessionUser } from './auth';

/** Hands freshly reserved recipients to a sender. Queue mode: a no-op (the outbox relay does it). Inline: runs them. */
export interface SendDispatcher {
  dispatch(campaignTargetIds: string[]): void | Promise<void>;
}

export interface SendingRouteDeps {
  auth: Auth;
  config: Config;
  store: AnalysisStore;
  accounts: AccountStore;
  campaigns: CampaignStore;
  fetcher: SafeFetcher;
  dispatcher: SendDispatcher;
  /** true = write outbox rows in the /send transaction (queue mode). */
  useOutbox: boolean;
  /** Delivery feedback for mail that is not part of a campaign (marketplace order outreach). */
  onUnmatchedEvent?: (ev: { messageId: string; type: EmailEventType }) => Promise<unknown>;
  log: { warn: (o: unknown, m?: string) => void; info: (o: unknown, m?: string) => void };
}

const err = (code: string, message: string, extra?: Record<string, unknown>): ApiErrorBody =>
  ({ error: { code, message, ...(extra ?? {}) } }) as ApiErrorBody;

const TOKEN_RE = /^[A-Za-z0-9_-]{20,80}$/;
const SIGNATURE_TOLERANCE_SEC = 300;

export function signWebhook(secret: string, timestamp: number, rawBody: string | Buffer): string {
  return createHmac('sha256', secret).update(`${timestamp}.`).update(rawBody).digest('hex');
}

const WebhookBody = z.object({
  events: z
    .array(
      z.object({
        id: z.string().min(1).max(200),
        type: z.enum(['delivered', 'bounce_hard', 'bounce_soft', 'complaint']),
        messageId: z.string().min(1).max(500),
      }),
    )
    .min(1)
    .max(500),
});

export function registerSendingRoutes(app: FastifyInstance, deps: SendingRouteDeps): void {
  const { auth, config, store, accounts, campaigns, fetcher, dispatcher, useOutbox, log, onUnmatchedEvent } = deps;

  app.post<{ Params: { id: string } }>('/api/campaigns/:id/send', async (req, reply) => {
    const user = await resolveSessionUser(req, auth);
    if (!user) return reply.code(401).send(err('UNAUTHORIZED', 'Please log in.'));
    if (config.SENDING_ENABLED !== 'true') return reply.code(503).send(err('SENDING_PAUSED', 'Sending is temporarily paused. Please try again later.'));

    const campaign = await campaigns.get(req.params.id);
    if (!campaign) return reply.code(404).send(err('NOT_FOUND', 'Campaign not found.'));
    if (campaign.userId !== user.id) return reply.code(403).send(err('FORBIDDEN', 'You do not have access to this campaign.'));
    if (campaign.status !== 'draft') return reply.code(409).send(err('ALREADY_SENT', 'This campaign has already been sent.'));

    const analysis = await store.get(campaign.analysisId, { decryptContacts: false });
    if (!analysis) return reply.code(404).send(err('NOT_FOUND', 'Analysis not found.'));
    const gate = await checkSendGates({ user, analysis, accounts, fetcher });
    if (!gate.ok) return reply.code(gate.status).send(err(gate.code, gate.message));

    const result = await campaigns.send({ userId: user.id, campaignId: campaign.id, cap: config.DAILY_SEND_CAP, dayUtc: utcDay(), useOutbox });
    if (!result.ok) {
      if (result.reason === 'QUOTA') {
        return reply.code(429).send(err('DAILY_QUOTA', `You can send ${result.remaining} more email${result.remaining === 1 ? '' : 's'} today. Reduce your selection or try again tomorrow.`, { remaining: result.remaining }));
      }
      if (result.reason === 'NOT_DRAFT') return reply.code(409).send(err('ALREADY_SENT', 'This campaign has already been sent.'));
      if (result.reason === 'FORBIDDEN') return reply.code(403).send(err('FORBIDDEN', 'You do not have access to this campaign.'));
      return reply.code(404).send(err('NOT_FOUND', 'Campaign not found.'));
    }

    if (!useOutbox) await dispatcher.dispatch(result.queuedIds);
    const fresh = await campaigns.get(campaign.id);
    return reply.code(202).send({ queued: result.queuedIds.length, skipped: result.skipped, remaining: result.remaining, campaign: fresh ? toCampaignView(fresh) : null });
  });

  // ───────── unsubscribe (public, token-authenticated; GET never changes state) ─────────
  const unsubLimit = { config: { rateLimit: { max: 30, timeWindow: '1 minute' } } };

  app.get<{ Params: { token: string } }>('/api/unsubscribe/:token', unsubLimit, async (req, reply) => {
    if (!TOKEN_RE.test(req.params.token)) return reply.code(404).send(err('NOT_FOUND', 'This link is not valid.'));
    const info = await campaigns.findByUnsubscribeToken(req.params.token);
    if (!info) return reply.code(404).send(err('NOT_FOUND', 'This link is not valid.'));
    reply.header('cache-control', 'no-store');
    return { domain: info.domain, alreadyUnsubscribed: await campaigns.isSuppressed(info.recipientEmailHash) };
  });

  // Also the target of the List-Unsubscribe-Post one-click header: no cookie/Origin, so the CSRF hook lets it through.
  app.post<{ Params: { token: string } }>('/api/unsubscribe/:token', unsubLimit, async (req, reply) => {
    if (!TOKEN_RE.test(req.params.token)) return reply.code(404).send(err('NOT_FOUND', 'This link is not valid.'));
    const info = await campaigns.findByUnsubscribeToken(req.params.token);
    if (!info) return reply.code(404).send(err('NOT_FOUND', 'This link is not valid.'));
    await campaigns.suppress(info.recipientEmailHash, info.hashKid, 'unsubscribed'); // idempotent
    return { ok: true };
  });

  // ───────── provider webhook: HMAC-signed, idempotent, monotonic ─────────
  void app.register(async (scope) => {
    // Signature is computed over the exact bytes, so this scope keeps the raw body.
    scope.addContentTypeParser('application/json', { parseAs: 'buffer' }, (_req, body, done) => done(null, body));

    scope.post('/api/webhooks/email', async (req, reply) => {
      const raw = req.body as Buffer;
      const header = String(req.headers['x-linktuno-signature'] ?? '');
      const t = /(?:^|,)t=(\d+)/.exec(header)?.[1];
      const v1 = /(?:^|,)v1=([0-9a-f]{64})/.exec(header)?.[1];
      if (!t || !v1) return reply.code(401).send(err('BAD_SIGNATURE', 'Missing signature.'));
      if (Math.abs(Date.now() / 1000 - Number(t)) > SIGNATURE_TOLERANCE_SEC) return reply.code(401).send(err('BAD_SIGNATURE', 'Stale signature.'));
      const expected = Buffer.from(signWebhook(config.WEBHOOK_SECRET, Number(t), raw), 'hex');
      const given = Buffer.from(v1, 'hex');
      if (expected.length !== given.length || !timingSafeEqual(expected, given)) return reply.code(401).send(err('BAD_SIGNATURE', 'Invalid signature.'));

      let json: unknown;
      try {
        json = JSON.parse(raw.toString('utf8'));
      } catch {
        return reply.code(400).send(err('BAD_REQUEST', 'Invalid JSON.'));
      }
      const parsed = WebhookBody.safeParse(json);
      if (!parsed.success) return reply.code(400).send(err('BAD_REQUEST', 'Invalid event payload.'));

      let processed = 0;
      const affected = new Set<string>();
      for (const ev of parsed.data.events) {
        const r = await campaigns.recordEvent({ providerEventId: ev.id, providerMessageId: ev.messageId, type: ev.type as EmailEventType, raw: ev });
        if (r.fresh) processed += 1;
        if (r.fresh && r.userId) affected.add(r.userId);
        if (r.fresh && !r.userId && onUnmatchedEvent) await onUnmatchedEvent({ messageId: ev.messageId, type: ev.type as EmailEventType });
      }
      for (const userId of affected) await evaluateUserHealth({ campaigns, accounts, log: { ...log, error: log.warn } }, userId);
      return { ok: true, processed, duplicates: parsed.data.events.length - processed };
    });
  });
}

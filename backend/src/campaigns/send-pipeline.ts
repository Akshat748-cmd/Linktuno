import type { EmailProvider } from '@linktuno/providers';
import type { AccountStore } from '../account-store';
import type { CampaignStore, SendContext } from '../campaign-store';
import type { Config } from '../config';
import type { AnalysisStore } from '../store';
import { renderForTarget } from './render';

type Log = { info: (o: unknown, m?: string) => void; error: (o: unknown, m?: string) => void; warn: (o: unknown, m?: string) => void };

export interface SendPipelineDeps {
  campaigns: CampaignStore;
  analyses: AnalysisStore;
  accounts: AccountStore;
  email: EmailProvider;
  config: Pick<Config, 'PUBLIC_URL' | 'SENDING_DOMAIN' | 'SENDING_ENABLED' | 'RECIPIENT_COOLDOWN_DAYS'>;
  log: Log;
}

export type SendOutcome = 'sent' | 'skipped_suppressed' | 'skipped_recent' | 'failed' | 'retry' | 'noop';

/** `<unsubscribe URL>` for the one-click POST (RFC 8058); the human-readable page lives at /u/:token. */
export const unsubscribeApiUrl = (publicUrl: string, token: string) => `${publicUrl.replace(/\/$/, '')}/api/unsubscribe/${token}`;

/**
 * Sends ONE recipient's email. Idempotent and safe to retry: the row is claimed atomically (queued -> sending),
 * the provider gets the row id as idempotency key and a deterministic Message-ID, and the outcome is recorded
 * together with the per-recipient checks (suppression, 7/30-day contact limits).
 */
export class SendPipeline {
  constructor(private readonly deps: SendPipelineDeps) {}

  async process(campaignTargetId: string, opts: { final: boolean }): Promise<SendOutcome> {
    const { campaigns, log } = this.deps;
    const ctx = await campaigns.claimForSending(campaignTargetId);
    if (!ctx) return 'noop'; // already handled, in flight elsewhere, or campaign not sending

    try {
      const outcome = await this.deliver(ctx);
      await campaigns.completeIfDone(ctx.campaignId);
      return outcome;
    } catch (err) {
      if (opts.final) {
        log.error({ err, campaignTargetId }, 'send failed permanently');
        await campaigns.fail(ctx, err instanceof Error ? err.message : 'send failed');
        await campaigns.completeIfDone(ctx.campaignId);
        return 'failed';
      }
      log.warn({ err, campaignTargetId, attempt: ctx.attempts }, 'send failed, will retry');
      await campaigns.releaseForRetry(ctx.id);
      throw err; // the queue retries with backoff
    }
  }

  private async deliver(ctx: SendContext): Promise<SendOutcome> {
    const { campaigns, analyses, accounts, email, config } = this.deps;

    // Kill switches. Quota is refunded; the user sees the row as failed with a reason.
    if (config.SENDING_ENABLED !== 'true' || (await accounts.isSendingSuspended(ctx.userId))) {
      await campaigns.fail(ctx, 'Sending is currently paused for this account.');
      await campaigns.completeIfDone(ctx.campaignId);
      return 'failed';
    }

    const analysis = await analyses.get(ctx.analysisId);
    const target = analysis?.targets.find((t) => t.id === ctx.targetId);
    const to = target?.contactEmail;
    const profile = await accounts.getProfile(ctx.userId);
    if (!analysis || !to || !profile.senderName || !profile.senderAddress) {
      await campaigns.fail(ctx, 'Missing recipient or sender details.');
      await campaigns.completeIfDone(ctx.campaignId);
      return 'failed';
    }

    const rendered = renderForTarget(
      ctx.campaign,
      { domain: ctx.domain, priceMinor: ctx.priceMinor, unsubscribeToken: ctx.unsubscribeToken },
      { senderName: profile.senderName, senderAddress: profile.senderAddress, userSite: analysis.analysedDomain, publicUrl: config.PUBLIC_URL },
    );

    const res = await campaigns.deliver(
      ctx,
      () =>
        email.send(
          {
            to,
            replyTo: ctx.campaign.replyTo,
            subject: rendered.subject,
            text: rendered.text,
            headers: {
              'List-Unsubscribe': `<${unsubscribeApiUrl(config.PUBLIC_URL, ctx.unsubscribeToken)}>`,
              'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
              // Deterministic: a retry can never produce a second, distinct email.
              'Message-ID': `<${ctx.id}@${config.SENDING_DOMAIN}>`,
            },
          },
          { idempotencyKey: ctx.id },
        ),
      { recentAnyDays: config.RECIPIENT_COOLDOWN_DAYS, recentSameUserDays: 30 },
    );
    return res.outcome;
  }
}

/** Auto-suspend sender thresholds enforcing operational targets (< 2% hard bounces and < 0.1% complaints). */
export const MAX_HARD_BOUNCE_RATE = 0.025; // 2.5% (tightened from 5%)
export const MAX_COMPLAINT_RATE = 0.002;   // 0.2% (tightened from 0.3%)

/** Auto-suspend a user whose sending hurts reputation: complaints > 0.2% or hard bounces > 2.5% (needs >= 20 sent). */
export async function evaluateUserHealth(
  deps: { campaigns: CampaignStore; accounts: AccountStore; log: Log },
  userId: string,
  now = new Date(),
): Promise<boolean> {
  const h = await deps.campaigns.userHealth(userId, new Date(now.getTime() - 30 * 86_400_000));
  if (h.sent < 20) return false;
  if (h.complaints / h.sent > MAX_COMPLAINT_RATE || h.hardBounces / h.sent > MAX_HARD_BOUNCE_RATE) {
    await deps.accounts.suspendSending(userId, now);
    deps.log.warn({ userId, ...h }, 'sending suspended automatically (complaint/bounce threshold)');
    return true;
  }
  return false;
}

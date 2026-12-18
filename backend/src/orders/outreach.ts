import { createHmac, timingSafeEqual } from 'node:crypto';
import { registrableDomain, sanitizeScraped } from '@linktuno/core';
import { hashEmail } from '@linktuno/core/server';
import type { EmailProvider } from '@linktuno/providers';
import type { Pool } from 'pg';
import type { AccountStore } from '../account-store';
import type { CampaignStore } from '../campaign-store';
import type { Config } from '../config';
import { renderDealPortalEmail, renderOrderApprovedEmail, renderOrderCompletedEmail, renderOrderRefundedEmail, renderOutreachEmail, renderQuoteReadyEmail } from '../infra/email-templates';
import type { Mailer } from '../infra/mailer';
import type { AnalysisStore } from '../store';
import { OrderError, type Order, type OrderService } from './order-service';
import type { PublisherCatalogEntry, PublisherCatalogRepo } from './publisher-catalog';

export type OutreachResult =
  | { sent: true; messageId: string }
  | { sent: false; reason: 'SENDING_DISABLED' | 'NO_CONTACT' | 'SUPPRESSED' | 'RECENTLY_CONTACTED' | 'NOT_MATCHED' | 'CATALOG_QUOTED' };

export type DealLinkResult =
  | { sent: true; messageId: string; replyUrl: string }
  | { sent: false; reason: 'SENDING_DISABLED' | 'NO_CONTACT' | 'SUPPRESSED' | 'BAD_STATUS' };

type Log = { error: (o: unknown, m?: string) => void };

export const unsubscribeSig = (secret: string, orderId: string) => createHmac('sha256', secret).update(`unsub:${orderId}`).digest('hex').slice(0, 32);
export function unsubscribeSigValid(secret: string, orderId: string, sig: string): boolean {
  const a = Buffer.from(unsubscribeSig(secret, orderId));
  const b = Buffer.from(sig);
  return a.length === b.length && timingSafeEqual(a, b);
}

export const replySig = (secret: string, orderId: string) => createHmac('sha256', secret).update(`reply:${orderId}`).digest('hex').slice(0, 32);
export function replySigValid(secret: string, orderId: string, sig: string): boolean {
  const a = Buffer.from(replySig(secret, orderId));
  const b = Buffer.from(sig);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** Order ids are carried in the reply address: `order+<uuid>@inbound-domain` or `mailbox+order-<uuid>@gmail.com`. */
export function orderIdFromAddress(addr: string): string | null {
  return /(?:^|[<\s])(?:order\+|[^\s<@]+\+order[-+])([0-9a-f-]{36})@/i.exec(addr)?.[1]?.toLowerCase() ?? null;
}

type OutreachConfig = Pick<Config, 'PUBLIC_URL' | 'SENDING_DOMAIN' | 'SENDING_ENABLED' | 'RECIPIENT_COOLDOWN_DAYS' | 'HASH_SECRET' | 'WEBHOOK_SECRET'> & {
  INBOUND_DOMAIN?: string | undefined;
  REPLY_TO_EMAIL?: string | undefined;
  DEV_OUTREACH_TO?: string | undefined;
  PLATFORM_NAME: string;
  PLATFORM_ADDRESS: string;
  SUPPORT_EMAIL?: string | undefined;
};

/** Builds the per-order Reply-To address, preferring `+order-<id>` sub-addressing on `REPLY_TO_EMAIL` when set. */
export function buildReplyTo(
  orderId: string,
  config: Pick<OutreachConfig, 'REPLY_TO_EMAIL' | 'INBOUND_DOMAIN' | 'SENDING_DOMAIN'>,
): string {
  const mailbox = config.REPLY_TO_EMAIL?.trim();
  const at = mailbox ? mailbox.lastIndexOf('@') : -1;
  if (mailbox && at > 0) {
    const local = mailbox.slice(0, at);
    const domain = mailbox.slice(at + 1);
    const baseLocal = local.split('+')[0] || local;
    return `${baseLocal}+order-${orderId}@${domain}`;
  }
  return `order+${orderId}@${config.INBOUND_DOMAIN ?? config.SENDING_DOMAIN}`;
}

export interface PublisherReplyView {
  orderId: string;
  domain: string;
  customerDomain: string;
  kind: Order['kind'];
  status: Order['status'];
  currency: Order['currency'];
  targetUrl: string | null;
  exchangeUrls: string[];
  pitchTopics: string[];
  sampleUrls: string[];
  acceptedTopic: string | null;
  anchorText: string | null;
  articleBrief: string | null;
  publisherPrice: number | null;
  liveUrl: string | null;
  catalog: PublisherCatalogEntry | null;
}

export type PublisherReplyInput =
  | {
      action: 'quote';
      priceMinor: number;
      turnaroundDays?: number | null;
      alsoAcceptsExchange?: boolean;
      alsoAcceptsFree?: boolean;
      catalogOptIn?: boolean;
      notes?: string;
    }
  | {
      action: 'accept_exchange';
      exchangeWantUrl?: string;
      turnaroundDays?: number | null;
      catalogOptIn?: boolean;
      notes?: string;
    }
  | {
      action: 'accept_free';
      acceptedTopic: string;
      turnaroundDays?: number | null;
      catalogOptIn?: boolean;
      notes?: string;
    }
  | { action: 'mark_published'; liveUrl: string }
  | { action: 'decline'; notes?: string }
  | { action: 'unsubscribe' };

const BODY_UNSAFE_CHARS = new RegExp(
  ['[', '\\u0000-\\u0008', '\\u000B\\u000C', '\\u000E-\\u001F', '\\u007F-\\u009F', '\\u202A-\\u202E', '\\u2066-\\u2069', ']'].join(''),
  'g',
);

/** Strip null bytes and dangerous bidi/control chars from inbound plain-text email bodies while keeping line breaks. */
function cleanPlainBody(raw: string, max = 20_000): string {
  return raw.replace(BODY_UNSAFE_CHARS, '').slice(0, max);
}

/**
 * Sends Email #1 (plain-text human opener, zero portal link) and Email #2 (signed deal/escrow portal link after publisher reply).
 * Replies also work via a per-order Reply-To address. Guard rails: global kill switch, suppression list,
 * recipient cooldown across all customers, one email per step (idempotency key), opt-out in every mail.
 */
export class OutreachService {
  constructor(
    private readonly d: {
      pool: Pool;
      orders: OrderService;
      catalog?: PublisherCatalogRepo;
      analyses: AnalysisStore;
      accounts?: Pick<AccountStore, 'getProfile'>;
      campaigns: Pick<CampaignStore, 'isSuppressed' | 'suppress'>;
      email: EmailProvider;
      mailer?: Mailer;
      config: OutreachConfig;
      log: Log;
    },
  ) {}

  private async resolvePublisherEmail(order: Order): Promise<{ email: string; analysisDomain: string | null } | null> {
    const analysis = order.analysisId ? await this.d.analyses.get(order.analysisId) : null;
    const analysisDomain = analysis?.analysedDomain ?? null;
    if (order.contactEmailOverride) {
      return { email: order.contactEmailOverride, analysisDomain };
    }
    const targetEmail = analysis?.targets.find((t) => t.domain === order.domain)?.contactEmail ?? null;
    return targetEmail ? { email: targetEmail, analysisDomain } : null;
  }

  async send(order: Order): Promise<OutreachResult> {
    const { pool, orders, catalog, campaigns, email, config } = this.d;
    if (order.status !== 'matched') return { sent: false, reason: 'NOT_MATCHED' };

    // Supply flywheel: if this publisher already opted into the catalog with a matching paid rate, quote instantly without sending another cold email (skipped when custom override is used for 3-role testing).
    if (catalog && order.kind === 'paid' && !order.contactEmailOverride) {
      const cat = await catalog.get(order.domain);
      if (cat?.acceptsPaid && cat.paidPriceMinor !== null && cat.currency === order.currency) {
        await orders.contacted(order.id);
        const quoted = await orders.recordQuote(order.id, cat.paidPriceMinor, 'publisher', { note: 'instant catalog rate' });
        await this.notifyBuyerQuoteReady(quoted);
        return { sent: false, reason: 'CATALOG_QUOTED' };
      }
    }

    if (config.SENDING_ENABLED !== 'true') return { sent: false, reason: 'SENDING_DISABLED' };

    const resolved = await this.resolvePublisherEmail(order);
    if (!resolved) return { sent: false, reason: 'NO_CONTACT' };
    const { hash, kid } = hashEmail(resolved.email, config.HASH_SECRET);
    if (await campaigns.isSuppressed(hash)) return { sent: false, reason: 'SUPPRESSED' };
    if (!order.contactEmailOverride && config.RECIPIENT_COOLDOWN_DAYS > 0) {
      const recent = await pool.query("select 1 from order_messages where recipient_hash = $1 and direction = 'out' and created_at > now() - make_interval(days => $2) limit 1", [hash, config.RECIPIENT_COOLDOWN_DAYS]);
      if (recent.rowCount) return { sent: false, reason: 'RECENTLY_CONTACTED' };
    }

    const rawDomain = resolved.analysisDomain ?? (order.targetUrl ? new URL(order.targetUrl).hostname.replace(/^www\./, '') : 'customer');
    const site = registrableDomain(rawDomain) ?? rawDomain;
    const base = config.PUBLIC_URL.replace(/\/$/, '');
    const unsubUrl = `${base}/api/outreach/unsubscribe/${order.id}/${unsubscribeSig(config.HASH_SECRET, order.id)}`;
    const replyUrl = `${base}/p/${order.id}/${replySig(config.HASH_SECRET, order.id)}`;
    const targetUrl = order.targetUrl ?? `https://${site}`;
    const profile = this.d.accounts ? await this.d.accounts.getProfile(order.userId) : null;
    const senderName = profile?.senderName?.trim() || null;

    const { subject, text, html } = renderOutreachEmail({
      kind: order.kind,
      site,
      targetDomain: order.domain,
      targetUrl,
      exchangeUrls: order.exchangeUrls,
      pitchTopics: order.pitchTopics,
      sampleUrls: order.sampleUrls,
      anchorText: order.anchorText,
      articleBrief: order.articleBrief,
      senderName,
      includePortalLink: false,
      replyUrl,
      unsubUrl,
      platformName: config.PLATFORM_NAME,
      platformAddress: config.PLATFORM_ADDRESS,
      supportEmail: config.SUPPORT_EMAIL,
    });

    const { messageId } = await email.send(
      {
        to: order.contactEmailOverride ?? config.DEV_OUTREACH_TO ?? resolved.email,
        replyTo: buildReplyTo(order.id, config),
        subject,
        text,
        html,
        headers: { 'List-Unsubscribe': `<${unsubUrl}>`, 'X-Linktuno-Order': order.id },
      },
      { idempotencyKey: `order-outreach:${order.id}` },
    );
    await pool.query(
      "insert into order_messages (order_id, direction, recipient_hash, hash_kid, subject, body, external_id, provider_message_id) values ($1,'out',$2,$3,$4,$5,$6,$7) on conflict (external_id) do nothing",
      [order.id, hash, kid, subject, text, `out:${order.id}`, messageId],
    );
    await orders.contacted(order.id);
    return { sent: true, messageId };
  }

  /** Sends Email #2 (signed deal & escrow portal link) once a publisher replies positively to cold Email #1. */
  async sendDealLink(orderId: string): Promise<DealLinkResult> {
    const { pool, orders, campaigns, email, config } = this.d;
    const order = await orders.get(orderId);
    if (!['matched', 'contacted', 'quoted'].includes(order.status)) {
      return { sent: false, reason: 'BAD_STATUS' };
    }
    if (config.SENDING_ENABLED !== 'true') return { sent: false, reason: 'SENDING_DISABLED' };

    const resolved = await this.resolvePublisherEmail(order);
    if (!resolved) return { sent: false, reason: 'NO_CONTACT' };
    const { hash, kid } = hashEmail(resolved.email, config.HASH_SECRET);
    if (await campaigns.isSuppressed(hash)) return { sent: false, reason: 'SUPPRESSED' };

    const rawDomain = resolved.analysisDomain ?? (order.targetUrl ? new URL(order.targetUrl).hostname.replace(/^www\./, '') : 'customer');
    const site = registrableDomain(rawDomain) ?? rawDomain;
    const base = config.PUBLIC_URL.replace(/\/$/, '');
    const unsubUrl = `${base}/api/outreach/unsubscribe/${order.id}/${unsubscribeSig(config.HASH_SECRET, order.id)}`;
    const replyUrl = `${base}/p/${order.id}/${replySig(config.HASH_SECRET, order.id)}`;
    const targetUrl = order.targetUrl ?? `https://${site}`;
    const profile = this.d.accounts ? await this.d.accounts.getProfile(order.userId) : null;
    const senderName = profile?.senderName?.trim() || null;

    const { subject, text, html } = renderDealPortalEmail({
      kind: order.kind,
      site,
      targetDomain: order.domain,
      targetUrl,
      exchangeUrls: order.exchangeUrls,
      pitchTopics: order.pitchTopics,
      sampleUrls: order.sampleUrls,
      anchorText: order.anchorText,
      articleBrief: order.articleBrief,
      senderName,
      replyUrl,
      unsubUrl,
      platformName: config.PLATFORM_NAME,
      platformAddress: config.PLATFORM_ADDRESS,
      supportEmail: config.SUPPORT_EMAIL,
    });

    const { messageId } = await email.send(
      {
        to: order.contactEmailOverride ?? config.DEV_OUTREACH_TO ?? resolved.email,
        replyTo: buildReplyTo(order.id, config),
        subject,
        text,
        html,
        headers: { 'List-Unsubscribe': `<${unsubUrl}>`, 'X-Linktuno-Order': order.id },
      },
      { idempotencyKey: `order-deal-link:${order.id}` },
    );
    await pool.query(
      "insert into order_messages (order_id, direction, recipient_hash, hash_kid, subject, body, external_id, provider_message_id) values ($1,'out',$2,$3,$4,$5,$6,$7) on conflict (external_id) do nothing",
      [order.id, hash, kid, subject, text, `deal-link:${order.id}`, messageId],
    );
    if (order.status === 'matched') {
      await orders.contacted(order.id);
    }
    return { sent: true, messageId, replyUrl };
  }

  private async buyerEmailOf(userId: string): Promise<string | null> {
    const r = await this.d.pool.query<{ email: string }>('select email from users where id = $1', [userId]);
    return r.rows[0]?.email ?? null;
  }

  /** Sends a transactional email to the buyer as soon as a quote is recorded. */
  async notifyBuyerQuoteReady(order: Order, note?: string | null): Promise<{ sent: boolean }> {
    const { mailer, config } = this.d;
    if (!mailer || order.status !== 'quoted') return { sent: false };
    try {
      const buyerEmail = await this.buyerEmailOf(order.userId);
      if (!buyerEmail) return { sent: false };
      const orderUrl = `${config.PUBLIC_URL.replace(/\/$/, '')}/orders/${order.id}`;
      const rendered = renderQuoteReadyEmail({
        appName: config.PLATFORM_NAME,
        publisherDomain: order.domain,
        kind: order.kind,
        currency: order.currency,
        publisherPriceMinor: order.publisherPrice,
        feeMinor: order.fee,
        totalMinor: order.total,
        orderUrl,
        note,
        supportEmail: config.SUPPORT_EMAIL,
      });
      await mailer.send({ to: buyerEmail, subject: rendered.subject, text: rendered.text, html: rendered.html });
      return { sent: true };
    } catch (e) {
      this.d.log.error({ err: e, orderId: order.id }, 'buyer quote notification failed');
      return { sent: false };
    }
  }

  /** Sends a transactional email to the buyer when the live link passes verification (`released`). */
  async notifyBuyerOrderCompleted(order: Order): Promise<{ sent: boolean }> {
    const { mailer, config } = this.d;
    if (!mailer || order.status !== 'released') return { sent: false };
    try {
      const buyerEmail = await this.buyerEmailOf(order.userId);
      if (!buyerEmail) return { sent: false };
      const orderUrl = `${config.PUBLIC_URL.replace(/\/$/, '')}/orders/${order.id}`;
      const rendered = renderOrderCompletedEmail({
        appName: config.PLATFORM_NAME,
        publisherDomain: order.domain,
        kind: order.kind,
        currency: order.currency,
        totalMinor: order.total,
        liveUrl: order.liveUrl,
        targetUrl: order.targetUrl,
        orderUrl,
        supportEmail: config.SUPPORT_EMAIL,
      });
      await mailer.send({ to: buyerEmail, subject: rendered.subject, text: rendered.text, html: rendered.html });
      return { sent: true };
    } catch (e) {
      this.d.log.error({ err: e, orderId: order.id }, 'buyer completion notification failed');
      return { sent: false };
    }
  }

  /** Sends a transactional email to the buyer when an order fails verification or is refunded. */
  async notifyBuyerOrderRefunded(order: Order, reason?: string): Promise<{ sent: boolean }> {
    const { mailer, config } = this.d;
    if (!mailer || !['failed_verification', 'refunded', 'cancelled'].includes(order.status)) return { sent: false };
    try {
      const buyerEmail = await this.buyerEmailOf(order.userId);
      if (!buyerEmail) return { sent: false };
      const orderUrl = `${config.PUBLIC_URL.replace(/\/$/, '')}/orders/${order.id}`;
      const defaultReason =
        order.status === 'failed_verification'
          ? 'live link check could not verify your link'
          : order.status === 'cancelled'
            ? 'order cancelled'
            : 'order refunded';
      const rendered = renderOrderRefundedEmail({
        appName: config.PLATFORM_NAME,
        publisherDomain: order.domain,
        kind: order.kind,
        currency: order.currency,
        totalMinor: order.total,
        reason: reason ?? defaultReason,
        orderUrl,
        supportEmail: config.SUPPORT_EMAIL,
      });
      await mailer.send({ to: buyerEmail, subject: rendered.subject, text: rendered.text, html: rendered.html });
      return { sent: true };
    } catch (e) {
      this.d.log.error({ err: e, orderId: order.id }, 'buyer refund notification failed');
      return { sent: false };
    }
  }

  /** Sends the 2nd publisher email when buyer payment / approval locks escrow (`held`). */
  async sendApprovedNotice(order: Order): Promise<{ sent: boolean; messageId?: string }> {
    const { pool, campaigns, email, config } = this.d;
    if (order.status !== 'held' || config.SENDING_ENABLED !== 'true') return { sent: false };
    try {
      const resolved = await this.resolvePublisherEmail(order);
      if (!resolved) return { sent: false };
      const { hash, kid } = hashEmail(resolved.email, config.HASH_SECRET);
      if (await campaigns.isSuppressed(hash)) return { sent: false };
      const rawDomain = resolved.analysisDomain ?? (order.targetUrl ? new URL(order.targetUrl).hostname.replace(/^www\./, '') : 'customer');
      const buyerDomain = registrableDomain(rawDomain) ?? rawDomain;
      const base = config.PUBLIC_URL.replace(/\/$/, '');
      const replyUrl = `${base}/p/${order.id}/${replySig(config.HASH_SECRET, order.id)}`;
      const unsubUrl = `${base}/api/outreach/unsubscribe/${order.id}/${unsubscribeSig(config.HASH_SECRET, order.id)}`;
      const targetUrl = order.targetUrl ?? `https://${buyerDomain}`;
      const rendered = renderOrderApprovedEmail({
        appName: config.PLATFORM_NAME,
        platformAddress: config.PLATFORM_ADDRESS,
        buyerDomain,
        targetDomain: order.domain,
        kind: order.kind,
        currency: order.currency,
        publisherPriceMinor: order.publisherPrice,
        targetUrl,
        anchorText: order.anchorText,
        articleBrief: order.articleBrief,
        replyUrl,
        unsubUrl,
        supportEmail: config.SUPPORT_EMAIL,
      });
      const { messageId } = await email.send(
        {
          to: order.contactEmailOverride ?? config.DEV_OUTREACH_TO ?? resolved.email,
          replyTo: buildReplyTo(order.id, config),
          subject: rendered.subject,
          text: rendered.text,
          html: rendered.html,
          headers: { 'List-Unsubscribe': `<${unsubUrl}>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click', 'X-Linktuno-Order': order.id },
        },
        { idempotencyKey: `order-approved:${order.id}` },
      );
      await pool.query(
        "insert into order_messages (order_id, direction, recipient_hash, hash_kid, subject, body, external_id, provider_message_id) values ($1,'out',$2,$3,$4,$5,$6,$7) on conflict (external_id) do nothing",
        [order.id, hash, kid, rendered.subject, rendered.text, `approved:${order.id}`, messageId],
      );
      return { sent: true, messageId };
    } catch (e) {
      this.d.log.error({ err: e, orderId: order.id }, 'publisher approved notification failed');
      return { sent: false };
    }
  }

  /** Read-only view for the 1-click publisher reply card (`/p/:orderId/:sig`). Never mutates state on GET. */
  async getReplyView(orderId: string): Promise<PublisherReplyView | null> {
    const { orders, analyses, catalog } = this.d;
    let order: Order;
    try {
      order = await orders.get(orderId);
    } catch {
      return null;
    }
    const analysis = order.analysisId ? await analyses.get(order.analysisId, { decryptContacts: false }) : null;
    const customerDomain = analysis?.analysedDomain ?? (order.targetUrl ? new URL(order.targetUrl).hostname.replace(/^www\./, '') : 'customer');
    const cat = catalog ? await catalog.get(order.domain) : null;
    return {
      orderId: order.id,
      domain: order.domain,
      customerDomain,
      kind: order.kind,
      status: order.status,
      currency: order.currency,
      targetUrl: order.targetUrl,
      exchangeUrls: order.exchangeUrls,
      pitchTopics: order.pitchTopics,
      sampleUrls: order.sampleUrls,
      acceptedTopic: order.acceptedTopic,
      anchorText: order.anchorText,
      articleBrief: order.articleBrief,
      publisherPrice: order.publisherPrice,
      liveUrl: order.liveUrl,
      catalog: cat,
    };
  }

  /** Handles the publisher's 1-click response and updates the opt-in publisher catalog. */
  async submitReply(orderId: string, input: PublisherReplyInput): Promise<Order> {
    const { orders, catalog } = this.d;
    const cur = await orders.get(orderId);

    if (input.action === 'unsubscribe') {
      await this.unsubscribe(orderId);
      return await orders.get(orderId);
    }

    if (input.action === 'decline') {
      if (['matched', 'contacted', 'quoted'].includes(cur.status)) {
        return await orders.close(orderId, 'declined', 'publisher');
      }
      return cur;
    }

    if (input.action === 'mark_published') {
      if (cur.status !== 'held') {
        throw new OrderError('BAD_TRANSITION', 'Only escrow-funded (held) orders can accept a live URL submission.');
      }
      return await orders.markPublished(orderId, input.liveUrl, 'publisher');
    }

    if (cur.status === 'matched') {
      await orders.contacted(orderId);
    }

    const cleanNote = input.notes ? sanitizeScraped(input.notes, 240) : null;
    const turnaround = input.turnaroundDays && input.turnaroundDays > 0 ? Math.min(90, Math.round(input.turnaroundDays)) : null;

    if (input.action === 'quote') {
      if (catalog && !cur.contactEmailOverride && input.catalogOptIn === true) {
        await catalog.upsert({
          domain: cur.domain,
          acceptsPaid: true,
          paidPriceMinor: input.priceMinor,
          currency: cur.currency,
          ...(input.alsoAcceptsExchange !== undefined ? { acceptsExchange: input.alsoAcceptsExchange } : {}),
          ...(input.alsoAcceptsFree !== undefined ? { acceptsFree: input.alsoAcceptsFree } : {}),
          turnaroundDays: turnaround,
          notes: cleanNote,
        });
      }
      if (cur.kind !== 'paid') {
        // Publisher countered a free/exchange enquiry with a paid-only rate: save to catalog (if opted in) and decline this free/exchange request cleanly.
        if (['matched', 'contacted', 'quoted'].includes((await orders.get(orderId)).status)) {
          return await orders.close(orderId, 'declined', 'publisher');
        }
        return await orders.get(orderId);
      }
      const updated = await orders.recordQuote(orderId, input.priceMinor, 'publisher', { ...(cleanNote ? { note: cleanNote } : {}) });
      await this.notifyBuyerQuoteReady(updated, cleanNote);
      return updated;
    }

    if (input.action === 'accept_exchange') {
      const wantUrl = input.exchangeWantUrl ? sanitizeScraped(input.exchangeWantUrl, 500) : null;
      if (catalog && !cur.contactEmailOverride && input.catalogOptIn === true) {
        await catalog.upsert({
          domain: cur.domain,
          acceptsExchange: true,
          exchangeWantUrl: wantUrl,
          turnaroundDays: turnaround,
          notes: cleanNote,
        });
      }
      const updated = await orders.recordQuote(orderId, 0, 'publisher', {
        ...(wantUrl ? { note: `swap back to ${wantUrl}` } : cleanNote ? { note: cleanNote } : {}),
      });
      await this.notifyBuyerQuoteReady(updated, cleanNote);
      return updated;
    }

    // accept_free
    const chosenTopic = sanitizeScraped(input.acceptedTopic, 160);
    if (catalog && !cur.contactEmailOverride && input.catalogOptIn === true) {
      await catalog.upsert({
        domain: cur.domain,
        acceptsFree: true,
        turnaroundDays: turnaround,
        notes: cleanNote,
      });
    }
    const updated = await orders.recordQuote(orderId, 0, 'publisher', {
      acceptedTopic: chosenTopic,
      note: `topic: ${chosenTopic}`,
    });
    await this.notifyBuyerQuoteReady(updated, cleanNote);
    return updated;
  }

  /**
   * Mail-provider delivery feedback for an order email. A hard bounce or complaint suppresses the address for every
   * customer; a complaint also closes the order. Returns false when the message is not one of ours (campaign mail).
   */
  async recordDelivery(providerMessageId: string, type: 'delivered' | 'bounce_hard' | 'bounce_soft' | 'complaint'): Promise<boolean> {
    const { pool, orders, campaigns } = this.d;
    const r = await pool.query<{ order_id: string; recipient_hash: string | null; hash_kid: number | null; status: string }>(
      "select m.order_id, m.recipient_hash, m.hash_kid, o.status from order_messages m join orders o on o.id = m.order_id where m.provider_message_id = $1 and m.direction = 'out' limit 1",
      [providerMessageId],
    );
    const row = r.rows[0];
    if (!row) return false;
    if (type === 'delivered') return true;
    const note =
      type === 'complaint'
        ? 'publisher marked our email as spam; address suppressed'
        : type === 'bounce_hard'
          ? 'email bounced (address invalid); address suppressed. Find another contact.'
          : 'email soft-bounced (temporary problem)';
    await pool.query("insert into order_events (order_id, from_status, to_status, actor, note) values ($1,$2,$2,'system',$3)", [row.order_id, row.status, note]);
    if ((type === 'bounce_hard' || type === 'complaint') && row.recipient_hash && row.hash_kid !== null) {
      await campaigns.suppress(row.recipient_hash, row.hash_kid, type === 'complaint' ? 'complaint' : 'hard_bounce');
    }
    if (type === 'complaint' && ['matched', 'contacted', 'quoted'].includes(row.status)) {
      await orders.close(row.order_id, 'declined', 'system').catch(() => undefined);
    }
    return true;
  }

  /** Publisher clicked "opt out": suppress the address for everyone and close the order. */
  async unsubscribe(orderId: string): Promise<boolean> {
    const { pool, orders, analyses, campaigns, config } = this.d;
    const o = await pool.query<{ analysis_id: string | null; domain: string; status: string; contact_email_override: string | null }>(
      'select analysis_id, domain, status, contact_email_override from orders where id = $1',
      [orderId],
    );
    const row = o.rows[0];
    if (!row) return false;
    let email = row.contact_email_override;
    if (!email && row.analysis_id) {
      const analysis = await analyses.get(row.analysis_id);
      email = analysis?.targets.find((t) => t.domain === row.domain)?.contactEmail ?? null;
    }
    if (!email) return false;
    const { hash, kid } = hashEmail(email, config.HASH_SECRET);
    await campaigns.suppress(hash, kid, 'unsubscribed');
    if (['matched', 'contacted', 'quoted'].includes(row.status)) await orders.close(orderId, 'declined', 'publisher').catch(() => undefined);
    return true;
  }

  /** Stores an inbound reply against its order. Returns false when the address carries no known order. Idempotent by provider id. */
  async recordReply(r: { id: string; to: string; from: string; subject: string; text: string }): Promise<boolean> {
    const orderId = orderIdFromAddress(r.to);
    if (!orderId) return false;
    const exists = await this.d.pool.query('select 1 from orders where id = $1', [orderId]);
    if (!exists.rowCount) return false;
    await this.d.pool.query(
      "insert into order_messages (order_id, direction, from_addr, subject, body, external_id) values ($1,'in',$2,$3,$4,$5) on conflict (external_id) do nothing",
      [
        orderId,
        sanitizeScraped(r.from, 300),
        sanitizeScraped(r.subject, 300),
        cleanPlainBody(r.text, 20_000),
        `in:${r.id.slice(0, 200)}`,
      ],
    );
    return true;
  }

  async messages(orderId: string, forOperator: boolean) {
    const r = await this.d.pool.query('select direction, from_addr, subject, body, created_at from order_messages where order_id = $1 order by created_at, id', [orderId]);
    return r.rows.map((m) => ({ direction: m.direction as 'in' | 'out', ...(forOperator ? { from: m.from_addr as string | null } : {}), subject: m.subject as string, body: m.body as string, at: new Date(m.created_at).toISOString() }));
  }
}

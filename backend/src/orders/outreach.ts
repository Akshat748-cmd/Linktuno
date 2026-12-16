import { createHmac, timingSafeEqual } from 'node:crypto';
import { registrableDomain, sanitizeScraped } from '@linktuno/core';
import { hashEmail } from '@linktuno/core/server';
import type { EmailProvider } from '@linktuno/providers';
import type { Pool } from 'pg';
import type { CampaignStore } from '../campaign-store';
import type { Config } from '../config';
import type { AnalysisStore } from '../store';
import type { Order, OrderService } from './order-service';
import type { PublisherCatalogEntry, PublisherCatalogRepo } from './publisher-catalog';

export type OutreachResult =
  | { sent: true; messageId: string }
  | { sent: false; reason: 'SENDING_DISABLED' | 'NO_CONTACT' | 'SUPPRESSED' | 'RECENTLY_CONTACTED' | 'NOT_MATCHED' | 'CATALOG_QUOTED' };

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

/** Order ids are carried in the reply address: order+<uuid>@inbound-domain. */
export function orderIdFromAddress(addr: string): string | null {
  return /(?:^|[<\s])order\+([0-9a-f-]{36})@/i.exec(addr)?.[1]?.toLowerCase() ?? null;
}

type OutreachConfig = Pick<Config, 'PUBLIC_URL' | 'SENDING_DOMAIN' | 'SENDING_ENABLED' | 'RECIPIENT_COOLDOWN_DAYS' | 'HASH_SECRET' | 'WEBHOOK_SECRET'> & {
  INBOUND_DOMAIN?: string | undefined;
  DEV_OUTREACH_TO?: string | undefined;
  PLATFORM_NAME: string;
  PLATFORM_ADDRESS: string;
  SUPPORT_EMAIL?: string | undefined;
};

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
  catalog: PublisherCatalogEntry | null;
}

export type PublisherReplyInput =
  | {
      action: 'quote';
      priceMinor: number;
      turnaroundDays?: number | null;
      alsoAcceptsExchange?: boolean;
      alsoAcceptsFree?: boolean;
      notes?: string;
    }
  | {
      action: 'accept_exchange';
      exchangeWantUrl?: string;
      turnaroundDays?: number | null;
      notes?: string;
    }
  | {
      action: 'accept_free';
      acceptedTopic: string;
      turnaroundDays?: number | null;
      notes?: string;
    }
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
 * Sends the first email of an order: Linktuno writes to the publisher ON BEHALF of the customer, says so plainly,
 * and includes a 1-click reply card link. Replies also work via a per-order email address. Guard rails: global kill switch,
 * suppression list, recipient cooldown across all customers, one email per order (idempotency key), unsubscribe link in every mail.
 */
export class OutreachService {
  constructor(
    private readonly d: {
      pool: Pool;
      orders: OrderService;
      catalog?: PublisherCatalogRepo;
      analyses: AnalysisStore;
      campaigns: Pick<CampaignStore, 'isSuppressed' | 'suppress'>;
      email: EmailProvider;
      config: OutreachConfig;
      log: Log;
    },
  ) {}

  async send(order: Order): Promise<OutreachResult> {
    const { pool, orders, catalog, analyses, campaigns, email, config } = this.d;
    if (order.status !== 'matched') return { sent: false, reason: 'NOT_MATCHED' };

    // Supply flywheel: if this publisher already opted into the catalog with a matching paid rate, quote instantly without sending another cold email.
    if (catalog && order.kind === 'paid') {
      const cat = await catalog.get(order.domain);
      if (cat?.acceptsPaid && cat.paidPriceMinor !== null && cat.currency === order.currency) {
        await orders.contacted(order.id);
        await orders.recordQuote(order.id, cat.paidPriceMinor, 'publisher', { note: 'instant catalog rate' });
        return { sent: false, reason: 'CATALOG_QUOTED' };
      }
    }

    if (config.SENDING_ENABLED !== 'true') return { sent: false, reason: 'SENDING_DISABLED' };

    const analysis = order.analysisId ? await analyses.get(order.analysisId) : null;
    const target = analysis?.targets.find((t) => t.domain === order.domain);
    if (!analysis || !target?.contactEmail) return { sent: false, reason: 'NO_CONTACT' };
    const { hash, kid } = hashEmail(target.contactEmail, config.HASH_SECRET);
    if (await campaigns.isSuppressed(hash)) return { sent: false, reason: 'SUPPRESSED' };
    if (config.RECIPIENT_COOLDOWN_DAYS > 0) {
      const recent = await pool.query("select 1 from order_messages where recipient_hash = $1 and direction = 'out' and created_at > now() - make_interval(days => $2) limit 1", [hash, config.RECIPIENT_COOLDOWN_DAYS]);
      if (recent.rowCount) return { sent: false, reason: 'RECENTLY_CONTACTED' };
    }

    const site = registrableDomain(analysis.analysedDomain) ?? analysis.analysedDomain;
    const base = config.PUBLIC_URL.replace(/\/$/, '');
    const unsubUrl = `${base}/api/outreach/unsubscribe/${order.id}/${unsubscribeSig(config.HASH_SECRET, order.id)}`;
    const replyUrl = `${base}/p/${order.id}/${replySig(config.HASH_SECRET, order.id)}`;

    let ask: string;
    let subject: string;
    if (order.kind === 'exchange') {
      ask = `We would like to propose a peer link exchange: you link to the page below and ${site} links back to you from one of these verified pages:\n${order.exchangeUrls.map((u) => `- ${u}`).join('\n')}`;
      subject = `Link exchange proposal: ${site} and ${order.domain}`;
    } else if (order.kind === 'free') {
      const topicsBlock = order.pitchTopics.map((t, i) => `${i + 1}. ${t}`).join('\n');
      const samplesBlock = order.sampleUrls.length > 0 ? `\n\nWriting samples from ${site}:\n${order.sampleUrls.map((u) => `- ${u}`).join('\n')}` : '';
      ask = `Would you be open to an original, practical guest article contributed for your readers? Proposed topic angles:\n${topicsBlock}${samplesBlock}`;
      subject = `Editorial article pitch for ${order.domain}`;
    } else {
      ask = 'Do you accept sponsored posts or listicle placements? If so, what is your price for a placement that links to the page below?';
      subject = `Sponsored post enquiry for ${order.domain}`;
    }
    subject = subject.slice(0, 200);

    const text = [
      'Hello,',
      '',
      `I am writing on behalf of ${site} through ${config.PLATFORM_NAME}. We found ${order.domain} while looking for relevant sites in the same field.`,
      '',
      ask,
      '',
      `Reference page on ${site}: ${order.targetUrl ?? `https://${site}`}`,
      '',
      `Respond in one click (send your rate, accept a swap/topic, or decline): ${replyUrl}`,
      'Or simply reply to this email with your rate or conditions, or a short "no thanks".',
      '',
      `Thanks,\n${config.PLATFORM_NAME}, for ${site}`,
      '',
      '--',
      `${config.PLATFORM_NAME} · ${config.PLATFORM_ADDRESS}`,
      ...(config.SUPPORT_EMAIL ? [`Questions about this email? ${config.SUPPORT_EMAIL}`] : []),
      `Not interested? Opt out here and we will not contact you again: ${unsubUrl}`,
    ].join('\n');
    const inbound = config.INBOUND_DOMAIN ?? config.SENDING_DOMAIN;

    const { messageId } = await email.send(
      {
        to: config.DEV_OUTREACH_TO ?? target.contactEmail,
        replyTo: `order+${order.id}@${inbound}`,
        subject,
        text,
        headers: { 'List-Unsubscribe': `<${unsubUrl}>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click', 'X-Linktuno-Order': order.id },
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

    if (cur.status === 'matched') {
      await orders.contacted(orderId);
    }

    const cleanNote = input.notes ? sanitizeScraped(input.notes, 240) : null;
    const turnaround = input.turnaroundDays && input.turnaroundDays > 0 ? Math.min(90, Math.round(input.turnaroundDays)) : null;

    if (input.action === 'quote') {
      if (catalog) {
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
        // Publisher countered a free/exchange enquiry with a paid-only rate: save to catalog and decline this free/exchange request cleanly.
        if (['matched', 'contacted', 'quoted'].includes((await orders.get(orderId)).status)) {
          return await orders.close(orderId, 'declined', 'publisher');
        }
        return await orders.get(orderId);
      }
      return await orders.recordQuote(orderId, input.priceMinor, 'publisher', { ...(cleanNote ? { note: cleanNote } : {}) });
    }

    if (input.action === 'accept_exchange') {
      const wantUrl = input.exchangeWantUrl ? sanitizeScraped(input.exchangeWantUrl, 500) : null;
      if (catalog) {
        await catalog.upsert({
          domain: cur.domain,
          acceptsExchange: true,
          exchangeWantUrl: wantUrl,
          turnaroundDays: turnaround,
          notes: cleanNote,
        });
      }
      return await orders.recordQuote(orderId, 0, 'publisher', {
        ...(wantUrl ? { note: `swap back to ${wantUrl}` } : cleanNote ? { note: cleanNote } : {}),
      });
    }

    // accept_free
    const chosenTopic = sanitizeScraped(input.acceptedTopic, 160);
    if (catalog) {
      await catalog.upsert({
        domain: cur.domain,
        acceptsFree: true,
        turnaroundDays: turnaround,
        notes: cleanNote,
      });
    }
    return await orders.recordQuote(orderId, 0, 'publisher', {
      acceptedTopic: chosenTopic,
      note: `topic: ${chosenTopic}`,
    });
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
    const o = await pool.query<{ analysis_id: string | null; domain: string; status: string }>('select analysis_id, domain, status from orders where id = $1', [orderId]);
    const row = o.rows[0];
    if (!row?.analysis_id) return false;
    const analysis = await analyses.get(row.analysis_id);
    const email = analysis?.targets.find((t) => t.domain === row.domain)?.contactEmail;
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

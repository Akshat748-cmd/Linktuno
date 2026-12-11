import { createHmac, timingSafeEqual } from 'node:crypto';
import { hashEmail } from '@linktuno/core/server';
import type { EmailProvider } from '@linktuno/providers';
import type { Pool } from 'pg';
import type { CampaignStore } from '../campaign-store';
import type { Config } from '../config';
import type { AnalysisStore } from '../store';
import { registrableDomain } from '@linktuno/core';
import type { Order, OrderService } from './order-service';

export type OutreachResult =
  | { sent: true; messageId: string }
  | { sent: false; reason: 'SENDING_DISABLED' | 'NO_CONTACT' | 'SUPPRESSED' | 'RECENTLY_CONTACTED' | 'NOT_MATCHED' };

type Log = { error: (o: unknown, m?: string) => void };

export const unsubscribeSig = (secret: string, orderId: string) => createHmac('sha256', secret).update(`unsub:${orderId}`).digest('hex').slice(0, 32);
export function unsubscribeSigValid(secret: string, orderId: string, sig: string): boolean {
  const a = Buffer.from(unsubscribeSig(secret, orderId));
  const b = Buffer.from(sig);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** Order ids are carried in the reply address: order+<uuid>@inbound-domain. */
export function orderIdFromAddress(addr: string): string | null {
  return /(?:^|[<\s])order\+([0-9a-f-]{36})@/i.exec(addr)?.[1]?.toLowerCase() ?? null;
}

type OutreachConfig = Pick<Config, 'PUBLIC_URL' | 'SENDING_DOMAIN' | 'SENDING_ENABLED' | 'RECIPIENT_COOLDOWN_DAYS' | 'HASH_SECRET' | 'WEBHOOK_SECRET'> & {
  INBOUND_DOMAIN?: string | undefined;
  PLATFORM_NAME: string;
  PLATFORM_ADDRESS: string;
};

/**
 * Sends the first email of an order: Linktuno writes to the publisher ON BEHALF of the customer, says so plainly,
 * and asks for a price. Replies come back to a per-order address. Guard rails: global kill switch, suppression list,
 * recipient cooldown across all customers, one email per order (idempotency key), unsubscribe link in every mail.
 */
export class OutreachService {
  constructor(
    private readonly d: { pool: Pool; orders: OrderService; analyses: AnalysisStore; campaigns: Pick<CampaignStore, 'isSuppressed' | 'suppress'>; email: EmailProvider; config: OutreachConfig; log: Log },
  ) {}

  async send(order: Order): Promise<OutreachResult> {
    const { pool, orders, analyses, campaigns, email, config } = this.d;
    if (order.status !== 'matched') return { sent: false, reason: 'NOT_MATCHED' };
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
    const ask =
      order.kind === 'exchange'
        ? `We would like to propose a link exchange: you link to the page below and ${site} links back to you from one of these pages:\n${order.exchangeUrls.map((u) => `- ${u}`).join('\n')}`
        : 'Do you accept sponsored posts or link placements? If so, what is your price for a post that links to the page below?';
    const text = [
      'Hello,',
      '',
      `I am writing on behalf of ${site} through ${config.PLATFORM_NAME}. We found ${order.domain} while looking for relevant sites in the same field.`,
      '',
      ask,
      '',
      `Page to link: ${order.targetUrl ?? `https://${site}`}`,
      '',
      'Just reply to this email with your rate or conditions, or a short "no thanks". There is nothing else to fill in.',
      '',
      `Thanks,\n${config.PLATFORM_NAME}, for ${site}`,
      '',
      '--',
      `${config.PLATFORM_NAME} · ${config.PLATFORM_ADDRESS}`,
      `Not interested? Opt out here and we will not contact you again: ${unsubUrl}`,
    ].join('\n');
    const subject = (order.kind === 'exchange' ? `Link exchange proposal: ${site} and ${order.domain}` : `Sponsored post enquiry for ${order.domain}`).slice(0, 200);
    const inbound = config.INBOUND_DOMAIN ?? config.SENDING_DOMAIN;

    const { messageId } = await email.send(
      {
        to: target.contactEmail,
        replyTo: `order+${order.id}@${inbound}`,
        subject,
        text,
        headers: { 'List-Unsubscribe': `<${unsubUrl}>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click', 'X-Linktuno-Order': order.id },
      },
      { idempotencyKey: `order-outreach:${order.id}` },
    );
    await pool.query("insert into order_messages (order_id, direction, recipient_hash, subject, body, external_id) values ($1,'out',$2,$3,$4,$5) on conflict (external_id) do nothing", [order.id, hash, subject, text, `out:${order.id}`]);
    void kid;
    await orders.contacted(order.id);
    return { sent: true, messageId };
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
      [orderId, r.from.slice(0, 300), r.subject.slice(0, 300), r.text.slice(0, 20_000), `in:${r.id.slice(0, 200)}`],
    );
    return true;
  }

  async messages(orderId: string, forOperator: boolean) {
    const r = await this.d.pool.query('select direction, from_addr, subject, body, created_at from order_messages where order_id = $1 order by created_at, id', [orderId]);
    return r.rows.map((m) => ({ direction: m.direction as 'in' | 'out', ...(forOperator ? { from: m.from_addr as string | null } : {}), subject: m.subject as string, body: m.body as string, at: new Date(m.created_at).toISOString() }));
  }
}

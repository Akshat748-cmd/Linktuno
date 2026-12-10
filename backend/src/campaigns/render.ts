import { exchangeLinksText, renderEmail } from '@linktuno/core';
import type { StoredCampaign } from '../campaign-store';

export interface RenderContext {
  senderName: string;
  senderAddress: string;
  userSite: string; // registrable domain of the analysed site
  publicUrl: string;
}

/** The exact email a recipient gets (also used for the preview). Plain text only. */
export function renderForTarget(
  c: Pick<StoredCampaign, 'subject' | 'body' | 'currency' | 'linkExchangeEnabled' | 'linkExchangeUrls'>,
  target: { domain: string; priceMinor: number; unsubscribeToken: string },
  ctx: RenderContext,
): { subject: string; text: string } {
  return renderEmail({
    template: { subject: c.subject, body: c.body },
    values: {
      target_domain: target.domain,
      user_site: `https://${ctx.userSite}`,
      price: (target.priceMinor / 100).toFixed(2),
      currency: c.currency,
      exchange_links: exchangeLinksText(c.linkExchangeEnabled, c.linkExchangeUrls),
      sender_name: ctx.senderName,
    },
    footer: {
      senderName: ctx.senderName,
      senderAddress: ctx.senderAddress,
      targetDomain: target.domain,
      unsubscribeUrl: `${ctx.publicUrl.replace(/\/$/, '')}/u/${target.unsubscribeToken}`,
    },
  });
}

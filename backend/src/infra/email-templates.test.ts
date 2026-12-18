import { describe, expect, it } from 'vitest';
import { extractFirstUrl } from './mailer';
import {
  escapeHtml,
  renderDealPortalEmail,
  renderOrderApprovedEmail,
  renderOrderCompletedEmail,
  renderOrderRefundedEmail,
  renderOutreachEmail,
  renderQuoteReadyEmail,
  renderResetPasswordEmail,
  renderVerifyEmail,
  safeHttpUrl,
} from './email-templates';

describe('email templates', () => {
  it('escapes HTML entities and blocks non-http(s) URLs', () => {
    expect(escapeHtml(`<script>"alert('x')"&</script>`)).toBe('&lt;script&gt;&quot;alert(&#39;x&#39;)&quot;&amp;&lt;/script&gt;');
    expect(safeHttpUrl('javascript:alert(1)')).toBe('#');
    expect(safeHttpUrl('data:text/html,<script>')).toBe('#');
    expect(safeHttpUrl('https://linktuno.com/verify?a=1&b=2')).toBe('https://linktuno.com/verify?a=1&amp;b=2');
  });

  it('renderVerifyEmail keeps verifyUrl as first URL in plain text and renders HTML CTA', () => {
    const verifyUrl = 'https://linktuno.com/api/auth/verify?token=abc&callbackURL=/';
    const out = renderVerifyEmail({ appName: 'Linktuno <Test>', verifyUrl, supportEmail: 'help@linktuno.com' });
    expect(out.subject).toContain('Confirm your email');
    expect(extractFirstUrl(out.text)).toBe(verifyUrl);
    expect(out.html).toContain('Confirm email address');
    expect(out.html).toContain('href="https://linktuno.com/api/auth/verify?token=abc&amp;callbackURL=/"');
    expect(out.html).toContain('Linktuno &lt;Test&gt;');
    expect(out.html).toContain('mailto:help@linktuno.com');
  });

  it('renderResetPasswordEmail keeps resetUrl as first URL in plain text and renders HTML CTA', () => {
    const resetUrl = 'https://linktuno.com/reset-password?token=xyz';
    const out = renderResetPasswordEmail({ appName: 'Linktuno', resetUrl });
    expect(out.subject).toBe('Reset your Linktuno password');
    expect(extractFirstUrl(out.text)).toBe(resetUrl);
    expect(out.html).toContain('Reset password');
    expect(out.html).toContain(`href="${resetUrl}"`);
  });

  it('renderOutreachEmail (Email #1) uses lightweight single-column HTML + plain text, real senderName, and no portal link by default', () => {
    const base = {
      site: 'mysite.com',
      targetDomain: 'pubblog.com',
      targetUrl: 'https://mysite.com/guide',
      exchangeUrls: ['https://mysite.com/partners'],
      pitchTopics: ['Cloud Security <img src=x onerror=alert(1)>'],
      sampleUrls: ['https://mysite.com/post-1'],
      anchorText: 'cloud security tool',
      articleBrief: 'Include practical benchmarks.',
      senderName: 'Asha Rao',
      replyUrl: 'https://linktuno.com/p/order-1/sig',
      unsubUrl: 'https://linktuno.com/api/outreach/unsubscribe/order-1/sig',
      platformName: 'Linktuno',
      platformAddress: 'Appic Softwares <Jaipur>',
      supportEmail: 'linktuno.app@gmail.com',
    } as const;

    const paid = renderOutreachEmail({ ...base, kind: 'paid', exchangeUrls: [], pitchTopics: [], sampleUrls: [] });
    expect(paid.subject).toBe('Quick question about contributing to pubblog.com');
    expect(paid.subject).not.toMatch(/sponsored post enquiry/i);
    expect(paid.text).toContain('mysite.com');
    expect(paid.text).toContain('pubblog.com');
    expect(paid.text).toContain('Asha Rao');
    expect(paid.text).toContain(base.unsubUrl);
    expect(paid.text).not.toContain('/p/');
    expect(paid.text).not.toContain(base.replyUrl);
    expect(paid.text).not.toMatch(/Respond in 1 Click|Sponsored post enquiry/i);
    // Primary-tab lightweight HTML checks: comfortable margins & signature, no layout tables/buttons, max 2 links, no raw unsub URL text
    expect(paid.html).toContain('max-width:600px;margin:0;padding:16px 20px');
    expect(paid.html).toContain('Asha Rao');
    expect(paid.html).toContain('Partnerships');
    expect(paid.html).toContain(`href="${base.unsubUrl}"`);
    expect(paid.html).toContain('opt out here</a>');
    expect(paid.html).not.toContain('<table');
    expect(paid.html).not.toContain('#2563eb');
    expect(paid.html).not.toContain('/p/');
    expect(paid.html.match(/<a /g)?.length ?? 0).toBeLessThanOrEqual(2);

    // Fallback signer when senderName is absent
    const fallback = renderOutreachEmail({ ...base, kind: 'paid', senderName: null, exchangeUrls: [], pitchTopics: [], sampleUrls: [] });
    expect(fallback.text).toContain('Editorial team for mysite.com');
    expect(fallback.html).toContain('Editorial team for mysite.com');

    // Optional includePortalLink=true includes replyUrl when explicitly requested
    const withLink = renderOutreachEmail({ ...base, kind: 'paid', includePortalLink: true, exchangeUrls: [], pitchTopics: [], sampleUrls: [] });
    expect(withLink.text).toContain(base.replyUrl);
    expect(withLink.html).toContain(base.replyUrl);

    const exchange = renderOutreachEmail({ ...base, kind: 'exchange', pitchTopics: [], sampleUrls: [] });
    expect(exchange.subject).toBe('Content collaboration idea: mysite.com & pubblog.com');
    expect(exchange.text).toContain('https://mysite.com/partners');
    expect(exchange.text).not.toContain('/p/');
    expect(exchange.html).not.toContain('/p/');

    const free = renderOutreachEmail({ ...base, kind: 'free', exchangeUrls: [] });
    expect(free.subject).toBe('Article idea for pubblog.com');
    expect(free.text).toContain('Cloud Security');
    expect(free.text).toContain('https://mysite.com/post-1');
    expect(free.text).not.toContain('/p/');
    expect(free.html).toContain('&lt;img src=x onerror=alert(1)&gt;');
    expect(free.html).not.toContain('<img src=x');
  });

  it('renderDealPortalEmail (Email #2) includes signed replyUrl, Escrow explanation, and escapes HTML inputs', () => {
    const base = {
      site: 'mysite.com',
      targetDomain: 'pubblog.com',
      targetUrl: 'https://mysite.com/guide',
      exchangeUrls: ['https://mysite.com/partners'],
      pitchTopics: ['Cloud Security <img src=x onerror=alert(1)>'],
      sampleUrls: ['https://mysite.com/post-1'],
      anchorText: 'cloud security tool',
      articleBrief: 'Include practical benchmarks.',
      senderName: 'Asha Rao',
      replyUrl: 'https://linktuno.com/p/order-1/sig',
      unsubUrl: 'https://linktuno.com/api/outreach/unsubscribe/order-1/sig',
      platformName: 'Linktuno',
      platformAddress: 'Appic Softwares <Jaipur>',
      supportEmail: 'linktuno.app@gmail.com',
    } as const;

    const paid = renderDealPortalEmail({ ...base, kind: 'paid', exchangeUrls: [], pitchTopics: [], sampleUrls: [] });
    expect(paid.subject).toBe('Re: Quick question about contributing to pubblog.com');
    expect(paid.text).toContain(base.replyUrl);
    expect(paid.text).toContain('Linktuno Escrow');
    expect(paid.text).toContain('Asha Rao');
    expect(paid.html).toContain(base.replyUrl);
    expect(paid.html).toContain(base.unsubUrl);
    expect(paid.html).toContain('Appic Softwares &lt;Jaipur&gt;');
    expect(paid.html).toContain('Escrow Deal Portal');
    expect(paid.html).toContain('Your site (Publisher)');
    expect(paid.html).toContain('Client website');
    expect(paid.html).toContain('Page to link');
    expect(paid.html).toContain('pubblog.&#8203;com');

    const free = renderDealPortalEmail({ ...base, kind: 'free', exchangeUrls: [] });
    expect(free.subject).toBe('Re: Article idea for pubblog.com');
    expect(free.html).toContain('Proposed topics');
    expect(free.html).toContain('Writing samples');
    expect(free.html).toContain('&lt;img src=x onerror=alert(1)&gt;');
    expect(free.html).not.toContain('<img src=x');
  });

  it('renderQuoteReadyEmail renders USD breakdown and CTA URL for buyer', () => {
    const out = renderQuoteReadyEmail({
      appName: 'Linktuno',
      publisherDomain: 'pubblog.com',
      kind: 'paid',
      currency: 'USD',
      publisherPriceMinor: 1_000,
      feeMinor: 500,
      totalMinor: 1_500,
      orderUrl: 'https://link.appicsoftwares.in/orders/ord-1',
      note: 'Delivery in 3 days',
      supportEmail: 'linktuno.app@gmail.com',
    });
    expect(out.subject).toBe('Quote ready from pubblog.com ($15.00)');
    expect(out.html).toContain('Quote Ready');
    expect(out.html).toContain('$10.00');
    expect(out.html).toContain('$5.00');
    expect(out.html).toContain('$15.00');
    expect(out.html).toContain('Delivery in 3 days');
    expect(out.html).toContain('href="https://link.appicsoftwares.in/orders/ord-1"');
    expect(out.text).toContain('https://link.appicsoftwares.in/orders/ord-1');
  });

  it('renderOrderApprovedEmail renders escrow payout, anchor/brief, and Publish CTA for publisher', () => {
    const out = renderOrderApprovedEmail({
      appName: 'Linktuno',
      platformAddress: 'Linktuno, India',
      buyerDomain: 'abccompany.com',
      targetDomain: 'pubblog.com',
      kind: 'paid',
      currency: 'USD',
      publisherPriceMinor: 1_000,
      targetUrl: 'https://abccompany.com/cloud',
      anchorText: 'ABC Cloud <API>',
      articleBrief: 'Include architecture benchmarks.',
      replyUrl: 'https://link.appicsoftwares.in/p/ord-1/sig',
      unsubUrl: 'https://link.appicsoftwares.in/api/outreach/unsubscribe/ord-1/sig',
      supportEmail: 'linktuno.app@gmail.com',
    });
    expect(out.subject).toContain('Escrow funded ($10.00)');
    expect(out.html).toContain('Publish &amp; Submit Live URL');
    expect(out.html).toContain('ABC Cloud &lt;API&gt;');
    expect(out.html).toContain('Include architecture benchmarks.');
    expect(out.html).toContain('href="https://link.appicsoftwares.in/p/ord-1/sig"');
    expect(out.text).toContain('https://abccompany.com/cloud');
  });

  it('renderOrderCompletedEmail and renderOrderRefundedEmail format live URL and refund details cleanly', () => {
    const completed = renderOrderCompletedEmail({
      appName: 'Linktuno',
      publisherDomain: 'pubblog.com',
      kind: 'paid',
      currency: 'USD',
      totalMinor: 1_500,
      liveUrl: 'https://pubblog.com/cloud-guide',
      targetUrl: 'https://abccompany.com/cloud',
      orderUrl: 'https://link.appicsoftwares.in/orders/ord-1',
      supportEmail: 'linktuno.app@gmail.com',
    });
    expect(completed.subject).toBe('Your link on pubblog.com is live!');
    expect(completed.html).toContain('Order Complete');
    expect(completed.html).toContain('pubblog.&#8203;com');
    expect(completed.html).toContain('https://pubblog.com/cloud-guide');
    expect(completed.html).toContain('$15.00');
    expect(completed.text).toContain('https://link.appicsoftwares.in/orders/ord-1');

    const refunded = renderOrderRefundedEmail({
      appName: 'Linktuno',
      publisherDomain: 'pubblog.com',
      kind: 'paid',
      currency: 'USD',
      totalMinor: 1_500,
      reason: 'live link check could not verify your link',
      orderUrl: 'https://link.appicsoftwares.in/orders/ord-1',
      supportEmail: 'linktuno.app@gmail.com',
    });
    expect(refunded.subject).toBe('Order refunded for pubblog.com');
    expect(refunded.html).toContain('Order Refunded');
    expect(refunded.html).toContain('$15.00');
    expect(refunded.html).toContain('live link check could not verify your link');
    expect(refunded.text).toContain('automatically refunded');
  });
});

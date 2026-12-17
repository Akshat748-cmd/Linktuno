import { describe, expect, it } from 'vitest';
import { extractFirstUrl } from './mailer';
import { escapeHtml, renderOrderApprovedEmail, renderOutreachEmail, renderQuoteReadyEmail, renderResetPasswordEmail, renderVerifyEmail, safeHttpUrl } from './email-templates';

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

  it('renderOutreachEmail renders paid, exchange, and free modes and escapes untrusted inputs', () => {
    const base = {
      site: 'mysite.com',
      targetDomain: 'pubblog.com',
      targetUrl: 'https://mysite.com/guide',
      exchangeUrls: ['https://mysite.com/partners'],
      pitchTopics: ['Cloud Security <img src=x onerror=alert(1)>'],
      sampleUrls: ['https://mysite.com/post-1'],
      anchorText: 'cloud security tool',
      articleBrief: 'Include practical benchmarks.',
      replyUrl: 'https://linktuno.com/p/order-1/sig',
      unsubUrl: 'https://linktuno.com/api/outreach/unsubscribe/order-1/sig',
      platformName: 'Linktuno',
      platformAddress: 'Appic Softwares <Jaipur>',
      supportEmail: 'linktuno.app@gmail.com',
    } as const;

    const paid = renderOutreachEmail({ ...base, kind: 'paid', exchangeUrls: [], pitchTopics: [], sampleUrls: [] });
    expect(paid.subject).toContain('Sponsored post enquiry');
    expect(paid.html).toContain('Sponsored Placement Enquiry');
    expect(paid.html).toContain('Respond in 1 Click');
    expect(paid.html).toContain(base.replyUrl);
    expect(paid.html).toContain(base.unsubUrl);
    expect(paid.html).toContain('Appic Softwares &lt;Jaipur&gt;');
    expect(paid.text).toContain('on behalf of mysite.com');

    const exchange = renderOutreachEmail({ ...base, kind: 'exchange', pitchTopics: [], sampleUrls: [] });
    expect(exchange.subject).toContain('Link exchange proposal');
    expect(exchange.html).toContain('Pages offered');
    expect(exchange.html).toContain('https://mysite.com/partners');

    const free = renderOutreachEmail({ ...base, kind: 'free', exchangeUrls: [] });
    expect(free.subject).toContain('Editorial guest article pitch');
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
});

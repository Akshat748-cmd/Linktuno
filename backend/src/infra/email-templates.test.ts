import { describe, expect, it } from 'vitest';
import { extractFirstUrl } from './mailer';
import { escapeHtml, renderOutreachEmail, renderResetPasswordEmail, renderVerifyEmail, safeHttpUrl } from './email-templates';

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
});

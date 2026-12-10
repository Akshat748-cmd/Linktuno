import { describe, expect, it } from 'vitest';
import { BODY_MAX, DEFAULT_TEMPLATE, renderEmail, validateTemplate } from './template';

const values = {
  target_domain: 'example.org',
  user_site: 'https://mysite.com',
  price: '50.00',
  currency: 'USD',
  exchange_links: '',
  sender_name: 'Asha',
};
const footer = {
  senderName: 'Asha',
  senderAddress: '1 Main St, Pune',
  targetDomain: 'example.org',
  unsubscribeUrl: 'https://linktuno.example/u/tok',
};

describe('validateTemplate', () => {
  it('accepts the default template', () => {
    expect(validateTemplate(DEFAULT_TEMPLATE)).toEqual([]);
  });
  it('enforces limits and merge fields', () => {
    expect(validateTemplate({ subject: 'x'.repeat(151), body: 'hi' })[0]).toMatch(/150/);
    expect(validateTemplate({ subject: 's', body: 'a'.repeat(BODY_MAX + 1) })[0]).toMatch(/3000/);
    expect(validateTemplate({ subject: 's', body: 'http://a.com http://b.com http://c.com http://d.com' })[0]).toMatch(/links/);
    expect(validateTemplate({ subject: 's', body: 'Hello {{nope}}' })[0]).toMatch(/Unknown merge field/);
  });
});

describe('renderEmail', () => {
  it('renders plain text with the fixed footer', () => {
    const out = renderEmail({ template: DEFAULT_TEMPLATE, values, footer });
    expect(out.subject).toBe('Sponsored guest post opportunity for example.org');
    expect(out.text).toContain('50.00 USD');
    expect(out.text).toContain('Unsubscribe and never be contacted again: https://linktuno.example/u/tok');
    expect(out.text).toContain('Sent by Asha, 1 Main St, Pune.');
    expect(out.text).not.toMatch(/\{\{/);
  });

  it('strips CR/LF from subject (header injection)', () => {
    const out = renderEmail({
      template: { subject: 'Hello {{sender_name}}', body: 'Body' },
      values: { ...values, sender_name: 'Evil\r\nBcc: x@y.com' },
      footer,
    });
    expect(out.subject).not.toMatch(/[\r\n]/);
  });

  it('does not re-expand merge fields inside inserted values', () => {
    const out = renderEmail({
      template: { subject: 'Hi', body: 'Name: {{sender_name}}' },
      values: { ...values, sender_name: '{{user_site}}' },
      footer,
    });
    expect(out.text).toContain('Name: {{user_site}}');
  });
});

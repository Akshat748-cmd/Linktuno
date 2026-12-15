import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { PaymentWebhookError } from './provider';
import { RazorpayProvider } from './razorpay';

const SECRET = 'whsec_test_secret';
const sign = (body: string) => createHmac('sha256', SECRET).update(body).digest('hex');
const paid = (over: Record<string, unknown> = {}) =>
  JSON.stringify({ event: 'payment_link.paid', payload: { payment_link: { entity: { id: 'plink_1', reference_id: 'pay-1', amount: 50000, amount_paid: 50000, currency: 'INR', ...over } } } });

function provider(fetchImpl?: typeof fetch) {
  return new RazorpayProvider({ keyId: 'rzp_test_key', keySecret: 'sek', webhookSecret: SECRET, ...(fetchImpl ? { fetchImpl } : {}) });
}

describe('RazorpayProvider', () => {
  it('creates a payment link with basic auth and our payment id as the reference', async () => {
    let seen: { url: string; init: RequestInit } | null = null;
    const p = provider((async (url: string, init: RequestInit) => {
      seen = { url, init };
      return new Response(JSON.stringify({ id: 'plink_1', short_url: 'https://rzp.io/i/abc' }), { status: 200 });
    }) as unknown as typeof fetch);
    const r = await p.createCheckout({ paymentId: 'pay-1', userId: 'u', amountMinor: 50000, currency: 'INR', returnUrl: 'https://x/orders', description: 'Top-up' });
    expect(r).toEqual({ checkoutUrl: 'https://rzp.io/i/abc', providerRef: 'plink_1' });
    expect(seen!.url).toBe('https://api.razorpay.com/v1/payment_links');
    expect((seen!.init.headers as Record<string, string>).authorization).toBe(`Basic ${Buffer.from('rzp_test_key:sek').toString('base64')}`);
    expect(JSON.parse(String(seen!.init.body))).toMatchObject({ amount: 50000, currency: 'INR', reference_id: 'pay-1' });
  });

  it('surfaces provider errors', async () => {
    const p = provider((async () => new Response('nope', { status: 401 })) as unknown as typeof fetch);
    await expect(p.createCheckout({ paymentId: 'a', userId: 'u', amountMinor: 100, currency: 'INR', returnUrl: 'x', description: 'd' })).rejects.toThrow(/401/);
  });

  it('accepts a correctly signed payment_link.paid event', () => {
    const body = paid();
    expect(provider().parseWebhook(Buffer.from(body), { 'x-razorpay-signature': sign(body) })).toEqual({
      paymentId: 'pay-1', providerRef: 'plink_1', status: 'succeeded', amountMinor: 50000, currency: 'INR',
    });
  });

  it('rejects a bad or missing signature and a tampered body', () => {
    const body = paid();
    expect(() => provider().parseWebhook(Buffer.from(body), {})).toThrow(PaymentWebhookError);
    expect(() => provider().parseWebhook(Buffer.from(body), { 'x-razorpay-signature': sign('other') })).toThrow(PaymentWebhookError);
    expect(() => provider().parseWebhook(Buffer.from(paid({ amount_paid: 1 })), { 'x-razorpay-signature': sign(body) })).toThrow(PaymentWebhookError);
  });

  it('ignores events we do not act on, and rejects incomplete payloads', () => {
    const other = JSON.stringify({ event: 'payment.authorized' });
    expect(provider().parseWebhook(Buffer.from(other), { 'x-razorpay-signature': sign(other) })).toBeNull();
    const bad = paid({ reference_id: '' });
    expect(() => provider().parseWebhook(Buffer.from(bad), { 'x-razorpay-signature': sign(bad) })).toThrow(PaymentWebhookError);
  });
});

import { describe, expect, it, vi } from 'vitest';
import { loadConfig, resolveMinTopUp } from '../config';
import { PayPalProvider } from './paypal';
import { PaymentWebhookError } from './provider';

const SIG_HEADERS = {
  'paypal-auth-algo': 'SHA256withRSA',
  'paypal-cert-url': 'https://api.sandbox.paypal.com/v1/notifications/certs/CERT-1',
  'paypal-transmission-id': 'tx-123',
  'paypal-transmission-sig': 'sig-abc',
  'paypal-transmission-time': '2026-12-17T10:00:00Z',
};

describe('PayPalProvider', () => {
  it('caches OAuth2 access token and creates a USD Orders v2 checkout with return/cancel URLs', async () => {
    const calls: Array<{ url: string; init: RequestInit }> = [];
    const fetchImpl = vi.fn(async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      if (url.endsWith('/v1/oauth2/token')) {
        return new Response(JSON.stringify({ access_token: 'tok-pp-1', expires_in: 3600 }), { status: 200 });
      }
      if (url.endsWith('/v2/checkout/orders')) {
        return new Response(
          JSON.stringify({
            id: 'ORD-PP-1',
            links: [
              { rel: 'self', href: 'https://api-m.sandbox.paypal.com/v2/checkout/orders/ORD-PP-1' },
              { rel: 'payer-action', href: 'https://www.sandbox.paypal.com/checkoutnow?token=ORD-PP-1' },
            ],
          }),
          { status: 201 },
        );
      }
      throw new Error(`Unexpected URL: ${url}`);
    }) as unknown as typeof fetch;

    const p = new PayPalProvider({
      clientId: 'pp-cid',
      clientSecret: 'pp-sec',
      webhookId: 'WH-123',
      mode: 'sandbox',
      brandName: 'Linktuno',
      fetchImpl,
    });

    const c1 = await p.createCheckout({
      paymentId: 'pay-1',
      userId: 'user-1',
      amountMinor: 5000,
      currency: 'USD',
      returnUrl: 'https://link.appicsoftwares.in/orders?paid=pay-1',
      description: 'Linktuno wallet top-up',
    });
    expect(c1).toEqual({
      checkoutUrl: 'https://www.sandbox.paypal.com/checkoutnow?token=ORD-PP-1',
      providerRef: 'ORD-PP-1',
    });

    // Second call reuses the cached OAuth token (only 1 /v1/oauth2/token call total).
    await p.createCheckout({
      paymentId: 'pay-2',
      userId: 'user-1',
      amountMinor: 10000,
      currency: 'USD',
      returnUrl: 'https://link.appicsoftwares.in/orders?paid=pay-2',
      description: 'Linktuno wallet top-up',
    });

    const tokenCalls = calls.filter((c) => c.url.endsWith('/v1/oauth2/token'));
    expect(tokenCalls).toHaveLength(1);
    expect((tokenCalls[0]!.init.headers as Record<string, string>).authorization).toBe(
      `Basic ${Buffer.from('pp-cid:pp-sec').toString('base64')}`,
    );

    const orderCall = calls.find((c) => c.url.endsWith('/v2/checkout/orders'))!;
    expect(orderCall.url).toBe('https://api-m.sandbox.paypal.com/v2/checkout/orders');
    expect((orderCall.init.headers as Record<string, string>)['PayPal-Request-Id']).toBe('pay-1');
    expect(JSON.parse(String(orderCall.init.body))).toMatchObject({
      intent: 'CAPTURE',
      purchase_units: [
        {
          reference_id: 'pay-1',
          custom_id: 'pay-1',
          amount: { currency_code: 'USD', value: '50.00' },
        },
      ],
      payment_source: {
        paypal: {
          experience_context: {
            brand_name: 'Linktuno',
            user_action: 'PAY_NOW',
            return_url: 'https://link.appicsoftwares.in/orders?paid=pay-1',
            cancel_url: 'https://link.appicsoftwares.in/orders?cancelled=pay-1',
          },
        },
      },
    });
  });

  it('captures an approved order and handles both COMPLETED and DECLINED results', async () => {
    let statusToReturn = 'COMPLETED';
    const fetchImpl = vi.fn(async (url: string) => {
      if (url.endsWith('/v1/oauth2/token')) {
        return new Response(JSON.stringify({ access_token: 'tok-cap', expires_in: 3600 }), { status: 200 });
      }
      if (url.endsWith('/v2/checkout/orders/ORD-99/capture')) {
        return new Response(
          JSON.stringify({
            status: statusToReturn,
            purchase_units: [
              {
                payments: {
                  captures: [{ id: 'CAP-99', status: statusToReturn, custom_id: 'pay-99', amount: { currency_code: 'USD', value: '75.00' } }],
                },
              },
            ],
          }),
          { status: 201 },
        );
      }
      throw new Error(`Unexpected URL: ${url}`);
    }) as unknown as typeof fetch;

    const p = new PayPalProvider({ clientId: 'cid', clientSecret: 'sec', webhookId: 'WH-1', fetchImpl });
    expect(await p.captureCheckout('ORD-99', 'pay-99')).toEqual({
      paymentId: 'pay-99',
      providerRef: 'ORD-99',
      captureId: 'CAP-99',
      status: 'succeeded',
      amountMinor: 7500,
      currency: 'USD',
    });

    statusToReturn = 'DECLINED';
    expect(await p.captureCheckout('ORD-99', 'pay-99')).toEqual({
      paymentId: 'pay-99',
      providerRef: 'ORD-99',
      captureId: 'CAP-99',
      status: 'failed',
      amountMinor: 7500,
      currency: 'USD',
    });
  });

  it('verifies webhook signatures via PayPal API and parses capture events', async () => {
    let verifyStatus = 'SUCCESS';
    const fetchImpl = vi.fn(async (url: string) => {
      if (url.endsWith('/v1/oauth2/token')) {
        return new Response(JSON.stringify({ access_token: 'tok-wh', expires_in: 3600 }), { status: 200 });
      }
      if (url.endsWith('/v1/notifications/verify-webhook-signature')) {
        return new Response(JSON.stringify({ verification_status: verifyStatus }), { status: 200 });
      }
      throw new Error(`Unexpected URL: ${url}`);
    }) as unknown as typeof fetch;

    const p = new PayPalProvider({ clientId: 'cid', clientSecret: 'sec', webhookId: 'WH-1', fetchImpl });
    const completed = JSON.stringify({
      event_type: 'PAYMENT.CAPTURE.COMPLETED',
      resource: {
        id: 'CAP-1',
        custom_id: 'pay-1',
        amount: { currency_code: 'USD', value: '120.00' },
        supplementary_data: { related_ids: { order_id: 'ORD-1' } },
      },
    });

    await expect(p.parseWebhook(Buffer.from(completed), {})).rejects.toThrow(PaymentWebhookError);
    expect(await p.parseWebhook(Buffer.from(completed), SIG_HEADERS)).toEqual({
      paymentId: 'pay-1',
      providerRef: 'ORD-1',
      captureId: 'CAP-1',
      status: 'succeeded',
      amountMinor: 12000,
      currency: 'USD',
    });

    const denied = JSON.stringify({
      event_type: 'PAYMENT.CAPTURE.DENIED',
      resource: {
        id: 'CAP-2',
        custom_id: 'pay-2',
        amount: { currency_code: 'USD', value: '50.00' },
        supplementary_data: { related_ids: { order_id: 'ORD-2' } },
      },
    });
    expect(await p.parseWebhook(Buffer.from(denied), SIG_HEADERS)).toEqual({
      paymentId: 'pay-2',
      providerRef: 'ORD-2',
      status: 'failed',
      amountMinor: 5000,
      currency: 'USD',
    });

    const unrelated = JSON.stringify({ event_type: 'CHECKOUT.ORDER.APPROVED', resource: {} });
    expect(await p.parseWebhook(Buffer.from(unrelated), SIG_HEADERS)).toBeNull();

    verifyStatus = 'FAILURE';
    await expect(p.parseWebhook(Buffer.from(completed), SIG_HEADERS)).rejects.toThrow(PaymentWebhookError);
  });

  it('recovers cleanly when PayPal returns 422 ORDER_ALREADY_CAPTURED (webhook/redirect race)', async () => {
    const fetchImpl = vi.fn(async (url: string, init: RequestInit) => {
      if (url.endsWith('/v1/oauth2/token')) {
        return new Response(JSON.stringify({ access_token: 'tok-race', expires_in: 3600 }), { status: 200 });
      }
      if (url.endsWith('/v2/checkout/orders/ORD-RACE/capture') && init.method === 'POST') {
        return new Response(JSON.stringify({ name: 'UNPROCESSABLE_ENTITY', details: [{ issue: 'ORDER_ALREADY_CAPTURED' }] }), { status: 422 });
      }
      if (url.endsWith('/v2/checkout/orders/ORD-RACE') && (!init.method || init.method === 'GET')) {
        return new Response(
          JSON.stringify({
            status: 'COMPLETED',
            purchase_units: [{ payments: { captures: [{ id: 'CAP-RACE', status: 'COMPLETED', custom_id: 'pay-race', amount: { currency_code: 'USD', value: '25.00' } }] } }],
          }),
          { status: 200 },
        );
      }
      throw new Error(`Unexpected request: ${init.method ?? 'GET'} ${url}`);
    }) as unknown as typeof fetch;

    const p = new PayPalProvider({ clientId: 'cid', clientSecret: 'sec', webhookId: 'WH-1', fetchImpl });
    expect(await p.captureCheckout('ORD-RACE', 'pay-race')).toEqual({
      paymentId: 'pay-race',
      providerRef: 'ORD-RACE',
      captureId: 'CAP-RACE',
      status: 'succeeded',
      amountMinor: 2500,
      currency: 'USD',
    });
  });

  it('refunds a captured payment back to source and treats 422 CAPTURE_FULLY_REFUNDED as idempotent', async () => {
    const calls: Array<{ url: string; init: RequestInit }> = [];
    let mode: 'ok' | 'already' | 'error' = 'ok';
    const fetchImpl = vi.fn(async (url: string, init: RequestInit = {}) => {
      calls.push({ url, init });
      if (url.endsWith('/v1/oauth2/token')) {
        return new Response(JSON.stringify({ access_token: 'tok-ref', expires_in: 3600 }), { status: 200 });
      }
      if (url.endsWith('/v2/payments/captures/CAP-1/refund')) {
        if (mode === 'already') {
          return new Response(JSON.stringify({ name: 'UNPROCESSABLE_ENTITY', details: [{ issue: 'CAPTURE_FULLY_REFUNDED' }] }), { status: 422 });
        }
        if (mode === 'error') {
          return new Response('internal error', { status: 500 });
        }
        return new Response(JSON.stringify({ id: 'REF-1', status: 'COMPLETED' }), { status: 201 });
      }
      throw new Error(`Unexpected URL: ${url}`);
    }) as unknown as typeof fetch;

    const p = new PayPalProvider({ clientId: 'cid', clientSecret: 'sec', webhookId: 'WH-1', fetchImpl });
    expect(await p.refundCapture('CAP-1', 1500, 'USD', 'Order cancelled')).toEqual({ refundId: 'REF-1' });
    const refundCall = calls.find((c) => c.url.endsWith('/v2/payments/captures/CAP-1/refund'))!;
    expect((refundCall.init.headers as Record<string, string>)['PayPal-Request-Id']).toBe('refund-CAP-1-1500');
    expect(JSON.parse(String(refundCall.init.body))).toEqual({
      amount: { currency_code: 'USD', value: '15.00' },
      note_to_payer: 'Order cancelled',
    });

    mode = 'already';
    expect(await p.refundCapture('CAP-1', 1500, 'USD')).toEqual({ refundId: 'already-refunded:CAP-1' });

    mode = 'error';
    await expect(p.refundCapture('CAP-1', 1500, 'USD')).rejects.toThrow(/PayPal refund failed \(500\)/);
  });

  it('resolveMinTopUp defaults to $10 for PayPal USD, ₹100 for INR, and respects explicit MIN_TOPUP_MINOR', () => {
    const ppDefault = loadConfig({ NODE_ENV: 'test', PAYMENT_PROVIDER: 'paypal' });
    expect(resolveMinTopUp(ppDefault)).toBe(1_000);

    const inrDefault = loadConfig({ NODE_ENV: 'test', PAYMENT_PROVIDER: 'razorpay' });
    expect(resolveMinTopUp(inrDefault)).toBe(10_000);

    const explicit = loadConfig({ NODE_ENV: 'test', PAYMENT_PROVIDER: 'paypal', MIN_TOPUP_MINOR: '2500' });
    expect(resolveMinTopUp(explicit)).toBe(2_500);
  });
});

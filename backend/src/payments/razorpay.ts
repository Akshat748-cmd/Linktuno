import { createHmac, timingSafeEqual } from 'node:crypto';
import type { Checkout, CheckoutRequest, PaymentEvent, PaymentProvider } from './provider';
import { PaymentWebhookError } from './provider';

export interface RazorpayOptions {
  keyId: string;
  keySecret: string;
  webhookSecret: string;
  fetchImpl?: typeof fetch;
  baseUrl?: string;
}

/**
 * Razorpay Payment Links. We create a link per top-up and credit the wallet only from the signed `payment_link.paid`
 * webhook (X-Razorpay-Signature = HMAC-SHA256 of the raw body with the webhook secret).
 * NOTE: written from Razorpay's public docs and covered by unit tests with a fake HTTP layer; confirm once against
 * Razorpay test-mode keys before going live.
 */
export class RazorpayProvider implements PaymentProvider {
  readonly name = 'razorpay' as const;
  private readonly fetchImpl: typeof fetch;
  private readonly baseUrl: string;

  constructor(private readonly o: RazorpayOptions) {
    // Fixed vendor host (api.razorpay.com), never a user-supplied URL, so the SSRF-safe fetcher is not needed here.
    // eslint-disable-next-line no-restricted-globals
    this.fetchImpl = o.fetchImpl ?? ((url, init) => fetch(url, init));
    this.baseUrl = o.baseUrl ?? 'https://api.razorpay.com/v1';
  }

  async createCheckout(req: CheckoutRequest): Promise<Checkout> {
    const res = await this.fetchImpl(`${this.baseUrl}/payment_links`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Basic ${Buffer.from(`${this.o.keyId}:${this.o.keySecret}`).toString('base64')}`,
      },
      body: JSON.stringify({
        amount: req.amountMinor,
        currency: req.currency,
        reference_id: req.paymentId,
        description: req.description,
        callback_url: req.returnUrl,
        callback_method: 'get',
        notes: { payment_id: req.paymentId },
      }),
    });
    if (!res.ok) throw new Error(`Razorpay payment link failed (${res.status})`);
    const body = (await res.json()) as { id?: string; short_url?: string };
    if (!body.id || !body.short_url) throw new Error('Razorpay returned no payment link');
    return { checkoutUrl: body.short_url, providerRef: body.id };
  }

  parseWebhook(raw: Buffer, headers: Record<string, string | string[] | undefined>): PaymentEvent | null {
    const sig = String(headers['x-razorpay-signature'] ?? '');
    const expected = createHmac('sha256', this.o.webhookSecret).update(raw).digest('hex');
    const a = Buffer.from(sig, 'utf8');
    const b = Buffer.from(expected, 'utf8');
    if (a.length !== b.length || !timingSafeEqual(a, b)) throw new PaymentWebhookError('BAD_SIGNATURE', 'Invalid signature.');

    let json: { event?: string; payload?: { payment_link?: { entity?: Record<string, unknown> } } };
    try {
      json = JSON.parse(raw.toString('utf8'));
    } catch {
      throw new PaymentWebhookError('BAD_PAYLOAD', 'Invalid JSON.');
    }
    if (json.event !== 'payment_link.paid') return null;
    const e = json.payload?.payment_link?.entity;
    const paymentId = typeof e?.reference_id === 'string' ? e.reference_id : '';
    const providerRef = typeof e?.id === 'string' ? e.id : '';
    const amount = e?.amount_paid ?? e?.amount;
    if (!paymentId || !providerRef || typeof amount !== 'number' || (e?.currency !== 'INR' && e?.currency !== 'USD')) {
      throw new PaymentWebhookError('BAD_PAYLOAD', 'Missing payment fields.');
    }
    return { paymentId, providerRef, status: 'succeeded', amountMinor: amount, currency: e.currency };
  }
}

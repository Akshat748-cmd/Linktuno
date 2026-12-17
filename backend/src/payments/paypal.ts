import type { LedgerCurrency } from '@linktuno/core';
import type { Checkout, CheckoutRequest, PaymentEvent, PaymentProvider } from './provider';
import { PaymentWebhookError } from './provider';

export interface PayPalOptions {
  clientId: string;
  clientSecret: string;
  webhookId: string;
  mode?: 'sandbox' | 'live';
  fetchImpl?: typeof fetch;
  baseUrl?: string;
  brandName?: string;
}

function headerStr(headers: Record<string, string | string[] | undefined>, key: string): string {
  const v = headers[key];
  return Array.isArray(v) ? (v[0] ?? '') : (v ?? '');
}

function parseMinor(rawValue: unknown): number | null {
  if (typeof rawValue !== 'string' && typeof rawValue !== 'number') return null;
  const n = Number(rawValue);
  if (!Number.isFinite(n) || n <= 0) return null;
  return Math.round(n * 100);
}

function parseCurrency(raw: unknown): LedgerCurrency | null {
  return raw === 'USD' || raw === 'INR' ? raw : null;
}

interface CapturedOrderBody {
  status?: string;
  purchase_units?: Array<{
    payments?: {
      captures?: Array<{
        id?: string;
        status?: string;
        custom_id?: string;
        amount?: { currency_code?: string; value?: string };
      }>;
    };
  }>;
}

function parseCapturedOrder(body: CapturedOrderBody, providerRef: string, paymentId: string): PaymentEvent {
  const cap = body.purchase_units?.[0]?.payments?.captures?.[0];
  const amountMinor = parseMinor(cap?.amount?.value);
  const currency = parseCurrency(cap?.amount?.currency_code);
  if (!cap || amountMinor === null || !currency) {
    throw new Error('PayPal capture response missing amount or currency');
  }
  const resolvedPaymentId = typeof cap.custom_id === 'string' && cap.custom_id ? cap.custom_id : paymentId;
  const captureId = typeof cap.id === 'string' && cap.id ? cap.id : undefined;
  if (cap.status === 'COMPLETED' || body.status === 'COMPLETED') {
    return { paymentId: resolvedPaymentId, providerRef, captureId, status: 'succeeded', amountMinor, currency };
  }
  if (cap.status === 'DECLINED' || cap.status === 'FAILED') {
    return { paymentId: resolvedPaymentId, providerRef, captureId, status: 'failed', amountMinor, currency };
  }
  throw new Error(`Unexpected PayPal capture status: ${cap.status ?? body.status ?? 'unknown'}`);
}

/**
 * PayPal Orders v2 checkout + Webhook signature verification.
 * Money is only credited after either server-side capture (`POST /v2/checkout/orders/:id/capture`)
 * or a PayPal-verified `PAYMENT.CAPTURE.COMPLETED` webhook.
 */
export class PayPalProvider implements PaymentProvider {
  readonly name = 'paypal' as const;
  private readonly fetchImpl: typeof fetch;
  private readonly baseUrl: string;
  private readonly brandName: string;
  private tokenCache: { token: string; expiresAt: number } | null = null;

  constructor(private readonly o: PayPalOptions) {
    // Fixed vendor host (api-m.paypal.com / api-m.sandbox.paypal.com), never a user-supplied URL.
    // eslint-disable-next-line no-restricted-globals
    this.fetchImpl = o.fetchImpl ?? ((url, init) => fetch(url, init));
    this.baseUrl = o.baseUrl ?? (o.mode === 'live' ? 'https://api-m.paypal.com' : 'https://api-m.sandbox.paypal.com');
    this.brandName = o.brandName ?? 'Linktuno';
  }

  private async getAccessToken(): Promise<string> {
    if (this.tokenCache && Date.now() < this.tokenCache.expiresAt) {
      return this.tokenCache.token;
    }
    const auth = Buffer.from(`${this.o.clientId}:${this.o.clientSecret}`).toString('base64');
    const res = await this.fetchImpl(`${this.baseUrl}/v1/oauth2/token`, {
      method: 'POST',
      headers: {
        authorization: `Basic ${auth}`,
        'content-type': 'application/x-www-form-urlencoded',
      },
      body: 'grant_type=client_credentials',
    });
    if (!res.ok) throw new Error(`PayPal OAuth failed (${res.status})`);
    const data = (await res.json()) as { access_token?: string; expires_in?: number };
    if (!data.access_token) throw new Error('PayPal OAuth returned no access_token');
    const ttlMs = Math.max(0, ((data.expires_in ?? 300) - 60) * 1000);
    this.tokenCache = { token: data.access_token, expiresAt: Date.now() + ttlMs };
    return data.access_token;
  }

  async createCheckout(req: CheckoutRequest): Promise<Checkout> {
    const token = await this.getAccessToken();
    const cancel = new URL(req.returnUrl);
    cancel.searchParams.delete('paid');
    cancel.searchParams.set('cancelled', req.paymentId);

    const res = await this.fetchImpl(`${this.baseUrl}/v2/checkout/orders`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': 'application/json',
        'PayPal-Request-Id': req.paymentId,
      },
      body: JSON.stringify({
        intent: 'CAPTURE',
        purchase_units: [
          {
            reference_id: req.paymentId,
            custom_id: req.paymentId,
            description: req.description,
            amount: {
              currency_code: req.currency,
              value: (req.amountMinor / 100).toFixed(2),
            },
          },
        ],
        payment_source: {
          paypal: {
            experience_context: {
              brand_name: this.brandName,
              user_action: 'PAY_NOW',
              return_url: req.returnUrl,
              cancel_url: cancel.toString(),
            },
          },
        },
      }),
    });
    if (!res.ok) throw new Error(`PayPal order creation failed (${res.status})`);
    const body = (await res.json()) as { id?: string; links?: Array<{ rel?: string; href?: string }> };
    const approveUrl = body.links?.find((l) => l.rel === 'payer-action' || l.rel === 'approve')?.href;
    if (!body.id || !approveUrl) throw new Error('PayPal returned no approval link');
    return { checkoutUrl: approveUrl, providerRef: body.id };
  }

  async captureCheckout(providerRef: string, paymentId: string): Promise<PaymentEvent> {
    const token = await this.getAccessToken();
    const orderUrl = `${this.baseUrl}/v2/checkout/orders/${encodeURIComponent(providerRef)}`;
    const res = await this.fetchImpl(`${orderUrl}/capture`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': 'application/json',
        'PayPal-Request-Id': `capture-${paymentId}`,
      },
      body: '{}',
    });

    let body: CapturedOrderBody;
    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      if (res.status === 422 && errText.includes('ORDER_ALREADY_CAPTURED')) {
        const orderRes = await this.fetchImpl(orderUrl, {
          headers: { authorization: `Bearer ${token}` },
        });
        if (!orderRes.ok) throw new Error(`PayPal order capture failed (${res.status})`);
        body = (await orderRes.json()) as CapturedOrderBody;
      } else {
        throw new Error(`PayPal order capture failed (${res.status})`);
      }
    } else {
      body = (await res.json()) as CapturedOrderBody;
    }

    return parseCapturedOrder(body, providerRef, paymentId);
  }

  async parseWebhook(raw: Buffer, headers: Record<string, string | string[] | undefined>): Promise<PaymentEvent | null> {
    let event: {
      event_type?: string;
      resource?: {
        id?: string;
        custom_id?: string;
        amount?: { currency_code?: string; value?: string };
        supplementary_data?: { related_ids?: { order_id?: string } };
      };
    };
    try {
      event = JSON.parse(raw.toString('utf8'));
    } catch {
      throw new PaymentWebhookError('BAD_PAYLOAD', 'Invalid JSON.');
    }

    const authAlgo = headerStr(headers, 'paypal-auth-algo');
    const certUrl = headerStr(headers, 'paypal-cert-url');
    const transmissionId = headerStr(headers, 'paypal-transmission-id');
    const transmissionSig = headerStr(headers, 'paypal-transmission-sig');
    const transmissionTime = headerStr(headers, 'paypal-transmission-time');
    if (!authAlgo || !certUrl || !transmissionId || !transmissionSig || !transmissionTime) {
      throw new PaymentWebhookError('BAD_SIGNATURE', 'Missing PayPal signature headers.');
    }

    const token = await this.getAccessToken();
    const verifyRes = await this.fetchImpl(`${this.baseUrl}/v1/notifications/verify-webhook-signature`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        auth_algo: authAlgo,
        cert_url: certUrl,
        transmission_id: transmissionId,
        transmission_sig: transmissionSig,
        transmission_time: transmissionTime,
        webhook_id: this.o.webhookId,
        webhook_event: event,
      }),
    });
    if (!verifyRes.ok) {
      throw new PaymentWebhookError('BAD_SIGNATURE', 'PayPal webhook verification failed.');
    }
    const verifyBody = (await verifyRes.json()) as { verification_status?: string };
    if (verifyBody.verification_status !== 'SUCCESS') {
      throw new PaymentWebhookError('BAD_SIGNATURE', 'Invalid PayPal webhook signature.');
    }

    const r = event.resource;
    if (event.event_type === 'PAYMENT.CAPTURE.COMPLETED') {
      const paymentId = typeof r?.custom_id === 'string' ? r.custom_id : '';
      const captureId = typeof r?.id === 'string' && r.id ? r.id : undefined;
      const providerRef =
        typeof r?.supplementary_data?.related_ids?.order_id === 'string' && r.supplementary_data.related_ids.order_id
          ? r.supplementary_data.related_ids.order_id
          : typeof r?.id === 'string'
            ? r.id
            : '';
      const amountMinor = parseMinor(r?.amount?.value);
      const currency = parseCurrency(r?.amount?.currency_code);
      if (!paymentId || !providerRef || amountMinor === null || !currency) {
        throw new PaymentWebhookError('BAD_PAYLOAD', 'Missing payment fields.');
      }
      return { paymentId, providerRef, captureId, status: 'succeeded', amountMinor, currency };
    }

    if (event.event_type === 'PAYMENT.CAPTURE.DENIED' || event.event_type === 'PAYMENT.CAPTURE.DECLINED') {
      const paymentId = typeof r?.custom_id === 'string' ? r.custom_id : '';
      const providerRef =
        typeof r?.supplementary_data?.related_ids?.order_id === 'string' && r.supplementary_data.related_ids.order_id
          ? r.supplementary_data.related_ids.order_id
          : typeof r?.id === 'string'
            ? r.id
            : '';
      if (!paymentId || !providerRef) {
        throw new PaymentWebhookError('BAD_PAYLOAD', 'Missing payment fields.');
      }
      const amountMinor = parseMinor(r?.amount?.value) ?? 0;
      const currency = parseCurrency(r?.amount?.currency_code) ?? 'USD';
      return { paymentId, providerRef, status: 'failed', amountMinor, currency };
    }

    return null;
  }

  /**
   * Refunds a captured PayPal payment back to the buyer's original funding source.
   * Treats `422 CAPTURE_FULLY_REFUNDED` as an idempotent success so retries do not fail.
   */
  async refundCapture(captureId: string, amountMinor: number, currency: LedgerCurrency, note?: string): Promise<{ refundId: string }> {
    const token = await this.getAccessToken();
    const res = await this.fetchImpl(`${this.baseUrl}/v2/payments/captures/${encodeURIComponent(captureId)}/refund`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': 'application/json',
        'PayPal-Request-Id': `refund-${captureId}-${amountMinor}`,
      },
      body: JSON.stringify({
        amount: {
          currency_code: currency,
          value: (amountMinor / 100).toFixed(2),
        },
        ...(note ? { note_to_payer: note.slice(0, 255) } : {}),
      }),
    });

    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      if (res.status === 422 && errText.includes('CAPTURE_FULLY_REFUNDED')) {
        return { refundId: `already-refunded:${captureId}` };
      }
      throw new Error(`PayPal refund failed (${res.status})`);
    }
    const body = (await res.json()) as { id?: string; status?: string };
    return { refundId: body.id ?? `refund:${captureId}` };
  }
}

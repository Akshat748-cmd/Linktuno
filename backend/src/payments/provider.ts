import type { LedgerCurrency } from '@linktuno/core';

export interface CheckoutRequest {
  paymentId: string;
  userId: string;
  amountMinor: number;
  currency: LedgerCurrency;
  /** Where the provider sends the customer afterwards. */
  returnUrl: string;
  description: string;
}

export interface Checkout {
  checkoutUrl: string;
  /** The provider's id for this checkout, stored so a webhook can be matched to our payment row. */
  providerRef: string;
}

export interface PaymentEvent {
  paymentId: string;
  providerRef: string;
  /** Provider transaction/capture id used for refunding a captured payment (e.g. PayPal capture id). */
  captureId?: string;
  status: 'succeeded' | 'failed';
  amountMinor: number;
  currency: LedgerCurrency;
}

export class PaymentWebhookError extends Error {
  constructor(readonly code: 'BAD_SIGNATURE' | 'BAD_PAYLOAD', message: string) {
    super(message);
  }
}

/**
 * A payment gateway. The only thing that may turn a checkout into wallet money is `parseWebhook` returning `succeeded`
 * (a signed message from the provider), never the browser coming back from the checkout page.
 */
export interface PaymentProvider {
  readonly name: 'mock' | 'razorpay' | 'paypal';
  createCheckout(req: CheckoutRequest): Promise<Checkout>;
  /** Captures an approved checkout on the provider when return redirects require server-side capture (e.g. PayPal). */
  captureCheckout?(providerRef: string, paymentId: string): Promise<PaymentEvent>;
  /** Refunds a captured payment back to the buyer's original payment method (e.g. PayPal capture refund). */
  refundCapture?(captureId: string, amountMinor: number, currency: LedgerCurrency, note?: string): Promise<{ refundId: string }>;
  /** Verifies the signature over the raw bytes and returns the event, or null for events we do not act on. Throws PaymentWebhookError. */
  parseWebhook(raw: Buffer, headers: Record<string, string | string[] | undefined>): PaymentEvent | null | Promise<PaymentEvent | null>;
}

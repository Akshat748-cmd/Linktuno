import type { Checkout, CheckoutRequest, PaymentEvent, PaymentProvider } from './provider';

/** Development only: a fake checkout page on our own site. Never reachable in production (config refuses it). */
export class MockPaymentProvider implements PaymentProvider {
  readonly name = 'mock' as const;
  constructor(private readonly publicUrl: string) {}

  async createCheckout(req: CheckoutRequest): Promise<Checkout> {
    return { checkoutUrl: `${this.publicUrl}/pay/mock/${req.paymentId}`, providerRef: `mock_${req.paymentId}` };
  }

  parseWebhook(): PaymentEvent | null {
    return null; // the mock completes through an authenticated owner-only route instead
  }
}

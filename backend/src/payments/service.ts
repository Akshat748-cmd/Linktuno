import { refundToSource, topUp, type LedgerCurrency } from '@linktuno/core';
import type { Pool } from 'pg';
import type { PgLedgerRepo } from '../stores/pg-ledger-repo';
import type { PaymentEvent, PaymentProvider } from './provider';

export interface Payment {
  id: string;
  userId: string;
  orderId: string | null;
  provider: string;
  providerRef: string | null;
  captureId: string | null;
  amount: number;
  currency: LedgerCurrency;
  status: 'created' | 'succeeded' | 'failed' | 'refunded';
}

export interface PaymentSummary {
  id: string;
  orderId: string | null;
  orderDomain: string | null;
  orderStatus: string | null;
  publisherPrice: number | null;
  fee: number | null;
  provider: string;
  providerRef: string | null;
  amount: number;
  currency: LedgerCurrency;
  status: Payment['status'];
  createdAt: string;
}

interface Row {
  id: string;
  user_id: string;
  order_id: string | null;
  provider: string;
  provider_ref: string | null;
  capture_id: string | null;
  amount: string;
  currency: LedgerCurrency;
  status: Payment['status'];
}
const toPayment = (r: Row): Payment => ({
  id: r.id,
  userId: r.user_id,
  orderId: r.order_id,
  provider: r.provider,
  providerRef: r.provider_ref,
  captureId: r.capture_id,
  amount: Number(r.amount),
  currency: r.currency,
  status: r.status,
});

export class PaymentError extends Error {
  constructor(readonly code: 'NOT_FOUND' | 'MISMATCH', message: string) {
    super(message);
  }
}

export class PaymentService {
  constructor(
    private readonly pool: Pool,
    private readonly ledger: PgLedgerRepo,
    readonly provider: PaymentProvider,
    private readonly publicUrl: string,
    private readonly currency: LedgerCurrency = 'INR',
    private readonly onOrderPaid?: (orderId: string, userId: string) => Promise<void>,
  ) {}

  /** Creates the payment row, asks the provider for a checkout, and stores the provider's reference. */
  async startCheckout(userId: string, amountMinor: number): Promise<{ paymentId: string; checkoutUrl: string }> {
    const ins = await this.pool.query<Row>(
      'insert into payments (user_id, provider, amount, currency) values ($1,$2,$3,$4) returning *',
      [userId, this.provider.name, amountMinor, this.currency],
    );
    const payment = toPayment(ins.rows[0] as Row);
    try {
      const co = await this.provider.createCheckout({
        paymentId: payment.id,
        userId,
        amountMinor,
        currency: payment.currency,
        returnUrl: `${this.publicUrl}/orders?paid=${payment.id}`,
        description: 'Linktuno wallet top-up',
      });
      await this.pool.query('update payments set provider_ref = $2, updated_at = now() where id = $1', [payment.id, co.providerRef]);
      return { paymentId: payment.id, checkoutUrl: co.checkoutUrl };
    } catch (e) {
      await this.pool.query("update payments set status = 'failed', updated_at = now() where id = $1", [payment.id]);
      throw e;
    }
  }

  /**
   * Starts a direct per-order checkout for the exact quoted total so buyers never store prepaid balance in a wallet.
   */
  async startOrderCheckout(userId: string, orderId: string, amountMinor: number, description?: string): Promise<{ paymentId: string; checkoutUrl: string }> {
    const ins = await this.pool.query<Row>(
      'insert into payments (user_id, order_id, provider, amount, currency) values ($1,$2,$3,$4,$5) returning *',
      [userId, orderId, this.provider.name, amountMinor, this.currency],
    );
    const payment = toPayment(ins.rows[0] as Row);
    try {
      const co = await this.provider.createCheckout({
        paymentId: payment.id,
        userId,
        amountMinor,
        currency: payment.currency,
        returnUrl: `${this.publicUrl}/orders/${orderId}?paid=${payment.id}`,
        description: description ?? 'Linktuno placement order',
      });
      await this.pool.query('update payments set provider_ref = $2, updated_at = now() where id = $1', [payment.id, co.providerRef]);
      return { paymentId: payment.id, checkoutUrl: co.checkoutUrl };
    } catch (e) {
      await this.pool.query("update payments set status = 'failed', updated_at = now() where id = $1", [payment.id]);
      throw e;
    }
  }

  async get(paymentId: string, userId?: string): Promise<Payment> {
    const r = await this.pool.query<Row>('select * from payments where id = $1', [paymentId]);
    const row = r.rows[0];
    if (!row || (userId && row.user_id !== userId)) throw new PaymentError('NOT_FOUND', 'Payment not found');
    return toPayment(row);
  }

  async listForUser(userId: string, limit = 100): Promise<PaymentSummary[]> {
    const r = await this.pool.query<{
      id: string;
      order_id: string | null;
      order_domain: string | null;
      order_status: string | null;
      publisher_price: string | null;
      fee: string | null;
      provider: string;
      provider_ref: string | null;
      amount: string;
      currency: LedgerCurrency;
      status: Payment['status'];
      created_at: Date | string;
    }>(
      `select p.id, p.order_id, p.provider, p.provider_ref, p.amount, p.currency, p.status, p.created_at,
              o.domain as order_domain, o.status as order_status, o.publisher_price, o.fee
       from payments p
       left join orders o on o.id = p.order_id
       where p.user_id = $1
       order by p.created_at desc
       limit $2`,
      [userId, limit],
    );
    return r.rows.map((row) => ({
      id: row.id,
      orderId: row.order_id,
      orderDomain: row.order_domain,
      orderStatus: row.order_status,
      publisherPrice: row.publisher_price === null ? null : Number(row.publisher_price),
      fee: row.fee === null ? null : Number(row.fee),
      provider: row.provider,
      providerRef: row.provider_ref,
      amount: Number(row.amount),
      currency: row.currency,
      status: row.status,
      createdAt: new Date(row.created_at).toISOString(),
    }));
  }

  /** Server-side capture after a buyer returns from approval (e.g. PayPal). Idempotent if already succeeded. */
  async capture(paymentId: string, userId: string): Promise<Payment> {
    const p = await this.get(paymentId, userId);
    if (p.status === 'succeeded' || p.status === 'refunded') return p;
    if (!this.provider.captureCheckout || !p.providerRef) return p;
    const ev = await this.provider.captureCheckout(p.providerRef, p.id);
    return this.applyEvent(ev);
  }

  /**
   * Credits the payment for a succeeded checkout and auto-approves per-order checkouts into escrow.
   * Idempotent twice over: the ledger refuses a repeated `payment:<id>` reference, and a payment that is
   * already `succeeded` or `refunded` is returned untouched.
   */
  async applyEvent(ev: PaymentEvent): Promise<Payment> {
    const p = await this.get(ev.paymentId);
    if (ev.status === 'failed') {
      if (p.status === 'created') await this.pool.query("update payments set status = 'failed', updated_at = now() where id = $1", [p.id]);
      return { ...p, status: p.status === 'created' ? 'failed' : p.status };
    }
    if (p.status === 'succeeded' || p.status === 'refunded') return p;
    if (p.amount !== ev.amountMinor || p.currency !== ev.currency) {
      throw new PaymentError('MISMATCH', `Paid ${ev.amountMinor} ${ev.currency} but expected ${p.amount} ${p.currency}`);
    }
    if (p.providerRef && ev.providerRef !== p.providerRef) throw new PaymentError('MISMATCH', 'Provider reference does not match');
    await this.ledger.append(topUp({ userId: p.userId, amount: p.amount, currency: p.currency, reference: `payment:${p.id}` }));
    await this.pool.query(
      "update payments set status = 'succeeded', capture_id = coalesce($2, capture_id), updated_at = now() where id = $1",
      [p.id, ev.captureId ?? null],
    );
    const updated: Payment = { ...p, captureId: ev.captureId ?? p.captureId, status: 'succeeded' };
    if (updated.orderId && this.onOrderPaid) {
      await this.onOrderPaid(updated.orderId, updated.userId);
    }
    return updated;
  }

  /**
   * Refunds a per-order payment directly back to the buyer's original funding source (e.g. PayPal capture refund)
   * and writes the matching `refund_to_source` ledger entry so `user:available` returns to 0.
   */
  async refundOrderPayment(orderId: string, note?: string): Promise<{ refunded: boolean; paymentId?: string }> {
    const r = await this.pool.query<Row>(
      "select * from payments where order_id = $1 and status = 'succeeded' order by created_at desc limit 1",
      [orderId],
    );
    const row = r.rows[0];
    if (!row) return { refunded: false };
    const p = toPayment(row);
    if (this.provider.refundCapture && p.captureId) {
      await this.provider.refundCapture(p.captureId, p.amount, p.currency, note);
    }
    await this.ledger.append(refundToSource({ userId: p.userId, amount: p.amount, currency: p.currency, reference: `payment:${p.id}` }));
    await this.pool.query("update payments set status = 'refunded', updated_at = now() where id = $1", [p.id]);
    return { refunded: true, paymentId: p.id };
  }
}

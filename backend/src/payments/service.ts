import { topUp, type LedgerCurrency } from '@linktuno/core';
import type { Pool } from 'pg';
import type { PgLedgerRepo } from '../stores/pg-ledger-repo';
import type { PaymentEvent, PaymentProvider } from './provider';

export interface Payment {
  id: string;
  userId: string;
  provider: string;
  providerRef: string | null;
  amount: number;
  currency: LedgerCurrency;
  status: 'created' | 'succeeded' | 'failed';
}

interface Row { id: string; user_id: string; provider: string; provider_ref: string | null; amount: string; currency: LedgerCurrency; status: Payment['status'] }
const toPayment = (r: Row): Payment => ({ id: r.id, userId: r.user_id, provider: r.provider, providerRef: r.provider_ref, amount: Number(r.amount), currency: r.currency, status: r.status });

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
  ) {}

  /** Creates the payment row, asks the provider for a checkout, and stores the provider's reference. */
  async startCheckout(userId: string, amountMinor: number): Promise<{ paymentId: string; checkoutUrl: string }> {
    const ins = await this.pool.query<Row>(
      "insert into payments (user_id, provider, amount, currency) values ($1,$2,$3,'INR') returning *",
      [userId, this.provider.name, amountMinor],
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

  async get(paymentId: string, userId?: string): Promise<Payment> {
    const r = await this.pool.query<Row>('select * from payments where id = $1', [paymentId]);
    const row = r.rows[0];
    if (!row || (userId && row.user_id !== userId)) throw new PaymentError('NOT_FOUND', 'Payment not found');
    return toPayment(row);
  }

  /**
   * Credits the wallet for a succeeded payment. Idempotent twice over: the ledger refuses a repeated `payment:<id>`
   * reference, and a payment that is already `succeeded` is returned untouched. The amount must match what we asked for.
   */
  async applyEvent(ev: PaymentEvent): Promise<Payment> {
    const p = await this.get(ev.paymentId);
    if (ev.status === 'failed') {
      if (p.status === 'created') await this.pool.query("update payments set status = 'failed', updated_at = now() where id = $1", [p.id]);
      return { ...p, status: p.status === 'created' ? 'failed' : p.status };
    }
    if (p.status === 'succeeded') return p;
    if (p.amount !== ev.amountMinor || p.currency !== ev.currency) {
      throw new PaymentError('MISMATCH', `Paid ${ev.amountMinor} ${ev.currency} but expected ${p.amount} ${p.currency}`);
    }
    if (p.providerRef && ev.providerRef !== p.providerRef) throw new PaymentError('MISMATCH', 'Provider reference does not match');
    await this.ledger.append(topUp({ userId: p.userId, amount: p.amount, currency: p.currency, reference: `payment:${p.id}` }));
    await this.pool.query("update payments set status = 'succeeded', updated_at = now() where id = $1", [p.id]);
    return { ...p, status: 'succeeded' };
  }
}

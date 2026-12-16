import { payout, publisherPayable, type LedgerCurrency, type LedgerRepo } from '@linktuno/core';
import type { Pool } from 'pg';
import { z } from 'zod';

/** Manual payouts: the publisher gives bank or PayPal details once; an operator pays them outside the app and records it here. */
export const PayoutDetailsInput = z.discriminatedUnion('method', [
  z.object({
    method: z.literal('bank'),
    accountHolder: z.string().trim().min(2).max(120),
    bankName: z.string().trim().min(2).max(120),
    accountNumber: z.string().trim().min(4).max(40),
    /** IFSC (India) or SWIFT/BIC and routing info for international accounts. */
    routingCode: z.string().trim().min(4).max(40),
    country: z.string().trim().min(2).max(60),
  }),
  z.object({
    method: z.literal('paypal'),
    paypalEmail: z.string().trim().email().max(200),
  }),
]);
export type PayoutDetails = z.infer<typeof PayoutDetailsInput>;

export interface Cipher {
  encrypt(plain: string): Promise<Buffer>;
  decrypt(blob: Buffer): Promise<string>;
}

export interface Payable {
  domain: string;
  currency: LedgerCurrency;
  /** Owed to the publisher, in minor units. */
  owed: number;
  details: PayoutDetails | null;
}

export class PayoutError extends Error {
  constructor(readonly code: 'ALREADY_SET' | 'NOT_FOUND' | 'BAD_AMOUNT' | 'NO_DETAILS', message: string) {
    super(message);
  }
}

export class PayoutService {
  constructor(
    private readonly pool: Pool,
    private readonly ledger: LedgerRepo,
    private readonly cipher: Cipher,
  ) {}

  async hasDetails(domain: string): Promise<boolean> {
    const r = await this.pool.query('select 1 from publisher_payout_details where domain = $1', [domain]);
    return (r.rowCount ?? 0) > 0;
  }

  /**
   * First submission only. A forwarded or leaked reply link must not be able to redirect a publisher's money,
   * so changing saved details is a support request (an operator edits it), never a self-service overwrite.
   */
  async saveFirst(domain: string, input: PayoutDetails): Promise<void> {
    const enc = await this.cipher.encrypt(JSON.stringify(input));
    const r = await this.pool.query(
      'insert into publisher_payout_details (domain, method, details_enc) values ($1,$2,$3) on conflict (domain) do nothing',
      [domain, input.method, enc],
    );
    if ((r.rowCount ?? 0) === 0) throw new PayoutError('ALREADY_SET', 'Payout details are already on file. Contact support to change them.');
  }

  /** Operator correction after verifying the request with the publisher. */
  async replace(domain: string, input: PayoutDetails): Promise<void> {
    const enc = await this.cipher.encrypt(JSON.stringify(input));
    await this.pool.query(
      `insert into publisher_payout_details (domain, method, details_enc) values ($1,$2,$3)
       on conflict (domain) do update set method = excluded.method, details_enc = excluded.details_enc, updated_at = now()`,
      [domain, input.method, enc],
    );
  }

  /** Publishers with money owed (payable balance > 0), with their decrypted payout details when on file. */
  async listPayables(): Promise<Payable[]> {
    const r = await this.pool.query<{ account: string; currency: LedgerCurrency; balance: string; details_enc: Buffer | null }>(
      `select b.account, b.currency, b.balance, d.details_enc
         from ledger_balances b
         left join publisher_payout_details d on d.domain = substring(b.account from 'publisher:(.*):payable')
        where b.account like 'publisher:%:payable' and b.balance > 0
        order by b.balance desc`,
    );
    const out: Payable[] = [];
    for (const row of r.rows) {
      const domain = /^publisher:(.*):payable$/.exec(row.account)?.[1] ?? '';
      let details: PayoutDetails | null = null;
      if (row.details_enc) {
        const parsed = PayoutDetailsInput.safeParse(JSON.parse(await this.cipher.decrypt(row.details_enc)));
        details = parsed.success ? parsed.data : null;
      }
      out.push({ domain, currency: row.currency, owed: Number(row.balance), details });
    }
    return out;
  }

  /** Records a payment the operator already made. `reference` (e.g. the bank or PayPal transaction id) makes a double submit a no-op. */
  async markPaid(a: { domain: string; amount: number; reference: string }): Promise<{ applied: boolean }> {
    const r = await this.pool.query<{ balance: string; currency: LedgerCurrency }>('select balance, currency from ledger_balances where account = $1', [publisherPayable(a.domain)]);
    const row = r.rows[0];
    if (!row) throw new PayoutError('NOT_FOUND', 'No balance for this publisher.');
    if (!Number.isInteger(a.amount) || a.amount <= 0 || a.amount > Number(row.balance)) {
      throw new PayoutError('BAD_AMOUNT', 'Amount must be more than 0 and no more than what is owed.');
    }
    if (!(await this.hasDetails(a.domain))) throw new PayoutError('NO_DETAILS', 'This publisher has not given payout details yet.');
    return this.ledger.append(payout({ publisherId: a.domain, amount: a.amount, currency: row.currency, reference: `${a.domain}:${a.reference}` }));
  }
}

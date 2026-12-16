import { payout, publisherPayable, type LedgerCurrency, type LedgerRepo } from '@linktuno/core';
import type { Pool } from 'pg';
import { z } from 'zod';

const optionalTaxId = (re: RegExp, label: string) =>
  z
    .string()
    .optional()
    .transform((v) => {
      const s = v?.trim().toUpperCase();
      return s && s.length > 0 ? s : undefined;
    })
    .refine((v) => v === undefined || re.test(v), `${label} format is invalid`);

const taxFields = {
  /** Indian PAN for TDS compliance (optional on submission, required for domestic TDS reporting). */
  pan: optionalTaxId(/^[A-Z]{5}[0-9]{4}[A-Z]$/, 'PAN'),
  /** Indian GSTIN (optional; for GST-registered publishers). */
  gstin: optionalTaxId(/^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/, 'GSTIN'),
};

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
    ...taxFields,
  }),
  z.object({
    method: z.literal('paypal'),
    paypalEmail: z.string().trim().email().max(200),
    ...taxFields,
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
  /** Total unpaid balance owed to the publisher, in minor units. */
  owed: number;
  /** Portion still inside the post-release cooling window, in minor units. */
  cooling: number;
  /** Portion eligible for payout right now (`owed - cooling`), in minor units. */
  eligible: number;
  /** Earliest ISO timestamp when currently cooling earnings unlock (null when none). */
  nextEligibleAt: string | null;
  details: PayoutDetails | null;
}

export class PayoutError extends Error {
  constructor(readonly code: 'ALREADY_SET' | 'NOT_FOUND' | 'BAD_AMOUNT' | 'NO_DETAILS' | 'IN_COOLING', message: string) {
    super(message);
  }
}

export class PayoutService {
  constructor(
    private readonly pool: Pool,
    private readonly ledger: LedgerRepo,
    private readonly cipher: Cipher,
    private readonly coolingDays = 7,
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

  private async coolingForAccount(account: string): Promise<{ cooling: number; nextEligibleAt: string | null }> {
    if (this.coolingDays <= 0) return { cooling: 0, nextEligibleAt: null };
    const r = await this.pool.query<{ cooling: string; earliest_release: Date | null }>(
      `select coalesce(sum(le.amount), 0) as cooling, min(lt.created_at) as earliest_release
         from ledger_entries le
         join ledger_transactions lt on lt.id = le.tx_id
        where le.account = $1
          and lt.kind = 'release'
          and le.amount > 0
          and lt.created_at > now() - ($2 * interval '1 day')
          and not exists (
            select 1 from ledger_transactions rf
             where rf.order_id = lt.order_id and rf.kind = 'refund_released'
          )`,
      [account, this.coolingDays],
    );
    const row = r.rows[0];
    const cooling = Number(row?.cooling ?? 0);
    const nextEligibleAt = row?.earliest_release
      ? new Date(new Date(row.earliest_release).getTime() + this.coolingDays * 86_400_000).toISOString()
      : null;
    return { cooling: Math.max(0, cooling), nextEligibleAt };
  }

  /** Publishers with money owed (payable balance > 0), with cooling breakdown and decrypted payout details. */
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
      const owed = Number(row.balance);
      const c = await this.coolingForAccount(row.account);
      const cooling = Math.min(owed, c.cooling);
      const eligible = Math.max(0, owed - cooling);
      let details: PayoutDetails | null = null;
      if (row.details_enc) {
        const parsed = PayoutDetailsInput.safeParse(JSON.parse(await this.cipher.decrypt(row.details_enc)));
        details = parsed.success ? parsed.data : null;
      }
      out.push({ domain, currency: row.currency, owed, cooling, eligible, nextEligibleAt: cooling > 0 ? c.nextEligibleAt : null, details });
    }
    return out;
  }

  /** Records a payment the operator already made. `reference` (e.g. bank/PayPal UTR) makes double-submit a no-op. */
  async markPaid(a: { domain: string; amount: number; reference: string }): Promise<{ applied: boolean }> {
    const account = publisherPayable(a.domain);
    const r = await this.pool.query<{ balance: string; currency: LedgerCurrency }>('select balance, currency from ledger_balances where account = $1', [account]);
    const row = r.rows[0];
    if (!row) throw new PayoutError('NOT_FOUND', 'No balance for this publisher.');
    const owed = Number(row.balance);
    if (!Number.isInteger(a.amount) || a.amount <= 0 || a.amount > owed) {
      throw new PayoutError('BAD_AMOUNT', 'Amount must be more than 0 and no more than what is owed.');
    }
    const { cooling } = await this.coolingForAccount(account);
    const eligible = Math.max(0, owed - Math.min(owed, cooling));
    if (a.amount > eligible) {
      throw new PayoutError('IN_COOLING', `Only ${eligible} minor units are past the ${this.coolingDays}-day payout cooling window.`);
    }
    if (!(await this.hasDetails(a.domain))) throw new PayoutError('NO_DETAILS', 'This publisher has not given payout details yet.');
    return this.ledger.append(payout({ publisherId: a.domain, amount: a.amount, currency: row.currency, reference: `${a.domain}:${a.reference}` }));
  }
}

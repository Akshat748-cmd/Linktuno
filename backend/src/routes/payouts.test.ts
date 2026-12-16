import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { replySig } from '../orders/outreach';
import { postgresAvailable, setup } from '../testing/harness';
import { addReadyUser, siteFetcher, type Site } from '../testing/ready';

const BANK = { method: 'bank', accountHolder: 'Pub Media Pvt Ltd', bankName: 'Example Bank', accountNumber: '123456789012', routingCode: 'EXMP0001234', country: 'India' };

describe.skipIf(!postgresAvailable())('manual publisher payouts (Postgres)', () => {
  async function world() {
    const site: Site = { tokens: {} };
    const h = await setup('postgres', { fetcher: siteFetcher(site), config: { OPERATOR_EMAILS: 'ops@example.com' } });
    const r = await addReadyUser(h, site, `cust-${randomUUID().slice(0, 6)}@example.com`);
    const ops = await h.signup('ops@example.com');
    await h.verifyEmail(ops, 'ops@example.com');
    const res = await r.user.post('/api/orders', { analysisId: r.analysisId, targetIds: [r.contactIds[0]], kind: 'paid', targetUrl: 'https://mysite.com/landing' });
    const orderId = (res.json() as { orders: { id: string }[] }).orders[0]!.id;
    return { h, r, ops, orderId, sig: replySig(h.config.HASH_SECRET, orderId) };
  }

  it('publisher saves details once from the signed link; they are encrypted; operator pays and a repeat is a no-op', async () => {
    const w = await world();
    const pool = w.h.db!.pool;
    const pub = w.h.newClient();

    expect((await pub.post(`/api/outreach/payout/${w.orderId}/${'0'.repeat(32)}`, BANK)).statusCode).toBe(404);
    expect((await pub.post(`/api/outreach/payout/${w.orderId}/${w.sig}`, { method: 'bank', accountHolder: 'x' })).statusCode).toBe(400);
    const card0 = (await pub.get(`/api/outreach/reply/${w.orderId}/${w.sig}`)).json() as { domain: string; payoutOnFile: boolean };
    expect(card0.payoutOnFile).toBe(false);
    expect((await pub.post(`/api/outreach/payout/${w.orderId}/${w.sig}`, BANK)).statusCode).toBe(200);
    // A leaked link cannot redirect the money: the second submit is refused.
    expect((await pub.post(`/api/outreach/payout/${w.orderId}/${w.sig}`, { ...BANK, accountNumber: '999999999999' })).statusCode).toBe(409);
    expect(((await pub.get(`/api/outreach/reply/${w.orderId}/${w.sig}`)).json() as { payoutOnFile: boolean }).payoutOnFile).toBe(true);

    const raw = await pool.query('select details_enc from publisher_payout_details where domain = $1', [card0.domain]);
    expect((raw.rows[0] as { details_enc: Buffer }).details_enc.includes('123456789012')).toBe(false);

    // The publisher is owed money (as after a released order).
    await pool.query("insert into ledger_balances (account, currency, balance) values ($1,'INR',500000)", [`publisher:${card0.domain}:payable`]);
    expect((await w.r.user.get('/api/operator/payouts')).statusCode).toBe(403);
    const list = (await w.ops.get('/api/operator/payouts')).json() as { payables: { domain: string; owed: number; details: { method: string; accountNumber: string } | null }[] };
    expect(list.payables.find((p) => p.domain === card0.domain)).toMatchObject({ owed: 500_000, details: { method: 'bank', accountNumber: '123456789012' } });

    const pay = (amount: number, reference: string) => w.ops.post('/api/operator/payouts/paid', { domain: card0.domain, amount, reference });
    expect((await pay(600_000, 'UTR-1')).statusCode).toBe(400); // more than owed
    expect((await pay(200_000, 'UTR-1')).json()).toMatchObject({ ok: true, applied: true });
    expect((await pay(200_000, 'UTR-1')).json()).toMatchObject({ ok: true, applied: false }); // double click
    const after = (await w.ops.get('/api/operator/payouts')).json() as { payables: { domain: string; owed: number }[] };
    expect(after.payables.find((p) => p.domain === card0.domain)?.owed).toBe(300_000);
  });

  it('refuses to record a payout for a publisher with no details on file', async () => {
    const w = await world();
    await w.h.db!.pool.query("insert into ledger_balances (account, currency, balance) values ('publisher:nodetails.example:payable','INR',100000)");
    const r = await w.ops.post('/api/operator/payouts/paid', { domain: 'nodetails.example', amount: 1000, reference: 'UTR-9' });
    expect(r.statusCode).toBe(400);
    expect(r.json()).toMatchObject({ error: { code: 'NO_DETAILS' } });
  });
});

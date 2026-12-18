import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { replySig } from '../orders/outreach';
import { postgresAvailable, setup } from '../testing/harness';
import { addReadyUser, siteFetcher, type Site } from '../testing/ready';

const BANK = {
  method: 'bank',
  accountHolder: 'Pub Media Pvt Ltd',
  bankName: 'Example Bank',
  accountNumber: '123456789012',
  routingCode: 'EXMP0001234',
  country: 'India',
  pan: 'ABCDE1234F',
  gstin: '27ABCDE1234F1Z5',
};

describe.skipIf(!postgresAvailable())('manual publisher payouts (Postgres)', () => {
  async function world() {
    const site: Site = { tokens: {} };
    const base = siteFetcher(site);
    const fetcher: typeof base = async (url, o) => {
      if (url.startsWith('https://pub.example/')) {
        const body = '<html><body><a href="https://mysite.com/landing">landing</a></body></html>';
        return { status: 200, headers: { 'content-type': 'text/html' }, body: Buffer.from(body), text: () => body, finalUrl: url, redirects: 0 };
      }
      return base(url, o);
    };
    const h = await setup('postgres', { fetcher, config: { WALLET_DEMO_TOPUP: 'true', OPERATOR_EMAILS: 'ops@example.com' } });
    const r = await addReadyUser(h, site, `cust-${randomUUID().slice(0, 6)}@example.com`);
    const ops = await h.signup('ops@example.com');
    await h.verifyEmail(ops, 'ops@example.com');
    const res = await r.user.post('/api/orders', { analysisId: r.analysisId, targetIds: [r.contactIds[0]], kind: 'paid', targetUrl: 'https://mysite.com/landing' });
    const orderId = (res.json() as { orders: { id: string }[] }).orders[0]!.id;
    return { h, r, ops, orderId, sig: replySig(h.config.HASH_SECRET, orderId) };
  }

  it('publisher saves details once from the signed link after escrow is funded; they are encrypted; operator pays and a repeat is a no-op', async () => {
    const w = await world();
    const pool = w.h.db!.pool;
    const pub = w.h.newClient();

    expect((await pub.post(`/api/outreach/payout/${w.orderId}/${'0'.repeat(32)}`, BANK)).statusCode).toBe(404);
    expect((await pub.post(`/api/outreach/payout/${w.orderId}/${w.sig}`, { method: 'bank', accountHolder: 'x' })).statusCode).toBe(400);

    // Before escrow is funded (matched/contacted/quoted): payoutOnFile is null and posting bank details is rejected (409).
    const cardBeforeEscrow = (await pub.get(`/api/outreach/reply/${w.orderId}/${w.sig}`)).json() as { domain: string; payoutOnFile: boolean | null };
    expect(cardBeforeEscrow.payoutOnFile).toBeNull();
    const blockedBeforeEscrow = await pub.post(`/api/outreach/payout/${w.orderId}/${w.sig}`, BANK);
    expect(blockedBeforeEscrow.statusCode).toBe(409);
    expect(blockedBeforeEscrow.json()).toMatchObject({ error: { code: 'ESCROW_NOT_FUNDED' } });

    // Fund buyer wallet, quote, and approve so escrow is held.
    await w.r.user.post('/api/wallet/top-up', { amount: 500_000 });
    await w.ops.post(`/api/operator/orders/${w.orderId}/contacted`, {});
    await w.ops.post(`/api/operator/orders/${w.orderId}/quote`, { price: 100_000 });
    // Still blocked on quoted (not yet funded).
    expect(((await pub.get(`/api/outreach/reply/${w.orderId}/${w.sig}`)).json() as { payoutOnFile: boolean | null }).payoutOnFile).toBeNull();
    expect((await pub.post(`/api/outreach/payout/${w.orderId}/${w.sig}`, BANK)).statusCode).toBe(409);

    expect((await w.r.user.post(`/api/orders/${w.orderId}/approve`, {})).statusCode).toBe(200);

    const card0 = (await pub.get(`/api/outreach/reply/${w.orderId}/${w.sig}`)).json() as { domain: string; payoutOnFile: boolean | null };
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
    const list = (await w.ops.get('/api/operator/payouts')).json() as {
      payables: { domain: string; owed: number; cooling: number; eligible: number; details: { method: string; accountNumber: string; pan?: string; gstin?: string } | null }[];
    };
    expect(list.payables.find((p) => p.domain === card0.domain)).toMatchObject({
      owed: 500_000,
      cooling: 0,
      eligible: 500_000,
      details: { method: 'bank', accountNumber: '123456789012', pan: 'ABCDE1234F', gstin: '27ABCDE1234F1Z5' },
    });

    const pay = (amount: number, reference: string) => w.ops.post('/api/operator/payouts/paid', { domain: card0.domain, amount, reference });
    expect((await pay(600_000, 'UTR-1')).statusCode).toBe(400); // more than owed
    expect((await pay(200_000, 'UTR-1')).json()).toMatchObject({ ok: true, applied: true });
    expect((await pay(200_000, 'UTR-1')).json()).toMatchObject({ ok: true, applied: false }); // double click
    const after = (await w.ops.get('/api/operator/payouts')).json() as { payables: { domain: string; owed: number }[] };
    expect(after.payables.find((p) => p.domain === card0.domain)?.owed).toBe(300_000);
  });

  it('holds newly released publisher earnings inside the 7-day cooling window until aged past 7 days', async () => {
    const w = await world();
    const pool = w.h.db!.pool;
    const domain = (await w.h.newClient().get(`/api/outreach/reply/${w.orderId}/${w.sig}`)).json() as { domain: string };

    // Fund buyer, quote, approve, then collect payout details once escrow is held, then publish & verify.
    await w.r.user.post('/api/wallet/top-up', { amount: 500_000 });
    await w.ops.post(`/api/operator/orders/${w.orderId}/contacted`, {});
    await w.ops.post(`/api/operator/orders/${w.orderId}/quote`, { price: 100_000 });
    expect((await w.h.newClient().post(`/api/outreach/payout/${w.orderId}/${w.sig}`, BANK)).statusCode).toBe(409);
    await w.r.user.post(`/api/orders/${w.orderId}/approve`, {});
    expect((await w.h.newClient().post(`/api/outreach/payout/${w.orderId}/${w.sig}`, BANK)).statusCode).toBe(200);
    await w.ops.post(`/api/operator/orders/${w.orderId}/published`, { liveUrl: 'https://pub.example/post' });
    await w.ops.post(`/api/operator/orders/${w.orderId}/verify`, {});

    const duringCooling = (await w.ops.get('/api/operator/payouts')).json() as { payables: { domain: string; owed: number; cooling: number; eligible: number; nextEligibleAt: string | null }[] };
    const row = duringCooling.payables.find((p) => p.domain === domain.domain);
    expect(row).toMatchObject({ owed: 100_000, cooling: 100_000, eligible: 0 });
    expect(row?.nextEligibleAt).toBeTruthy();

    const blocked = await w.ops.post('/api/operator/payouts/paid', { domain: domain.domain, amount: 100_000, reference: 'UTR-COOL' });
    expect(blocked.statusCode).toBe(400);
    expect(blocked.json()).toMatchObject({ error: { code: 'IN_COOLING' } });

    // Age the release transaction past 7 days and verify payout succeeds.
    await pool.query("update ledger_transactions set created_at = now() - interval '8 days' where order_id = $1 and kind = 'release'", [w.orderId]);
    const matured = (await w.ops.get('/api/operator/payouts')).json() as { payables: { domain: string; owed: number; cooling: number; eligible: number }[] };
    expect(matured.payables.find((p) => p.domain === domain.domain)).toMatchObject({ owed: 100_000, cooling: 0, eligible: 100_000 });
    expect((await w.ops.post('/api/operator/payouts/paid', { domain: domain.domain, amount: 100_000, reference: 'UTR-MATURE' })).json()).toMatchObject({ ok: true, applied: true });
  });

  it('refuses to record a payout for a publisher with no details on file', async () => {
    const w = await world();
    await w.h.db!.pool.query("insert into ledger_balances (account, currency, balance) values ('publisher:nodetails.example:payable','INR',100000)");
    const r = await w.ops.post('/api/operator/payouts/paid', { domain: 'nodetails.example', amount: 1000, reference: 'UTR-9' });
    expect(r.statusCode).toBe(400);
    expect(r.json()).toMatchObject({ error: { code: 'NO_DETAILS' } });
  });
});

import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { postgresAvailable, setup } from '../testing/harness';
import { addReadyUser, siteFetcher, type Site } from '../testing/ready';

const WH = 'whsec_integration_secret';

describe.skipIf(!postgresAvailable())('wallet top-up via payment provider (Postgres)', () => {
  async function world(config: Record<string, string>) {
    const site: Site = { tokens: {} };
    const h = await setup('postgres', { fetcher: siteFetcher(site), config });
    const r = await addReadyUser(h, site, 'cust@example.com');
    return { h, r };
  }

  it('mock provider: checkout -> pay -> wallet credited once', async () => {
    const w = await world({ PAYMENT_PROVIDER: 'mock' });
    expect((await w.r.user.get('/api/wallet')).json()).toMatchObject({ checkout: true, available: 0 });
    expect((await w.r.user.post('/api/wallet/checkout', { amount: 50 })).statusCode).toBe(400);
    const co = (await w.r.user.post('/api/wallet/checkout', { amount: 100_000 })).json() as { paymentId: string; checkoutUrl: string };
    expect(co.checkoutUrl).toContain(`/pay/mock/${co.paymentId}`);
    expect((await w.r.user.get('/api/wallet')).json()).toMatchObject({ available: 0 });

    expect((await w.r.user.post(`/api/payments/${co.paymentId}/mock-complete`, {})).json()).toMatchObject({ status: 'succeeded' });
    await w.r.user.post(`/api/payments/${co.paymentId}/mock-complete`, {}); // double click
    expect((await w.r.user.get('/api/wallet')).json()).toMatchObject({ available: 100_000 });
    expect((await w.r.user.get(`/api/payments/${co.paymentId}`)).json()).toMatchObject({ status: 'succeeded', amount: 100_000 });
  });

  it('razorpay: only a correctly signed webhook with the right amount credits the wallet, and only once', async () => {
    const w = await world({ PAYMENT_PROVIDER: 'razorpay', RAZORPAY_KEY_ID: 'k', RAZORPAY_KEY_SECRET: 's', RAZORPAY_WEBHOOK_SECRET: WH });
    // We cannot reach Razorpay here, so create the payment row through the service path that does not need the network.
    const pool = w.h.db!.pool;
    const uid = ((await pool.query("select id from users where email = 'cust@example.com'")).rows[0] as { id: string }).id;
    const ins = await pool.query("insert into payments (user_id, provider, provider_ref, amount) values ($1,'razorpay','plink_9',70000) returning id", [uid]);
    const paymentId = (ins.rows[0] as { id: string }).id;
    const body = (amount: number) =>
      JSON.stringify({ event: 'payment_link.paid', payload: { payment_link: { entity: { id: 'plink_9', reference_id: paymentId, amount, amount_paid: amount, currency: 'INR' } } } });
    const post = (b: string, sig?: string) =>
      w.h.app.inject({ method: 'POST', url: '/api/webhooks/payments', headers: { 'content-type': 'application/json', ...(sig ? { 'x-razorpay-signature': sig } : {}) }, payload: b });
    const sig = (b: string) => createHmac('sha256', WH).update(b).digest('hex');

    expect((await post(body(70000))).statusCode).toBe(401); // unsigned
    expect((await post(body(70000), 'f'.repeat(64))).statusCode).toBe(401); // wrong signature
    expect((await post(body(1), sig(body(1)))).statusCode).toBe(409); // signed, but wrong amount
    expect((await w.r.user.get('/api/wallet')).json()).toMatchObject({ available: 0 });

    expect((await post(body(70000), sig(body(70000)))).statusCode).toBe(200);
    expect((await post(body(70000), sig(body(70000)))).statusCode).toBe(200); // provider retry
    expect((await w.r.user.get('/api/wallet')).json()).toMatchObject({ available: 70_000 });
    expect((await w.r.user.post(`/api/payments/${paymentId}/mock-complete`, {})).statusCode).toBe(404); // no mock route for real providers
  });
});

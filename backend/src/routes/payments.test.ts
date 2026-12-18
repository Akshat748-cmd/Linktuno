import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { PgLedgerRepo } from '../stores/pg-ledger-repo';
import { OrderError, OrderService } from '../orders/order-service';
import { PayPalProvider } from '../payments/paypal';
import { PaymentService } from '../payments/service';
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

  it('paypal: uses USD wallet currency ($10 default min), enforces capture ownership, and works end-to-end with USD orders', async () => {
    const w = await world({
      OPERATOR_EMAILS: 'ops@example.com',
      PAYMENT_PROVIDER: 'paypal',
      PAYPAL_MODE: 'sandbox',
      PAYPAL_CLIENT_ID: 'cid',
      PAYPAL_CLIENT_SECRET: 'sec',
      PAYPAL_WEBHOOK_ID: 'WH-PP',
    });
    expect((await w.r.user.get('/api/wallet')).json()).toMatchObject({ currency: 'USD', checkout: false, perOrderCheckout: true, available: 0, minTopUp: 1_000 });
    expect(
      (
        await w.h.app.inject({
          method: 'POST',
          url: '/api/webhooks/payments',
          headers: { 'content-type': 'application/json' },
          payload: JSON.stringify({ event_type: 'PAYMENT.CAPTURE.COMPLETED', resource: {} }),
        })
      ).statusCode,
    ).toBe(401);

    const pool = w.h.db!.pool;
    const uid = ((await pool.query("select id from users where email = 'cust@example.com'")).rows[0] as { id: string }).id;
    let captures = 0;
    const pp = new PayPalProvider({
      clientId: 'cid',
      clientSecret: 'sec',
      webhookId: 'WH-PP',
      fetchImpl: (async (url: string) => {
        if (url.endsWith('/v1/oauth2/token')) return new Response(JSON.stringify({ access_token: 't', expires_in: 3600 }), { status: 200 });
        if (url.endsWith('/v2/checkout/orders')) {
          return new Response(JSON.stringify({ id: 'ORD-PP-9', links: [{ rel: 'payer-action', href: 'https://www.sandbox.paypal.com/checkoutnow?token=ORD-PP-9' }] }), { status: 201 });
        }
        if (url.endsWith('/v2/checkout/orders/ORD-PP-9/capture')) {
          captures += 1;
          return new Response(
            JSON.stringify({ status: 'COMPLETED', purchase_units: [{ payments: { captures: [{ status: 'COMPLETED', amount: { currency_code: 'USD', value: '120.00' } }] } }] }),
            { status: 201 },
          );
        }
        throw new Error(`Unexpected URL: ${url}`);
      }) as unknown as typeof fetch,
    });
    const svc = new PaymentService(pool, new PgLedgerRepo(pool), pp, 'https://link.appicsoftwares.in', 'USD');
    const started = await svc.startCheckout(uid, 12_000);
    expect(started.checkoutUrl).toContain('ORD-PP-9');

    // Anonymous and another signed-in user cannot capture someone else's payment.
    expect((await w.h.newClient().post(`/api/payments/${started.paymentId}/capture`, {})).statusCode).toBe(401);
    const other = await w.h.signup('other@example.com');
    expect((await other.post(`/api/payments/${started.paymentId}/capture`, {})).statusCode).toBe(404);

    const first = await svc.capture(started.paymentId, uid);
    const second = await svc.capture(started.paymentId, uid);
    expect(first.status).toBe('succeeded');
    expect(second.status).toBe('succeeded');
    expect(captures).toBe(1);
    expect((await w.r.user.get('/api/wallet')).json()).toMatchObject({ currency: 'USD', available: 12_000 });

    // Place a USD paid order, quote it with $5 USD floor, and approve -> holds from USD wallet cleanly.
    const ops = await w.h.signup('ops@example.com');
    await w.h.verifyEmail(ops, 'ops@example.com');
    const placed = await w.r.user.post('/api/orders', {
      analysisId: w.r.analysisId,
      targetIds: [w.r.contactIds[0]],
      kind: 'paid',
      targetUrl: 'https://mysite.com/landing',
      budgets: { [w.r.contactIds[0]!]: 5_000 },
    });
    expect(placed.statusCode).toBe(201);
    const orderId = (placed.json() as { orders: Array<{ id: string; currency: string }> }).orders[0]!;
    expect(orderId.currency).toBe('USD');
    await ops.post(`/api/operator/orders/${orderId.id}/contacted`, {});
    const quoted = await ops.post(`/api/operator/orders/${orderId.id}/quote`, { price: 1_000 });
    // $10 publisher + $5 USD minimum fee = $15 (1500 cents)
    expect(quoted.json()).toMatchObject({ order: { status: 'quoted', currency: 'USD', publisherPrice: 1_000, fee: 500, total: 1_500 } });
    const approved = await w.r.user.post(`/api/orders/${orderId.id}/approve`, {});
    expect(approved.statusCode).toBe(200);
    expect((await w.r.user.get('/api/wallet')).json()).toMatchObject({ currency: 'USD', available: 10_500, held: 1_500 });
  });

  it('paypal per-order checkout: pays exact order total, auto-holds on capture, and auto-refunds back to PayPal on cancel', async () => {
    const w = await world({
      OPERATOR_EMAILS: 'ops@example.com',
      PAYMENT_PROVIDER: 'paypal',
      PAYPAL_MODE: 'sandbox',
      PAYPAL_CLIENT_ID: 'cid',
      PAYPAL_CLIENT_SECRET: 'sec',
      PAYPAL_WEBHOOK_ID: 'WH-PP',
    });
    const ops = await w.h.signup('ops@example.com');
    await w.h.verifyEmail(ops, 'ops@example.com');
    const pool = w.h.db!.pool;
    const uid = ((await pool.query("select id from users where email = 'cust@example.com'")).rows[0] as { id: string }).id;

    // Place a USD paid order ($10 publisher + $5 min fee = $15 = 1500 cents)
    const placed = await w.r.user.post('/api/orders', {
      analysisId: w.r.analysisId,
      targetIds: [w.r.contactIds[0]],
      kind: 'paid',
      targetUrl: 'https://mysite.com/landing',
      budgets: { [w.r.contactIds[0]!]: 5_000 },
    });
    expect(placed.statusCode).toBe(201);
    const orderId = (placed.json() as { orders: Array<{ id: string }> }).orders[0]!.id;

    // Cannot start per-order checkout before quoted, or for wrong/anonymous user
    expect((await w.h.newClient().post(`/api/orders/${orderId}/checkout`, {})).statusCode).toBe(401);
    const other = await w.h.signup('stranger@example.com');
    await w.h.verifyEmail(other, 'stranger@example.com');
    expect((await other.post(`/api/orders/${orderId}/checkout`, {})).statusCode).toBe(404);
    expect((await w.r.user.post(`/api/orders/${orderId}/checkout`, {})).statusCode).toBe(409);

    await ops.post(`/api/operator/orders/${orderId}/contacted`, {});
    await ops.post(`/api/operator/orders/${orderId}/quote`, { price: 1_000 });

    const refundRequests: Array<{ captureId: string; body: unknown }> = [];
    const pp = new PayPalProvider({
      clientId: 'cid',
      clientSecret: 'sec',
      webhookId: 'WH-PP',
      fetchImpl: (async (url: string, init: RequestInit = {}) => {
        if (url.endsWith('/v1/oauth2/token')) return new Response(JSON.stringify({ access_token: 't', expires_in: 3600 }), { status: 200 });
        if (url.endsWith('/v2/checkout/orders')) {
          return new Response(
            JSON.stringify({ id: 'ORD-DIRECT-1', links: [{ rel: 'payer-action', href: 'https://www.sandbox.paypal.com/checkoutnow?token=ORD-DIRECT-1' }] }),
            { status: 201 },
          );
        }
        if (url.endsWith('/v2/checkout/orders/ORD-DIRECT-1/capture')) {
          return new Response(
            JSON.stringify({
              status: 'COMPLETED',
              purchase_units: [{ payments: { captures: [{ id: 'CAP-DIRECT-1', status: 'COMPLETED', amount: { currency_code: 'USD', value: '15.00' } }] } }],
            }),
            { status: 201 },
          );
        }
        if (url.endsWith('/v2/payments/captures/CAP-DIRECT-1/refund')) {
          refundRequests.push({ captureId: 'CAP-DIRECT-1', body: JSON.parse(String(init.body)) });
          return new Response(JSON.stringify({ id: 'REF-DIRECT-1', status: 'COMPLETED' }), { status: 201 });
        }
        throw new Error(`Unexpected URL: ${url}`);
      }) as unknown as typeof fetch,
    });

    const ordersSvc = new OrderService(pool, {
      feeBps: w.h.config.FEE_BPS,
      minFee: w.h.config.MIN_FEE_MINOR,
      minFeeByCurrency: { INR: w.h.config.MIN_FEE_MINOR, USD: w.h.config.MIN_FEE_USD_MINOR },
      maxFeeByCurrency: {
        ...(w.h.config.MAX_FEE_INR_MINOR > 0 ? { INR: w.h.config.MAX_FEE_INR_MINOR } : {}),
        ...(w.h.config.MAX_FEE_USD_MINOR > 0 ? { USD: w.h.config.MAX_FEE_USD_MINOR } : {}),
      },
    });
    const svc = new PaymentService(pool, new PgLedgerRepo(pool), pp, 'https://link.appicsoftwares.in', 'USD', async (oid, u) => {
      try {
        await ordersSvc.approve(oid, u);
      } catch (e) {
        if (!(e instanceof OrderError && e.code === 'BAD_TRANSITION')) throw e;
      }
    });

    // Start direct order checkout & capture -> auto-approves into held, with available = 0
    const started = await svc.startOrderCheckout(uid, orderId, 1_500, 'Linktuno placement');
    expect(started.checkoutUrl).toContain('ORD-DIRECT-1');
    const captured = await svc.capture(started.paymentId, uid);
    expect(captured).toMatchObject({ status: 'succeeded', orderId, captureId: 'CAP-DIRECT-1' });
    expect((await ordersSvc.get(orderId, uid)).status).toBe('held');
    expect((await w.r.user.get('/api/wallet')).json()).toMatchObject({ currency: 'USD', available: 0, held: 1_500, checkout: false, perOrderCheckout: true });

    // Re-running capture is idempotent (no double charge / no BAD_TRANSITION failure)
    expect((await svc.capture(started.paymentId, uid)).status).toBe('succeeded');

    // Cancelling the held order releases hold and auto-refunds capture back to PayPal, returning both available & held to 0
    const cancelled = await ordersSvc.close(orderId, 'cancelled', 'customer', uid);
    expect(cancelled.status).toBe('cancelled');
    const refundRes = await svc.refundOrderPayment(orderId, 'Order cancelled');
    expect(refundRes).toEqual({ refunded: true, paymentId: started.paymentId });
    expect(refundRequests).toEqual([
      { captureId: 'CAP-DIRECT-1', body: { amount: { currency_code: 'USD', value: '15.00' }, note_to_payer: 'Order cancelled' } },
    ]);
    expect((await svc.get(started.paymentId, uid)).status).toBe('refunded');
    expect((await w.r.user.get('/api/wallet')).json()).toMatchObject({ currency: 'USD', available: 0, held: 0 });
    // Second refund call is a safe no-op
    expect(await svc.refundOrderPayment(orderId)).toEqual({ refunded: false });
  });

  it('GET /api/payments requires login and returns only the signed-in user payments with order details', async () => {
    const w = await world({ PAYMENT_PROVIDER: 'mock' });
    expect((await w.h.newClient().get('/api/payments')).statusCode).toBe(401);

    const co = (await w.r.user.post('/api/wallet/checkout', { amount: 100_000 })).json() as { paymentId: string };
    await w.r.user.post(`/api/payments/${co.paymentId}/mock-complete`, {});

    const other = await w.h.signup('other@example.com');
    const mine = (await w.r.user.get('/api/payments')).json() as { payments: Array<{ id: string; amount: number; status: string; createdAt: string }> };
    expect(mine.payments).toHaveLength(1);
    expect(mine.payments[0]).toMatchObject({ id: co.paymentId, amount: 100_000, status: 'succeeded' });
    expect(typeof mine.payments[0]?.createdAt).toBe('string');

    const theirs = (await other.get('/api/payments')).json() as { payments: unknown[] };
    expect(theirs.payments).toEqual([]);
  });
});

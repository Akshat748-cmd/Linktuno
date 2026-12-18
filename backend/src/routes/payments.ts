import type { ApiErrorBody } from '@linktuno/shared-types';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Auth } from '../auth/create-auth';
import { resolveMinTopUp, resolvePaymentCurrency, type Config } from '../config';
import { OrderError, type OrderService } from '../orders/order-service';
import { PaymentWebhookError } from '../payments/provider';
import { PaymentError, type PaymentService } from '../payments/service';
import { resolveSessionUser } from './auth';

const err = (code: string, message: string): ApiErrorBody => ({ error: { code, message } });

export interface PaymentRouteDeps {
  auth: Auth;
  config: Config;
  payments: PaymentService;
  orders?: OrderService;
}

export function registerPaymentRoutes(app: FastifyInstance, deps: PaymentRouteDeps): void {
  const { auth, config, payments, orders } = deps;

  app.post<{ Params: { id: string } }>('/api/orders/:id/checkout', async (req, reply) => {
    if (!orders) return reply.code(404).send(err('NOT_FOUND', 'Order checkout is unavailable.'));
    const u = await resolveSessionUser(req, auth);
    if (!u) return reply.code(401).send(err('UNAUTHORIZED', 'Please log in.'));
    if (!u.emailVerified) return reply.code(403).send(err('EMAIL_NOT_VERIFIED', 'Verify your email before paying for an order.'));
    const id = z.string().uuid().safeParse(req.params.id);
    if (!id.success) return reply.code(404).send(err('NOT_FOUND', 'Order not found.'));
    let order;
    try {
      order = await orders.get(id.data, u.id);
    } catch (e) {
      if (e instanceof OrderError && e.code === 'NOT_FOUND') return reply.code(404).send(err('NOT_FOUND', 'Order not found.'));
      throw e;
    }
    if (order.kind !== 'paid' || order.status !== 'quoted' || !order.total || order.total <= 0) {
      return reply.code(409).send(err('BAD_TRANSITION', 'Only quoted paid orders can be checked out directly.'));
    }
    if (order.currency !== resolvePaymentCurrency(config)) {
      return reply.code(409).send(err('CURRENCY_MISMATCH', 'Order currency does not match the active payment currency.'));
    }
    try {
      const r = await payments.startOrderCheckout(u.id, order.id, order.total, `Linktuno placement on ${order.domain}`);
      return reply.code(201).send(r);
    } catch (e) {
      req.log.error({ err: e, orderId: order.id }, 'order checkout failed');
      return reply.code(502).send(err('PAYMENT_PROVIDER', 'We could not start the payment. Please try again.'));
    }
  });

  app.post('/api/wallet/checkout', async (req, reply) => {
    const u = await resolveSessionUser(req, auth);
    if (!u) return reply.code(401).send(err('UNAUTHORIZED', 'Please log in.'));
    const body = z.object({ amount: z.number().int() }).safeParse(req.body);
    const minTopUp = resolveMinTopUp(config);
    if (!body.success || body.data.amount < minTopUp || body.data.amount > config.MAX_TOPUP_MINOR) {
      return reply.code(400).send(
        err('BAD_INPUT', `Amount must be between ${minTopUp / 100} and ${config.MAX_TOPUP_MINOR / 100} ${resolvePaymentCurrency(config)}.`),
      );
    }
    try {
      const r = await payments.startCheckout(u.id, body.data.amount);
      return reply.code(201).send(r);
    } catch (e) {
      req.log.error({ err: e }, 'checkout failed');
      return reply.code(502).send(err('PAYMENT_PROVIDER', 'We could not start the payment. Please try again.'));
    }
  });

  app.get('/api/payments', async (req, reply) => {
    const u = await resolveSessionUser(req, auth);
    if (!u) return reply.code(401).send(err('UNAUTHORIZED', 'Please log in.'));
    reply.header('cache-control', 'no-store');
    return { payments: await payments.listForUser(u.id) };
  });

  app.get<{ Params: { id: string } }>('/api/payments/:id', async (req, reply) => {
    const u = await resolveSessionUser(req, auth);
    if (!u) return reply.code(401).send(err('UNAUTHORIZED', 'Please log in.'));
    const id = z.string().uuid().safeParse(req.params.id);
    if (!id.success) return reply.code(404).send(err('NOT_FOUND', 'Payment not found.'));
    try {
      const p = await payments.get(id.data, u.id);
      return { id: p.id, status: p.status, amount: p.amount, currency: p.currency, provider: p.provider };
    } catch {
      return reply.code(404).send(err('NOT_FOUND', 'Payment not found.'));
    }
  });

  // Dev-only checkout page's "pay" button. The real providers can only complete through capture or signed webhook.
  app.post<{ Params: { id: string } }>('/api/payments/:id/capture', async (req, reply) => {
    const u = await resolveSessionUser(req, auth);
    if (!u) return reply.code(401).send(err('UNAUTHORIZED', 'Please log in.'));
    const id = z.string().uuid().safeParse(req.params.id);
    if (!id.success) return reply.code(404).send(err('NOT_FOUND', 'Payment not found.'));
    try {
      const p = await payments.capture(id.data, u.id);
      return { id: p.id, status: p.status, amount: p.amount, currency: p.currency, provider: p.provider };
    } catch (e) {
      if (e instanceof PaymentError) {
        return reply.code(e.code === 'NOT_FOUND' ? 404 : 409).send(err(e.code, e.message));
      }
      req.log.error({ err: e }, 'payment capture failed');
      return reply.code(502).send(err('PAYMENT_PROVIDER', 'Could not confirm the payment. Please try again.'));
    }
  });

  if (payments.provider.name === 'mock') {
    app.post<{ Params: { id: string } }>('/api/payments/:id/mock-complete', async (req, reply) => {
      const u = await resolveSessionUser(req, auth);
      if (!u) return reply.code(401).send(err('UNAUTHORIZED', 'Please log in.'));
      const id = z.string().uuid().safeParse(req.params.id);
      if (!id.success) return reply.code(404).send(err('NOT_FOUND', 'Payment not found.'));
      try {
        const p = await payments.get(id.data, u.id);
        const done = await payments.applyEvent({ paymentId: p.id, providerRef: p.providerRef ?? '', status: 'succeeded', amountMinor: p.amount, currency: p.currency });
        return { status: done.status };
      } catch {
        return reply.code(404).send(err('NOT_FOUND', 'Payment not found.'));
      }
    });
  }

  // Provider -> us. Signature is checked over the exact bytes; money moves only here.
  void app.register(async (scope) => {
    scope.addContentTypeParser('application/json', { parseAs: 'buffer' }, (_req, body, done) => done(null, body));
    scope.post('/api/webhooks/payments', async (req, reply) => {
      try {
        const ev = await payments.provider.parseWebhook(req.body as Buffer, req.headers);
        if (!ev) return { ok: true, ignored: true };
        const p = await payments.applyEvent(ev);
        return { ok: true, status: p.status };
      } catch (e) {
        if (e instanceof PaymentWebhookError) return reply.code(e.code === 'BAD_SIGNATURE' ? 401 : 400).send(err(e.code, e.message));
        if (e instanceof PaymentError) {
          req.log.error({ err: e }, 'payment webhook rejected');
          return reply.code(e.code === 'NOT_FOUND' ? 404 : 409).send(err(e.code, e.message));
        }
        throw e;
      }
    });
  });
}

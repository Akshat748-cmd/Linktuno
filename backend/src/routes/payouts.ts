import type { ApiErrorBody } from '@linktuno/shared-types';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { Auth } from '../auth/create-auth';
import type { Config } from '../config';
import { PayoutDetailsInput, PayoutError, type PayoutService } from '../payouts/service';
import { resolveSessionUser } from './auth';

const err = (code: string, message: string): ApiErrorBody => ({ error: { code, message } });
const Paid = z.object({ domain: z.string().min(3).max(253), amount: z.number().int().positive(), reference: z.string().trim().min(3).max(120) });
const Replace = z.object({ domain: z.string().min(3).max(253), details: PayoutDetailsInput });

/** Operator-only manual payout screen: who is owed what, where to send it, and recording that it was sent. */
export function registerPayoutRoutes(app: FastifyInstance, deps: { auth: Auth; config: Config; payouts: PayoutService }): void {
  const { auth, config, payouts } = deps;
  const needOperator = async (req: FastifyRequest, reply: FastifyReply): Promise<boolean> => {
    const u = await resolveSessionUser(req, auth);
    if (!u) {
      void reply.code(401).send(err('UNAUTHORIZED', 'Please log in.'));
      return false;
    }
    if (!u.emailVerified || !config.OPERATOR_EMAILS.includes(u.email.toLowerCase())) {
      void reply.code(403).send(err('FORBIDDEN', 'Operator access only.'));
      return false;
    }
    return true;
  };

  app.get('/api/operator/payouts', async (req, reply) => {
    if (!(await needOperator(req, reply))) return;
    reply.header('cache-control', 'no-store');
    return { payables: await payouts.listPayables() };
  });

  app.post('/api/operator/payouts/paid', async (req, reply) => {
    if (!(await needOperator(req, reply))) return;
    const p = Paid.safeParse(req.body);
    if (!p.success) return reply.code(400).send(err('BAD_INPUT', p.error.issues[0]?.message ?? 'Invalid payout.'));
    try {
      return { ok: true, ...(await payouts.markPaid(p.data)) };
    } catch (e) {
      if (e instanceof PayoutError) {
        return reply.code(e.code === 'NOT_FOUND' ? 404 : 400).send(err(e.code, e.message));
      }
      throw e;
    }
  });

  app.post('/api/operator/payouts/details', async (req, reply) => {
    if (!(await needOperator(req, reply))) return;
    const p = Replace.safeParse(req.body);
    if (!p.success) return reply.code(400).send(err('BAD_INPUT', p.error.issues[0]?.message ?? 'Invalid details.'));
    await payouts.replace(p.data.domain, p.data.details);
    return { ok: true };
  });
}

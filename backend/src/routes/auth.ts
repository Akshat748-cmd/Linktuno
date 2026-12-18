import type { CaptchaProvider } from '@linktuno/providers';
import type { ApiErrorBody, SessionResponse, UserView } from '@linktuno/shared-types';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { Auth } from '../auth/create-auth';
import type { Config } from '../config';
import type { Limiter } from '../infra/limiter';

export interface SessionUser {
  id: string;
  email: string;
  emailVerified: boolean;
}

export function toHeaders(raw: FastifyRequest['headers']): Headers {
  const h = new Headers();
  for (const [k, v] of Object.entries(raw)) {
    if (v === undefined) continue;
    if (Array.isArray(v)) for (const item of v) h.append(k, item);
    else h.set(k, v);
  }
  return h;
}

export async function resolveSessionUser(req: FastifyRequest, auth: Auth): Promise<SessionUser | null> {
  if (!req.headers.cookie) return null;
  const session = await auth.api.getSession({ headers: toHeaders(req.headers) });
  if (!session) return null;
  return { id: session.user.id, email: session.user.email, emailVerified: Boolean(session.user.emailVerified) };
}

export function toUserView(u: SessionUser, operatorEmails?: readonly string[]): UserView {
  const isOperator = Boolean(u.emailVerified && operatorEmails?.includes(u.email.toLowerCase()));
  return { id: u.id, email: u.email, emailVerified: u.emailVerified, ...(isOperator ? { isOperator: true } : {}) };
}

function err(code: string, message: string): ApiErrorBody {
  return { error: { code, message } };
}

/** Friendly, stable error contract on top of the library's own codes. */
const ERROR_MAP: Record<string, { status?: number; code: string; message: string }> = {
  USER_ALREADY_EXISTS: { status: 409, code: 'EMAIL_TAKEN', message: 'An account with this email already exists. Try logging in.' },
  USER_ALREADY_EXISTS_USE_ANOTHER_EMAIL: { status: 409, code: 'EMAIL_TAKEN', message: 'An account with this email already exists. Try logging in.' },
  INVALID_EMAIL_OR_PASSWORD: { status: 401, code: 'INVALID_CREDENTIALS', message: 'Invalid email or password.' },
  INVALID_PASSWORD: { status: 401, code: 'INVALID_CREDENTIALS', message: 'Invalid email or password.' },
  PASSWORD_TOO_SHORT: { status: 400, code: 'BAD_REQUEST', message: 'Password must be at least 8 characters.' },
  PASSWORD_TOO_LONG: { status: 400, code: 'BAD_REQUEST', message: 'Password is too long.' },
  INVALID_EMAIL: { status: 400, code: 'BAD_REQUEST', message: 'Enter a valid email address.' },
  INVALID_TOKEN: { status: 400, code: 'INVALID_TOKEN', message: 'This link is invalid or has expired. Request a new one.' },
};

interface PerEmailRule {
  max: number;
  windowSec: number;
}

/** Spec: login limit 10 attempts / 15 min per IP + email. Applied before the library sees the request. */
function perEmailRule(path: string, loginMax: number): PerEmailRule | null {
  if (path === '/api/auth/sign-in/email') return { max: loginMax, windowSec: 15 * 60 };
  if (path === '/api/auth/request-password-reset') return { max: 5, windowSec: 15 * 60 };
  if (path === '/api/auth/sign-up/email') return { max: 10, windowSec: 15 * 60 };
  return null;
}

export interface AuthRouteDeps {
  auth: Auth;
  config: Config;
  limiter: Limiter;
  captcha: CaptchaProvider;
}

export function registerAuthRoutes(app: FastifyInstance, { auth, config, limiter, captcha }: AuthRouteDeps): void {
  app.get('/api/auth/me', async (req, reply) => {
    reply.header('cache-control', 'no-store');
    const user = await resolveSessionUser(req, auth);
    const res: SessionResponse = { user: user ? toUserView(user, config.OPERATOR_EMAILS) : null };
    return res;
  });

  app.get('/api/auth/providers', async () => ({
    google: Boolean(config.GOOGLE_CLIENT_ID && config.GOOGLE_CLIENT_SECRET),
    turnstileSiteKey: config.TURNSTILE_SECRET && config.TURNSTILE_SITE_KEY ? config.TURNSTILE_SITE_KEY : null,
  }));

  // Everything else under /api/auth/* is handled by better-auth.
  app.route({
    method: ['GET', 'POST'],
    url: '/api/auth/*',
    handler: async (req, reply) => {
      const path = req.url.split('?')[0] ?? '';
      const rule = req.method === 'POST' ? perEmailRule(path, config.LOGIN_ATTEMPTS_PER_15_MIN) : null;
      if (rule) {
        const email = (req.body as { email?: unknown } | undefined)?.email;
        const key = `auth:${path}:${req.ip}:${typeof email === 'string' ? email.trim().toLowerCase() : ''}`;
        const r = await limiter.hit(key, rule.max, rule.windowSec);
        if (!r.allowed) {
          reply.header('retry-after', String(r.retryAfterSec));
          return reply.code(429).send(err('RATE_LIMITED', 'Too many attempts. Please wait a few minutes and try again.'));
        }
      }
      if (req.method === 'POST' && path === '/api/auth/sign-up/email') {
        const rawBody = req.body && typeof req.body === 'object' ? (req.body as Record<string, unknown>) : {};
        const captchaToken = typeof rawBody.captchaToken === 'string' ? rawBody.captchaToken : undefined;
        const human = await captcha.verify(captchaToken, req.ip);
        if (!human) return reply.code(403).send(err('CAPTCHA_FAILED', 'Please complete the verification and try again.'));
        if ('captchaToken' in rawBody) {
          const rest = { ...rawBody };
          delete rest.captchaToken;
          return forwardToAuth(auth, config, req, reply, rest);
        }
      }
      return forwardToAuth(auth, config, req, reply);
    },
  });
}

async function forwardToAuth(auth: Auth, config: Config, req: FastifyRequest, reply: FastifyReply, overrideBody?: unknown) {
  const headers = toHeaders(req.headers);
  // The library derives URLs/origin from the request; present it under the public origin.
  const url = new URL(req.url, config.PUBLIC_URL);
  const hasBody = req.method !== 'GET' && req.method !== 'HEAD';
  if (hasBody) headers.set('content-type', 'application/json');
  const payload = overrideBody !== undefined ? overrideBody : (req.body ?? {});
  const request = new Request(url, {
    method: req.method,
    headers,
    ...(hasBody ? { body: JSON.stringify(payload) } : {}),
  });

  let res: Response;
  try {
    res = await auth.handler(request);
  } catch (e) {
    req.log.error({ err: e, path: req.url }, 'auth handler failed');
    return reply.code(503).send(err('AUTH_UNAVAILABLE', 'Could not complete the request right now. Please try again shortly.'));
  }

  const cookies = res.headers.getSetCookie();
  if (cookies.length > 0) reply.header('set-cookie', cookies);
  const location = res.headers.get('location');
  if (location) reply.header('location', location);
  reply.header('cache-control', 'no-store');

  if (res.status >= 300 && res.status < 400) return reply.code(res.status).send();

  const text = await res.text();
  if (res.status >= 400) {
    let code = 'ERROR';
    let message = 'Something went wrong.';
    try {
      const parsed = JSON.parse(text) as { code?: string; message?: string };
      code = parsed.code ?? code;
      message = parsed.message ?? message;
    } catch {
      /* non-JSON */
    }
    const mapped = ERROR_MAP[code];
    if (mapped) return reply.code(mapped.status ?? res.status).send(err(mapped.code, mapped.message));
    return reply.code(res.status).send(err(code, message));
  }

  reply.code(res.status);
  const type = res.headers.get('content-type');
  if (type) reply.header('content-type', type);
  return reply.send(text);
}

import { createProviders } from '@linktuno/providers';
import { describe, expect, it } from 'vitest';
import { extractFirstUrl } from './infra/mailer';
import { hashPassword, verifyPassword } from './auth/password';
import { postgresAvailable, setup, testConfig, ORIGIN, type BackendKind } from './testing/harness';

const KINDS: BackendKind[] = postgresAvailable() ? ['memory', 'postgres'] : ['memory'];

function pathOf(url: string): string {
  const u = new URL(url);
  return `${u.pathname}${u.search}`;
}

describe('password hashing', () => {
  it('uses scrypt with embedded cost parameters and verifies correctly', async () => {
    const hash = await hashPassword('correct horse battery staple');
    expect(hash).toMatch(/^scrypt\$32768\$8\$1\$[0-9a-f]{32}\$[0-9a-f]{128}$/);
    expect(await verifyPassword({ hash, password: 'correct horse battery staple' })).toBe(true);
    expect(await verifyPassword({ hash, password: 'wrong' })).toBe(false);
    expect(await verifyPassword({ hash: 'garbage', password: 'x' })).toBe(false);
    expect(await hashPassword('same')).not.toBe(await hashPassword('same'));
  });
});

describe.each(KINDS)('auth [%s]', (kind) => {
  it('supports signup, duplicate rejection, login, session, logout', async () => {
    const h = await setup(kind);
    const c = h.newClient();

    expect((await c.get('/api/auth/me')).json()).toEqual({ user: null });
    expect((await c.post('/api/auth/sign-up/email', { email: 'not-email', password: 'password123', name: 'x' })).statusCode).toBe(400);
    expect((await c.post('/api/auth/sign-up/email', { email: 'ok@example.com', password: 'short', name: 'x' })).statusCode).toBe(400);

    const signup = await c.post('/api/auth/sign-up/email', { email: 'Founder@Example.com', password: 'password123', name: 'Founder' });
    expect(signup.statusCode).toBe(200);
    expect(signup.json().user.email).toBe('founder@example.com');
    expect(c.hasCookies()).toBe(true);
    // Session cookie is HttpOnly + SameSite=Lax
    const setCookie = ([] as string[]).concat(signup.headers['set-cookie'] ?? []).join(' ');
    expect(setCookie).toMatch(/HttpOnly/i);
    expect(setCookie).toMatch(/SameSite=Lax/i);

    const dup = await h.newClient().post('/api/auth/sign-up/email', { email: 'founder@example.com', password: 'password123', name: 'F' });
    expect(dup.statusCode).toBe(409);
    expect(dup.json().error.code).toBe('EMAIL_TAKEN');

    const me = (await c.get('/api/auth/me')).json();
    expect(me.user).toMatchObject({ email: 'founder@example.com', emailVerified: false });

    const bad = await h.newClient().post('/api/auth/sign-in/email', { email: 'founder@example.com', password: 'wrong-password' });
    expect(bad.statusCode).toBe(401);
    expect(bad.json().error.code).toBe('INVALID_CREDENTIALS');
    // Unknown user gets the same answer (no account enumeration on login).
    const unknown = await h.newClient().post('/api/auth/sign-in/email', { email: 'nobody@example.com', password: 'password123' });
    expect(unknown.statusCode).toBe(401);
    expect(unknown.json().error.code).toBe('INVALID_CREDENTIALS');

    expect((await c.post('/api/auth/sign-out', {})).statusCode).toBe(200);
    expect((await c.get('/api/auth/me')).json()).toEqual({ user: null });

    const login = await c.post('/api/auth/sign-in/email', { email: 'founder@example.com', password: 'password123' });
    expect(login.statusCode).toBe(200);
    expect((await c.get('/api/auth/me')).json().user.email).toBe('founder@example.com');
  });

  it('rejects cross-site state-changing requests (CSRF)', async () => {
    const h = await setup(kind);
    const u = await h.signup('csrf@example.com');
    const { analysisId, claimToken } = await h.create(h.newClient(), 'mysite.com');

    // Same cookie, hostile Origin.
    const evil = await u.request('POST', `/api/analyses/${analysisId}/claim`, {
      payload: { claimToken },
      headers: { origin: 'https://evil.example' },
    });
    expect(evil.statusCode).toBe(403);
    expect(evil.json().error.code).toBe('BAD_ORIGIN');

    // Cookie but no Origin header at all.
    const noOrigin = await u.request('POST', `/api/analyses/${analysisId}/claim`, { payload: { claimToken }, noOrigin: true });
    expect(noOrigin.statusCode).toBe(403);

    // Library-level check for its own endpoints.
    const authEvil = await u.request('POST', '/api/auth/sign-out', { payload: {}, headers: { origin: 'https://evil.example' } });
    expect(authEvil.statusCode).toBe(403);
    expect((await u.get('/api/auth/me')).json().user).not.toBeNull();
  });

  it('sends a verification email on signup and verifies the address from the link', async () => {
    const h = await setup(kind);
    const c = await h.signup('verify@example.com');
    const mail = h.mailer.last();
    expect(mail?.to).toBe('verify@example.com');
    expect(mail?.subject).toMatch(/Confirm your email/);
    const link = extractFirstUrl(mail?.text ?? '');
    expect(link).toContain('/api/auth/verify-email');

    expect((await c.get('/api/auth/me')).json().user.emailVerified).toBe(false);
    const verify = await c.get(pathOf(link as string));
    expect([200, 302]).toContain(verify.statusCode);
    expect((await c.get('/api/auth/me')).json().user.emailVerified).toBe(true);

    // A tampered token is rejected.
    const tampered = await h.newClient().get(pathOf((link as string).replace(/token=[^&]+/, 'token=nope')));
    expect(tampered.statusCode).toBeGreaterThanOrEqual(300);
  });

  it('resend-verification sends the user back to the page they were on, not the home page', async () => {
    const h = await setup(kind);
    const c = await h.signup('back@example.com');
    const target = '/analyse/abc-123/review';
    expect((await c.post('/api/auth/send-verification-email', { email: 'back@example.com', callbackURL: target })).statusCode).toBe(200);
    const link = extractFirstUrl(h.mailer.last()?.text ?? '') as string;
    const verify = await c.get(pathOf(link));
    expect(verify.statusCode).toBe(302);
    expect(String(verify.headers['location'])).toContain(target);
    expect((await c.get('/api/auth/me')).json().user.emailVerified).toBe(true);
  });

  it('resets a password via emailed link, revokes old sessions, and the link is single-use', async () => {
    const h = await setup(kind);
    const old = await h.signup('reset@example.com', 'old-password-1');
    const requester = h.newClient();

    // Unknown email: same response, no mail (no account enumeration).
    const before = h.mailer.outbox.length;
    expect((await requester.post('/api/auth/request-password-reset', { email: 'ghost@example.com', redirectTo: '/reset-password' })).statusCode).toBe(200);
    expect(h.mailer.outbox.length).toBe(before);

    expect((await requester.post('/api/auth/request-password-reset', { email: 'reset@example.com', redirectTo: '/reset-password' })).statusCode).toBe(200);
    const mail = h.mailer.last();
    expect(mail?.subject).toMatch(/Reset your Linktuno password/);
    const link = extractFirstUrl(mail?.text ?? '') as string;
    const token = new URL(link).pathname.split('/').pop() as string;
    expect(token.length).toBeGreaterThan(10);

    expect((await requester.post('/api/auth/reset-password', { newPassword: 'short', token })).statusCode).toBe(400);
    expect((await requester.post('/api/auth/reset-password', { newPassword: 'brand-new-password', token })).statusCode).toBe(200);
    expect((await requester.post('/api/auth/reset-password', { newPassword: 'another-password-9', token })).statusCode).toBeGreaterThanOrEqual(400);

    // Old session was revoked; old password no longer works; new one does.
    expect((await old.get('/api/auth/me')).json()).toEqual({ user: null });
    expect((await h.newClient().post('/api/auth/sign-in/email', { email: 'reset@example.com', password: 'old-password-1' })).statusCode).toBe(401);
    expect((await h.newClient().post('/api/auth/sign-in/email', { email: 'reset@example.com', password: 'brand-new-password' })).statusCode).toBe(200);
  });

  it('limits login attempts per IP + email (10 / 15 min) without locking out other emails', async () => {
    const h = await setup(kind, { config: { LOGIN_ATTEMPTS_PER_15_MIN: '3' } });
    await h.signup('target@example.com');
    const attacker = h.newClient();
    for (let i = 0; i < 3; i++) {
      expect((await attacker.post('/api/auth/sign-in/email', { email: 'target@example.com', password: `guess-${i}-xx` })).statusCode).toBe(401);
    }
    const blocked = await attacker.post('/api/auth/sign-in/email', { email: 'target@example.com', password: 'password123' });
    expect(blocked.statusCode).toBe(429);
    expect(blocked.json().error.code).toBe('RATE_LIMITED');
    expect(Number(blocked.headers['retry-after'])).toBeGreaterThan(0);
    // Same IP, different email: not affected.
    expect((await attacker.post('/api/auth/sign-in/email', { email: 'other@example.com', password: 'whatever-1' })).statusCode).toBe(401);
  });

  it('Google sign-in and Turnstile site key are only advertised when configured', async () => {
    const off = await setup(kind);
    expect((await off.newClient().get('/api/auth/providers')).json()).toEqual({ google: false, turnstileSiteKey: null });
    const partial = await setup(kind, { config: { TURNSTILE_SECRET: 'sec' } });
    expect((await partial.newClient().get('/api/auth/providers')).json()).toEqual({ google: false, turnstileSiteKey: null });
    const on = await setup(kind, {
      config: { GOOGLE_CLIENT_ID: 'id', GOOGLE_CLIENT_SECRET: 'secret', TURNSTILE_SECRET: 'sec', TURNSTILE_SITE_KEY: 'site-123' },
    });
    expect((await on.newClient().get('/api/auth/providers')).json()).toEqual({ google: true, turnstileSiteKey: 'site-123' });
    expect(ORIGIN).toBe('http://localhost:3000');
  });

  it('requires Turnstile verification on signup and anonymous analysis when captcha rejects missing/bad tokens', async () => {
    const baseProviders = createProviders(testConfig());
    const h = await setup(kind, {
      deps: {
        providers: {
          ...baseProviders,
          captcha: { verify: async (token) => token === 'good-token' },
        },
      },
    });
    const c = h.newClient();

    const noTokSignup = await c.post('/api/auth/sign-up/email', { email: 'bot@example.com', password: 'password123', name: 'Bot' });
    expect(noTokSignup.statusCode).toBe(403);
    expect(noTokSignup.json().error.code).toBe('CAPTCHA_FAILED');

    const badTokSignup = await c.post('/api/auth/sign-up/email', { email: 'bot@example.com', password: 'password123', name: 'Bot', captchaToken: 'bad-token' });
    expect(badTokSignup.statusCode).toBe(403);
    expect(badTokSignup.json().error.code).toBe('CAPTCHA_FAILED');

    const goodTokSignup = await c.post('/api/auth/sign-up/email', { email: 'human@example.com', password: 'password123', name: 'Human', captchaToken: 'good-token' });
    expect(goodTokSignup.statusCode).toBe(200);
    expect(goodTokSignup.json().user.email).toBe('human@example.com');

    const anonNoTok = await h.newClient().post('/api/analyses', { url: 'example.com' });
    expect(anonNoTok.statusCode).toBe(403);
    expect(anonNoTok.json().error.code).toBe('CAPTCHA_FAILED');

    const anonGoodTok = await h.newClient().post('/api/analyses', { url: 'example.com', captchaToken: 'good-token' });
    expect(anonGoodTok.statusCode).toBe(201);
  });

  it('signup still succeeds and logs in cleanly even when sending the verification email fails transiently', async () => {
    const failingMailer = {
      async send() {
        throw new Error('SMTP connection timed out');
      },
    };
    const h = await setup(kind, { deps: { mailer: failingMailer } });
    const c = h.newClient();
    const res = await c.post('/api/auth/sign-up/email', { email: 'resilient@example.com', password: 'password123', name: 'Resilient' });
    expect(res.statusCode).toBe(200);
    expect((await c.get('/api/auth/me')).json().user).toMatchObject({ email: 'resilient@example.com', emailVerified: false });

    const c2 = h.newClient();
    const loginRes = await c2.post('/api/auth/sign-in/email', { email: 'resilient@example.com', password: 'password123' });
    expect(loginRes.statusCode).toBe(200);
  });
});

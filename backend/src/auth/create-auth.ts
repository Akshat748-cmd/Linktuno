import { schema, type Db } from '@linktuno/db';
import { betterAuth } from 'better-auth';
import { drizzleAdapter } from 'better-auth/adapters/drizzle';
import { memoryAdapter } from 'better-auth/adapters/memory';
import type { Config } from '../config';
import { renderResetPasswordEmail, renderVerifyEmail } from '../infra/email-templates';
import type { Mailer } from '../infra/mailer';
import { hashPassword, verifyPassword } from './password';

export interface CreateAuthDeps {
  config: Config;
  /** Postgres in real environments; omitted => in-memory adapter (dev/tests without a database). */
  db?: Db;
  mailer: Mailer;
  log?: { error: (o: unknown, m?: string) => void };
}

/**
 * Auth is delegated to better-auth (ADR-009): sessions, email verification, password reset,
 * Google OAuth, account linking, Origin/CSRF checks. We only configure policy and plug in our mailer.
 */
export function createAuth({ config, db, mailer, log }: CreateAuthDeps) {
  const isProd = config.NODE_ENV === 'production';
  const googleEnabled = Boolean(config.GOOGLE_CLIENT_ID && config.GOOGLE_CLIENT_SECRET);

  const database = db
    ? drizzleAdapter(db, {
        provider: 'pg',
        schema: {
          user: schema.users,
          session: schema.sessions,
          account: schema.accounts,
          verification: schema.verifications,
          rateLimit: schema.rateLimits,
        },
      })
    : memoryAdapter({ user: [], session: [], account: [], verification: [], rateLimit: [] });

  return betterAuth({
    appName: 'Linktuno',
    baseURL: config.PUBLIC_URL,
    basePath: '/api/auth',
    secret: config.AUTH_SECRET,
    // CSRF: state-changing auth requests must come from our own origin.
    trustedOrigins: [config.PUBLIC_URL],
    database,

    user: {
      additionalFields: {
        senderName: { type: 'string', required: false },
        senderAddress: { type: 'string', required: false },
        sendingSuspendedAt: { type: 'date', required: false, input: false },
      },
    },

    emailAndPassword: {
      enabled: true,
      minPasswordLength: 8,
      maxPasswordLength: 128,
      autoSignIn: true,
      // Browsing and analysing work unverified; sending is blocked until verified (enforced in the campaign phase).
      requireEmailVerification: false,
      revokeSessionsOnPasswordReset: true,
      resetPasswordTokenExpiresIn: 60 * 60,
      password: { hash: hashPassword, verify: verifyPassword },
      sendResetPassword: async ({ user, url }) => {
        const rendered = renderResetPasswordEmail({
          appName: config.PLATFORM_NAME,
          resetUrl: url,
          supportEmail: config.SUPPORT_EMAIL,
        });
        try {
          await mailer.send({ to: user.email, ...rendered });
        } catch (err) {
          log?.error({ err, email: user.email }, 'password reset email failed');
          throw err;
        }
      },
    },

    emailVerification: {
      sendOnSignUp: true,
      autoSignInAfterVerification: true,
      expiresIn: 24 * 60 * 60,
      sendVerificationEmail: async ({ user, url }) => {
        const rendered = renderVerifyEmail({
          appName: config.PLATFORM_NAME,
          verifyUrl: url,
          supportEmail: config.SUPPORT_EMAIL,
        });
        try {
          await mailer.send({ to: user.email, ...rendered });
        } catch (err) {
          // Do not abort signup if verification mail fails transiently; user can resend from the menu.
          log?.error({ err, email: user.email }, 'verification email failed');
        }
      },
    },

    ...(googleEnabled
      ? { socialProviders: { google: { clientId: config.GOOGLE_CLIENT_ID as string, clientSecret: config.GOOGLE_CLIENT_SECRET as string } } }
      : {}),

    account: {
      accountLinking: {
        enabled: true,
        trustedProviders: ['google'],
        // Stricter than the spec on purpose: Google is NOT implicitly linked onto an existing UNVERIFIED password
        // account (that is the pre-registration takeover). The owner must verify the email (or reset) first.
        requireLocalEmailVerified: true,
      },
    },

    session: { expiresIn: 60 * 60 * 24 * 7, updateAge: 60 * 60 * 24 },

    rateLimit: {
      enabled: config.NODE_ENV !== 'test',
      window: 60,
      max: 120,
      storage: db ? 'database' : 'memory',
      customRules: {
        '/sign-in/email': { window: 15 * 60, max: 30 },
        '/sign-up/email': { window: 15 * 60, max: 20 },
        '/request-password-reset': { window: 15 * 60, max: 10 },
        '/send-verification-email': { window: 15 * 60, max: 10 },
      },
    },

    advanced: {
      database: { generateId: 'uuid' },
      cookiePrefix: 'linktuno',
      useSecureCookies: isProd,
      ipAddress: { ipAddressHeaders: ['x-forwarded-for'] },
    },
  });
}

export type Auth = ReturnType<typeof createAuth>;
export { betterAuth };

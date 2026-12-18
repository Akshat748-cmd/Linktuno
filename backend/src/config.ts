import { z } from 'zod';

const DEV_WEBHOOK_SECRET = 'dev-only-webhook-secret-change-me';
const DEV_HASH_SECRET = 'dev-only-change-me-dev-only-change-me';
const DEV_AUTH_SECRET = 'dev-only-auth-secret-change-me-0123456789abcdef';
// 32 bytes, base64. Dev only.
const DEV_DATA_KEY = 'ZGV2LW9ubHktZGF0YS1rZXktMDEyMzQ1Njc4OWFiY2Q=';

const optionalString = z
  .string()
  .optional()
  .transform((v) => (v && v.trim() !== '' ? v : undefined));

const EnvSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().default(4000),
  HOST: z.string().default('127.0.0.1'),
  LOG_LEVEL: z.string().default('info'),
  /**
   * Production only: how many proxies in front of the API to trust for the client IP (X-Forwarded-For).
   * 1 = one load balancer. Vercel rewrite -> Render load balancer = 2. Too high lets clients spoof their IP.
   */
  TRUST_PROXY_HOPS: z.coerce.number().int().min(0).max(5).default(1),
  /** Public origin of the web app (cookies, auth links, CSRF trusted origin). */
  PUBLIC_URL: z.string().url().default('http://localhost:3000'),

  PROVIDER_MODE: z.enum(['mock', 'live']).default('mock'),
  /** Target-site source. openseo = real "who ranks above you" data (needs OPENSEO_API_KEY + OPENSEO_PROJECT_ID). */
  SERP_PROVIDER: z.enum(['mock', 'openseo', 'serpapi']).default('mock'),
  /** SERP_PROVIDER=serpapi: key and Google country (in, us, ...). */
  SERPAPI_API_KEY: optionalString,
  SERPAPI_GL: z.string().default('in'),
  /** Authority numbers per target (rank, spam score). openseo costs ~89 credits per NEW site; cached 30 days, shared by all users. */
  METRICS_PROVIDER: z.enum(['none', 'openseo']).default('none'),
  /** Only sites with at least this rank are shown (0-100). */
  MIN_RANK: z.coerce.number().min(0).max(100).default(20),
  /** Only sites with at most this spam score are shown (0-100). */
  MAX_SPAM_SCORE: z.coerce.number().min(0).max(100).default(5),
  /** How many of the best-ranked candidates get a metrics lookup per analysis (cost control). */
  METRICS_LOOKUPS: z.coerce.number().int().min(1).max(60).default(15),
  /** Contact source. site = read each target's own public contact pages. */
  CONTACT_PROVIDER: z.enum(['mock', 'site']).default('mock'),
  OPENSEO_API_KEY: optionalString,
  /** Legacy alias: accepted when the value starts with oseo_. */
  DATAFORSEO_API_KEY: optionalString,
  OPENSEO_PROJECT_ID: optionalString,
  /** Google location code: 2356 India, 2840 United States, 2826 United Kingdom. */
  SERP_LOCATION_CODE: z.coerce.number().int().default(2356),
  SERP_LANGUAGE: z.string().default('en'),
  /** How many search phrases to check per analysis (each costs vendor credits). */
  ANALYSIS_KEYWORDS: z.coerce.number().int().min(1).max(30).default(15),

  // Persistence. Without them the app runs on in-memory stores (dev/test only).
  DATABASE_URL: optionalString,
  REDIS_URL: optionalString,

  // Secrets
  HASH_SECRET: z.string().min(16).default(DEV_HASH_SECRET),
  AUTH_SECRET: z.string().min(32).default(DEV_AUTH_SECRET),
  DATA_ENCRYPTION_KEY: z.string().default(DEV_DATA_KEY),
  /** AWS KMS key (id, ARN or alias) that wraps the per-record data keys. Unset = local KEK from DATA_ENCRYPTION_KEY. */
  KMS_KEY_ID: optionalString,
  AWS_REGION: optionalString,
  /** Production escape hatch: knowingly use the in-process KEK instead of KMS. */
  ALLOW_LOCAL_KEK: z.enum(['true', 'false']).default('false'),

  // Background jobs
  /** queue = API enqueues, a separate worker process runs jobs. inline = in-process (dev). Default: queue when Redis+Postgres are set. */
  JOB_MODE: z.enum(['queue', 'inline']).optional(),
  QUEUE_PREFIX: z.string().default('linktuno'),
  QUEUE_BACKOFF_MS: z.coerce.number().int().min(1).default(2000),
  WORKER_CONCURRENCY: z.coerce.number().int().min(1).default(5),

  // Email (transactional: verification + password reset). Empty RESEND_API_KEY/BREVO_API_KEY/SMTP_URL = log links to console.
  SMTP_URL: optionalString,
  BREVO_API_KEY: optionalString,
  RESEND_API_KEY: optionalString,
  MAIL_FROM: z.string().default('Linktuno <no-reply@linktuno.example>'),
  /** Sender of the outreach emails sent to publishers. Unset = MAIL_FROM. Use a separate, authenticated domain in production. */
  OUTREACH_FROM: optionalString,
  /** DEV/STAGING ONLY: lets buyers pick a custom test recipient email per site for 3-role testing. Off in production by default. */
  ALLOW_CUSTOM_OUTREACH_EMAIL: z.enum(['true', 'false']).default('false'),
  /** DEV ONLY: send every publisher outreach email to this address instead (e.g. a test inbox in Mailpit). Refused in production. */
  DEV_OUTREACH_TO: optionalString,
  /** Where customers and publishers reach a person. Shown in outreach email footers. */
  SUPPORT_EMAIL: z.string().default('support@linktuno.example'),

  // Google OAuth (button is shown only when both are set)
  GOOGLE_CLIENT_ID: optionalString,
  GOOGLE_CLIENT_SECRET: optionalString,

  // Limits
  STEP_DELAY_MS: z.coerce.number().int().min(0).default(900),
  ANALYSES_PER_HOUR: z.coerce.number().int().min(1).default(5),
  LOGGED_IN_ANALYSES_PER_DAY: z.coerce.number().int().min(1).default(30),
  LOGIN_ATTEMPTS_PER_15_MIN: z.coerce.number().int().min(1).default(10),
  /** Provider spend units per UTC day. 0 = unlimited (dev only). */
  GLOBAL_DAILY_SPEND_LIMIT: z.coerce.number().min(0).default(0),

  CLEANUP_INTERVAL_MINUTES: z.coerce.number().min(1).default(60),
  /**
   * How long `domain_cache` reuses target discovery for the same domain (minutes).
   * Unset = 0 in development (always fresh), 30 minutes in production, 1440 (24h) in tests.
   */
  DOMAIN_CACHE_MINUTES: z.coerce.number().int().min(0).max(10_080).optional(),

  // Sending
  /** Global kill switch: false rejects every new /send (already-queued mail is held, not lost). */
  SENDING_ENABLED: z.enum(['true', 'false']).default('true'),
  /** Domain used in the Message-ID of outgoing mail. */
  SENDING_DOMAIN: z.string().default('linktuno.example'),
  /** mock = record only (tests), smtp = SMTP_URL, brevo = Brevo HTTPS API, resend = Resend HTTPS API, none = outreach disabled. */
  EMAIL_PROVIDER: z.enum(['mock', 'smtp', 'brevo', 'resend', 'none']).default('mock'),
  /** Escape hatch: allow cold outreach via transactional ESPs (Resend/Brevo). Default false to prevent account suspension. */
  ALLOW_TRANSACTIONAL_ESP_COLD_OUTREACH: z.enum(['true', 'false']).default('false'),
  DAILY_SEND_CAP: z.coerce.number().int().min(1).default(50),
  /** No recipient is emailed by anyone more than once per this many days. */
  RECIPIENT_COOLDOWN_DAYS: z.coerce.number().int().min(0).default(7),
  SEND_RATE_PER_SECOND: z.coerce.number().int().min(1).default(5),
  /** HMAC secret for provider webhooks. */
  WEBHOOK_SECRET: z.string().min(16).default(DEV_WEBHOOK_SECRET),
  /** Optional Bearer token for Brevo delivery (`POST /api/webhooks/brevo/events`) and inbound (`POST /api/webhooks/brevo/inbound`) webhooks. */
  BREVO_WEBHOOK_TOKEN: optionalString.refine((v) => v === undefined || v.length >= 16, 'BREVO_WEBHOOK_TOKEN must be at least 16 characters'),

  /** E2E ONLY: serve canned pages and the verification token instead of fetching the internet. Refused in production. */
  FETCH_FIXTURES: z.enum(['true', 'false']).default('false'),

  /** Chat model for keyword extraction and site labelling. none = built-in heuristics only. */
  LLM_PROVIDER: z.enum(['none', 'claude', 'gemini']).default('none'),
  ANTHROPIC_API_KEY: optionalString,
  GEMINI_API_KEY: optionalString,
  /** Overrides the adapter default (claude-haiku-5-5 / gemini-3.5-flash-lite). */
  LLM_MODEL: optionalString,

  // Marketplace
  /** Domain whose mailbox receives publisher replies (order+<id>@this). Defaults to SENDING_DOMAIN. Needs an inbound-mail provider that POSTs to /api/webhooks/inbound-email. */
  INBOUND_DOMAIN: optionalString,
  /** Optional single mailbox (e.g. `linktuno.outreach@gmail.com`) used with `+order-<id>` sub-addressing when a custom `INBOUND_DOMAIN` is not yet configured. */
  REPLY_TO_EMAIL: z
    .string()
    .optional()
    .transform((v) => (v && v.trim() !== '' ? v.trim() : undefined))
    .refine((v) => v === undefined || z.string().email().safeParse(v).success, 'REPLY_TO_EMAIL must be a valid email address'),
  /** Shown in every outreach email (who is writing, and a postal address, as the law requires). */
  PLATFORM_NAME: z.string().default('Linktuno'),
  PLATFORM_ADDRESS: z.string().default('Linktuno, India'),
  /** Fee on top of the publisher's price, in basis points (2000 = 20 %). */
  /** Sites a signed-in free account can see/order per analysis (paid plans see all). */
  FREE_SITE_LIMIT: z.coerce.number().int().min(1).max(1000).default(12),
  FEE_BPS: z.coerce.number().int().min(0).max(10_000).default(2000),
  /** Minimum fee for a paid INR placement, minor units (20000 = INR 200.00). */
  MIN_FEE_MINOR: z.coerce.number().int().min(0).default(20_000),
  /** Minimum fee for a paid USD placement, minor units (500 = USD 5.00). */
  MIN_FEE_USD_MINOR: z.coerce.number().int().min(0).default(500),
  /** Optional maximum fee caps in minor units (0 = uncapped) to reduce high-ticket disintermediation. */
  MAX_FEE_INR_MINOR: z.coerce.number().int().min(0).default(500_000),
  MAX_FEE_USD_MINOR: z.coerce.number().int().min(0).default(10_000),
  /** Cooling period (days) after release before publisher earnings are eligible for manual payout. */
  PAYOUT_COOLING_DAYS: z.coerce.number().int().min(0).max(90).default(7),
  /** Post-release live link monitoring guarantee window (days). */
  LINK_GUARANTEE_DAYS: z.coerce.number().int().min(1).max(365).default(90),
  /** Comma-separated emails that may use the operator endpoints (quotes, publishing, verification). */
  OPERATOR_EMAILS: z.string().default('').transform((v) => v.split(',').map((e) => e.trim().toLowerCase()).filter(Boolean)),
  /** Comma-separated emails for free-tier quota threshold alerts (50/75/90%). Defaults to OPERATOR_EMAILS outside tests. */
  ALERT_EMAILS: z.string().default('').transform((v) => v.split(',').map((e) => e.trim().toLowerCase()).filter(Boolean)),
  QUOTA_ALERT_THRESHOLDS: z.string().default('50,75,90').transform((v) =>
    [...new Set(v.split(',').map((n) => Number(n.trim())).filter((n) => Number.isInteger(n) && n >= 1 && n <= 100))].sort((a, b) => a - b),
  ),
  /** Free-tier quota alert limits (0 disables alerts for that service). */
  QUOTA_SERP_LIMIT: z.coerce.number().int().min(0).default(250),
  QUOTA_SERP_WINDOW: z.enum(['month', 'day', 'total']).default('month'),
  QUOTA_EMAIL_DAILY_LIMIT: z.coerce.number().int().min(0).default(300),
  QUOTA_LLM_DAILY_LIMIT: z.coerce.number().int().min(0).default(500),
  QUOTA_DB_MB_LIMIT: z.coerce.number().int().min(0).default(1024),
  /** DEMO ONLY: lets a user credit their own wallet without paying. Refused in production. */
  WALLET_DEMO_TOPUP: z.enum(['true', 'false']).default('false'),

  /** Wallet top-ups: none = off, mock = dev checkout page (refused in production), razorpay/paypal = real. */
  PAYMENT_PROVIDER: z.enum(['none', 'mock', 'razorpay', 'paypal']).default('none'),
  PAYMENT_CURRENCY: z.enum(['INR', 'USD']).optional(),
  RAZORPAY_KEY_ID: optionalString,
  RAZORPAY_KEY_SECRET: optionalString,
  RAZORPAY_WEBHOOK_SECRET: optionalString,
  PAYPAL_MODE: z.enum(['sandbox', 'live']).default('sandbox'),
  PAYPAL_CLIENT_ID: optionalString,
  PAYPAL_CLIENT_SECRET: optionalString,
  PAYPAL_WEBHOOK_ID: optionalString,
  MIN_TOPUP_MINOR: z.preprocess((v) => (typeof v === 'string' && v.trim() === '' ? undefined : v), z.coerce.number().int().min(100).optional()),
  MAX_TOPUP_MINOR: z.coerce.number().int().min(100).default(10_000_000),

  /** Optional error monitoring (Sentry). Unset = off. */
  SENTRY_DSN: optionalString,

  BOT_CONTACT_URL: z.string().url().default('https://linktuno.example/bot'),
  TURNSTILE_SITE_KEY: optionalString,
  TURNSTILE_SECRET: optionalString,
});

export type Config = z.infer<typeof EnvSchema>;

export function resolvePaymentCurrency(config: Pick<Config, 'PAYMENT_PROVIDER' | 'PAYMENT_CURRENCY'>): 'INR' | 'USD' {
  if (config.PAYMENT_PROVIDER === 'paypal') return 'USD';
  return config.PAYMENT_CURRENCY ?? 'INR';
}

export function resolveMinTopUp(config: Pick<Config, 'PAYMENT_PROVIDER' | 'PAYMENT_CURRENCY' | 'MIN_TOPUP_MINOR'>): number {
  return config.MIN_TOPUP_MINOR ?? (resolvePaymentCurrency(config) === 'USD' ? 1_000 : 10_000);
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const cfg = EnvSchema.parse(env);
  if (cfg.NODE_ENV === 'production' && cfg.DEV_OUTREACH_TO) throw new Error('DEV_OUTREACH_TO must not be set in production');
  if (cfg.NODE_ENV === 'production') {
    const problems: string[] = [];
    if (cfg.HASH_SECRET === DEV_HASH_SECRET) problems.push('HASH_SECRET must be set');
    if (cfg.AUTH_SECRET === DEV_AUTH_SECRET) problems.push('AUTH_SECRET must be set');
    if (!cfg.KMS_KEY_ID && cfg.ALLOW_LOCAL_KEK !== 'true') problems.push('KMS_KEY_ID is required (or ALLOW_LOCAL_KEK=true)');
    if (!cfg.KMS_KEY_ID && cfg.DATA_ENCRYPTION_KEY === DEV_DATA_KEY) problems.push('DATA_ENCRYPTION_KEY must be set');
    if (cfg.WALLET_DEMO_TOPUP === 'true') problems.push('WALLET_DEMO_TOPUP must not be enabled (it creates money from nothing)');
    if (cfg.FETCH_FIXTURES === 'true') problems.push('FETCH_FIXTURES must not be enabled');
    if (cfg.WEBHOOK_SECRET === DEV_WEBHOOK_SECRET) problems.push('WEBHOOK_SECRET must be set');
    if (cfg.EMAIL_PROVIDER === 'mock') problems.push('EMAIL_PROVIDER=mock cannot send real mail; configure a real provider (or none with SENDING_ENABLED=false)');
    if (cfg.EMAIL_PROVIDER === 'brevo' && !cfg.BREVO_API_KEY) problems.push('EMAIL_PROVIDER=brevo needs BREVO_API_KEY');
    if (cfg.EMAIL_PROVIDER === 'resend' && !cfg.RESEND_API_KEY) problems.push('EMAIL_PROVIDER=resend needs RESEND_API_KEY');
    if (cfg.EMAIL_PROVIDER === 'none' && cfg.SENDING_ENABLED === 'true') problems.push('EMAIL_PROVIDER=none requires SENDING_ENABLED=false');
    if (cfg.PAYMENT_PROVIDER === 'mock') problems.push('PAYMENT_PROVIDER=mock must not be used in production');
    if (cfg.PAYMENT_PROVIDER === 'razorpay' && !(cfg.RAZORPAY_KEY_ID && cfg.RAZORPAY_KEY_SECRET && cfg.RAZORPAY_WEBHOOK_SECRET)) {
      problems.push('PAYMENT_PROVIDER=razorpay needs RAZORPAY_KEY_ID, RAZORPAY_KEY_SECRET and RAZORPAY_WEBHOOK_SECRET');
    }
    if (cfg.PAYMENT_PROVIDER === 'paypal' && !(cfg.PAYPAL_CLIENT_ID && cfg.PAYPAL_CLIENT_SECRET && cfg.PAYPAL_WEBHOOK_ID)) {
      problems.push('PAYMENT_PROVIDER=paypal needs PAYPAL_CLIENT_ID, PAYPAL_CLIENT_SECRET and PAYPAL_WEBHOOK_ID');
    }
    if (cfg.PAYMENT_PROVIDER === 'paypal' && cfg.PAYMENT_CURRENCY === 'INR') {
      problems.push('PAYMENT_PROVIDER=paypal only supports USD (not INR)');
    }
    if (!cfg.DATABASE_URL) problems.push('DATABASE_URL is required');
    if (!cfg.REDIS_URL) problems.push('REDIS_URL is required');
    if (cfg.GLOBAL_DAILY_SPEND_LIMIT <= 0) problems.push('GLOBAL_DAILY_SPEND_LIMIT must be > 0');
    if (cfg.STEP_DELAY_MS !== 0) problems.push('STEP_DELAY_MS must be 0');
    if (!cfg.PUBLIC_URL.startsWith('https://')) problems.push('PUBLIC_URL must be https');
    if (problems.length > 0) throw new Error(`Unsafe production config: ${problems.join('; ')}.`);
  }
  return cfg;
}

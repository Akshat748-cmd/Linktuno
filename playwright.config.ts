import { defineConfig } from '@playwright/test';

// Isolated stack: own ports, database, Redis db and queue prefix, so it never touches `npm run dev`.
// CI overrides: E2E_PG_URL (server URL without a database), E2E_EXTERNAL_MAILPIT=1 (Mailpit runs as a service).
const PG = process.env.E2E_PG_URL ?? 'postgres://localhost:5432';
const WEB = 3100;
const API = 4100;
const env = {
  NODE_ENV: 'development',
  PORT: String(API),
  HOST: '127.0.0.1',
  PUBLIC_URL: `http://localhost:${WEB}`,
  DATABASE_URL: `${PG}/linktuno_e2e`,
  REDIS_URL: 'redis://127.0.0.1:6379/14',
  QUEUE_PREFIX: 'lt-e2e',
  AUTO_MIGRATE: 'true',
  PROVIDER_MODE: 'mock',
  // Pin every provider so a developer's local .env (live OpenSEO, site contacts, Gemini...) can never leak into e2e.
  SERP_PROVIDER: 'mock',
  CONTACT_PROVIDER: 'mock',
  METRICS_PROVIDER: 'none',
  LLM_PROVIDER: 'none',
  STEP_DELAY_MS: '0',
  FETCH_FIXTURES: 'true',
  EMAIL_PROVIDER: 'smtp',
  SMTP_URL: 'smtp://127.0.0.1:1025',
  RESEND_API_KEY: '',
  BREVO_API_KEY: '',
  MAIL_FROM: 'Linktuno <no-reply@linktuno.test>',
  OUTREACH_FROM: '',
  ALLOW_CUSTOM_OUTREACH_EMAIL: 'false',
  ALLOW_TRANSACTIONAL_ESP_COLD_OUTREACH: 'false',
  SENDING_ENABLED: 'true',
  SENDING_DOMAIN: 'mail.linktuno.test',
  QUEUE_BACKOFF_MS: '100',
  ANALYSES_PER_HOUR: '1000',
  LOG_LEVEL: 'warn',
  WALLET_DEMO_TOPUP: 'true',
  OPERATOR_EMAILS: 'ops@e2e.test',
  ALERT_EMAILS: '',
  RECIPIENT_COOLDOWN_DAYS: '0',
  PAYOUT_COOLING_DAYS: '0',
  DEV_OUTREACH_TO: '',
  REPLY_TO_EMAIL: '',
  PAYMENT_PROVIDER: 'none',
  PAYMENT_CURRENCY: 'INR',
  PAYPAL_CLIENT_ID: '',
  PAYPAL_CLIENT_SECRET: '',
  PAYPAL_WEBHOOK_ID: '',
  TURNSTILE_SITE_KEY: '',
  TURNSTILE_SECRET: '',
};

export default defineConfig({
  testDir: './e2e',
  timeout: 120_000,
  expect: { timeout: 20_000 },
  workers: 1,
  reporter: [['list']],
  use: { baseURL: `http://localhost:${WEB}`, trace: 'retain-on-failure', screenshot: 'only-on-failure' },
  webServer: [
    ...(process.env.E2E_EXTERNAL_MAILPIT ? [] : [{ command: 'mailpit --smtp 127.0.0.1:1025 --listen 127.0.0.1:8025', url: 'http://127.0.0.1:8025/livez', reuseExistingServer: false, timeout: 20_000 }]),
    {
      command: `psql -q '${PG}/postgres' -c 'drop database if exists linktuno_e2e with (force)' -c 'create database linktuno_e2e' && redis-cli -h 127.0.0.1 -n 14 flushdb && npx concurrently -k -n api,worker "npm run dev -w backend" "npm run dev:worker -w backend"`,
      url: `http://127.0.0.1:${API}/api/health`,
      env,
      reuseExistingServer: false,
      timeout: 60_000,
    },
    {
      command: `NEXT_DIST_DIR=.next-e2e BACKEND_URL=http://127.0.0.1:${API} npm run build -w frontend && cd frontend && NEXT_DIST_DIR=.next-e2e npx next start -p ${WEB}`,
      url: `http://localhost:${WEB}`,
      env: { ...env, NODE_ENV: 'production', NEXT_DIST_DIR: '.next-e2e' },
      reuseExistingServer: false,
      timeout: 240_000,
    },
  ],
});

import { describe, expect, it } from 'vitest';
import { loadConfig } from '../config';
import { createEmailProvider } from './email-provider';

const prod = {
  NODE_ENV: 'production',
  HASH_SECRET: 'h'.repeat(40),
  AUTH_SECRET: 'a'.repeat(40),
  WEBHOOK_SECRET: 'w'.repeat(40),
  DATA_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString('base64'),
  ALLOW_LOCAL_KEK: 'true',
  DATABASE_URL: 'postgres://x/y',
  REDIS_URL: 'redis://x',
  GLOBAL_DAILY_SPEND_LIMIT: '10',
  STEP_DELAY_MS: '0',
  PUBLIC_URL: 'https://demo.example',
};

describe('EMAIL_PROVIDER=none (demo without any mail setup)', () => {
  it('production starts with no SMTP when sending is off', () => {
    const cfg = loadConfig({ ...prod, EMAIL_PROVIDER: 'none', SENDING_ENABLED: 'false' });
    expect(cfg.SMTP_URL).toBeUndefined();
  });
  it('production refuses it while sending is on', () => {
    expect(() => loadConfig({ ...prod, EMAIL_PROVIDER: 'none', SENDING_ENABLED: 'true' })).toThrow(/SENDING_ENABLED=false/);
  });
  it('the disabled provider never pretends to send', async () => {
    const p = createEmailProvider({ EMAIL_PROVIDER: 'none', SMTP_URL: undefined, MAIL_FROM: 'x' }, {} as never);
    await expect(p.send({} as never, { idempotencyKey: 'k' })).rejects.toThrow(/disabled/);
  });
});

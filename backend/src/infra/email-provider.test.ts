import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadConfig } from '../config';
import {
  BrevoApiEmailProvider,
  ResendApiEmailProvider,
  SmtpEmailProvider,
  TransactionalEspOutreachGuard,
  createEmailProvider,
} from './email-provider';
import { BrevoApiMailer, ResendApiMailer, createConfiguredMailer, parseMailbox } from './mailer';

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
    const p = createEmailProvider({ EMAIL_PROVIDER: 'none', SMTP_URL: undefined, MAIL_FROM: 'x', OUTREACH_FROM: undefined }, {} as never);
    await expect(p.send({} as never, { idempotencyKey: 'k' })).rejects.toThrow(/disabled/);
  });
});

describe('Brevo HTTPS API mailers', () => {
  it('parseMailbox handles display names, quotes, and bare addresses', () => {
    expect(parseMailbox('Linktuno Team <team@linktuno.appicsoftwares.in>')).toEqual({ name: 'Linktuno Team', email: 'team@linktuno.appicsoftwares.in' });
    expect(parseMailbox('"Linktuno" <no-reply@linktuno.appicsoftwares.in>')).toEqual({ name: 'Linktuno', email: 'no-reply@linktuno.appicsoftwares.in' });
    expect(parseMailbox('plain@example.com')).toEqual({ email: 'plain@example.com' });
  });

  it('BrevoApiMailer sends transactional mail over HTTPS and surfaces API errors', async () => {
    const calls: Array<{ url: string; init: RequestInit }> = [];
    const fetchOk = vi.fn(async (url: string, init: RequestInit = {}) => {
      calls.push({ url, init });
      return new Response(JSON.stringify({ messageId: '<trans-1@brevo>' }), { status: 201 });
    }) as unknown as typeof fetch;

    const mailer = new BrevoApiMailer('xkeysib-test', 'Linktuno <no-reply@linktuno.appicsoftwares.in>', fetchOk);
    await mailer.send({ to: 'buyer@example.com', subject: 'Reset password', text: 'Click link', html: '<p>Click link</p>' });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe('https://api.brevo.com/v3/smtp/email');
    expect((calls[0]!.init.headers as Record<string, string>)['api-key']).toBe('xkeysib-test');
    expect(JSON.parse(String(calls[0]!.init.body))).toEqual({
      sender: { name: 'Linktuno', email: 'no-reply@linktuno.appicsoftwares.in' },
      to: [{ email: 'buyer@example.com' }],
      subject: 'Reset password',
      textContent: 'Click link',
      htmlContent: '<p>Click link</p>',
    });

    const fetchErr = vi.fn(async () => new Response('unauthorized', { status: 401 })) as unknown as typeof fetch;
    await expect(new BrevoApiMailer('bad', 'Linktuno <a@b.c>', fetchErr).send({ to: 'u@e.com', subject: 's', text: 't' })).rejects.toThrow(/401/);
  });

  it('BrevoApiEmailProvider sends outreach via HTTPS and createEmailProvider guards brevo without hijacking smtp', async () => {
    const bodies: unknown[] = [];
    const fetchOk = vi.fn(async (_url: string, init: RequestInit = {}) => {
      bodies.push(JSON.parse(String(init.body)));
      return new Response(JSON.stringify({ messageId: '<out-1@brevo>' }), { status: 201 });
    }) as unknown as typeof fetch;

    const p = new BrevoApiEmailProvider('xkeysib-out', 'Linktuno Team <team@linktuno.appicsoftwares.in>', fetchOk);
    const res = await p.send(
      {
        to: 'editor@site.com',
        replyTo: 'linktuno.app+order-1@gmail.com',
        subject: 'Sponsored post enquiry',
        text: 'Hello',
        html: '<p>Hello</p>',
        headers: { 'Message-ID': '<ignore-me@id>', 'X-Linktuno-Order': 'ord-1' },
      },
      { idempotencyKey: 'k1' },
    );
    expect(res.messageId).toBe('<out-1@brevo>');
    expect(bodies[0]).toEqual({
      sender: { name: 'Linktuno Team', email: 'team@linktuno.appicsoftwares.in' },
      to: [{ email: 'editor@site.com' }],
      replyTo: { email: 'linktuno.app+order-1@gmail.com' },
      subject: 'Sponsored post enquiry',
      textContent: 'Hello',
      htmlContent: '<p>Hello</p>',
      headers: { 'X-Linktuno-Order': 'ord-1' },
    });

    expect(() => loadConfig({ ...prod, EMAIL_PROVIDER: 'brevo' })).toThrow(/BREVO_API_KEY/);
    const brevoCfg = loadConfig({ ...prod, EMAIL_PROVIDER: 'brevo', BREVO_API_KEY: 'xkeysib-123' });
    expect(createEmailProvider(brevoCfg, {} as never)).toBeInstanceOf(TransactionalEspOutreachGuard);
    const brevoAllowedCfg = loadConfig({
      ...prod,
      EMAIL_PROVIDER: 'brevo',
      BREVO_API_KEY: 'xkeysib-123',
      ALLOW_TRANSACTIONAL_ESP_COLD_OUTREACH: 'true',
    });
    expect(createEmailProvider(brevoAllowedCfg, {} as never)).toBeInstanceOf(BrevoApiEmailProvider);

    const smtpWithKey = createEmailProvider(
      { EMAIL_PROVIDER: 'smtp', SMTP_URL: 'smtp://x:y@smtp-relay.brevo.com:587', BREVO_API_KEY: 'xkeysib-123', MAIL_FROM: 'a@b.c', OUTREACH_FROM: undefined },
      {} as never,
    );
    expect(smtpWithKey).toBeInstanceOf(SmtpEmailProvider);
  });
});

describe('Resend HTTPS API mailers', () => {
  it('ResendApiMailer sends transactional mail over HTTPS and surfaces errors', async () => {
    const calls: Array<{ url: string; init: RequestInit }> = [];
    const fetchOk = vi.fn(async (url: string, init: RequestInit = {}) => {
      calls.push({ url, init });
      return new Response(JSON.stringify({ id: 're_msg_1' }), { status: 200 });
    }) as unknown as typeof fetch;

    const mailer = new ResendApiMailer('re_test_123', 'Linktuno <no-reply@linktuno.appicsoftwares.in>', fetchOk);
    await mailer.send({ to: 'buyer@example.com', subject: 'Verify', text: 'Confirm', html: '<p>Confirm</p>' });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe('https://api.resend.com/emails');
    expect((calls[0]!.init.headers as Record<string, string>)['authorization']).toBe('Bearer re_test_123');
    expect(JSON.parse(String(calls[0]!.init.body))).toEqual({
      from: 'Linktuno <no-reply@linktuno.appicsoftwares.in>',
      to: ['buyer@example.com'],
      subject: 'Verify',
      text: 'Confirm',
      html: '<p>Confirm</p>',
    });

    const fetchErr = vi.fn(async () => new Response('forbidden', { status: 403 })) as unknown as typeof fetch;
    await expect(new ResendApiMailer('re_bad', 'a@b.c', fetchErr).send({ to: 'u@e.com', subject: 's', text: 't' })).rejects.toThrow(/403/);
  });

  it('ResendApiEmailProvider sends outreach via HTTPS, createConfiguredMailer uses Resend, and smtp is never hijacked', async () => {
    const bodies: unknown[] = [];
    const fetchOk = vi.fn(async (_url: string, init: RequestInit = {}) => {
      bodies.push(JSON.parse(String(init.body)));
      return new Response(JSON.stringify({ id: 're_out_1' }), { status: 200 });
    }) as unknown as typeof fetch;

    const p = new ResendApiEmailProvider('re_out', 'Linktuno Team <team@linktuno.appicsoftwares.in>', fetchOk);
    const res = await p.send(
      {
        to: 'editor@site.com',
        replyTo: 'linktuno.app+order-1@gmail.com',
        subject: 'Sponsored post',
        text: 'Hello',
        html: '<p>Hello</p>',
        headers: { 'Message-ID': '<skip@id>', 'X-Linktuno-Order': 'ord-1' },
      },
      { idempotencyKey: 'k1' },
    );
    expect(res.messageId).toBe('re_out_1');
    expect(bodies[0]).toEqual({
      from: 'Linktuno Team <team@linktuno.appicsoftwares.in>',
      to: ['editor@site.com'],
      reply_to: 'linktuno.app+order-1@gmail.com',
      subject: 'Sponsored post',
      text: 'Hello',
      html: '<p>Hello</p>',
      headers: { 'X-Linktuno-Order': 'ord-1' },
    });

    expect(() => loadConfig({ ...prod, EMAIL_PROVIDER: 'resend' })).toThrow(/RESEND_API_KEY/);
    const resendCfg = loadConfig({ ...prod, EMAIL_PROVIDER: 'resend', RESEND_API_KEY: 're_123' });
    expect(createEmailProvider(resendCfg, {} as never)).toBeInstanceOf(TransactionalEspOutreachGuard);
    expect(createConfiguredMailer(resendCfg)).toBeInstanceOf(ResendApiMailer);

    const smtpWithResend = createEmailProvider(
      { EMAIL_PROVIDER: 'smtp', SMTP_URL: 'smtp://localhost:1025', RESEND_API_KEY: 're_123', BREVO_API_KEY: 'xkeysib', MAIL_FROM: 'a@b.c', OUTREACH_FROM: undefined },
      {} as never,
    );
    expect(smtpWithResend).toBeInstanceOf(SmtpEmailProvider);
  });
});

describe('TransactionalEspOutreachGuard', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  const sampleMsg = (to: string) => ({
    to,
    replyTo: 'linktuno.app+order-1@gmail.com',
    subject: 'Sponsored post enquiry',
    text: 'Hello',
    headers: {},
  });

  it('blocks EMAIL_PROVIDER=resend for external recipients by default without calling Resend API', async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);

    const cfg = loadConfig({ ...prod, EMAIL_PROVIDER: 'resend', RESEND_API_KEY: 're_123' });
    const provider = createEmailProvider(cfg, {} as never);

    await expect(provider.send(sampleMsg('editor@site.com'), { idempotencyKey: 'k1' })).rejects.toThrow(
      /Cold outreach via transactional ESP \(resend\) is blocked to prevent account suspension/,
    );
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('allows EMAIL_PROVIDER=resend when DEV_OUTREACH_TO matches msg.to and blocks other recipients', async () => {
    const fetchOk = vi.fn(async () => new Response(JSON.stringify({ id: 're_self_1' }), { status: 200 }));
    vi.stubGlobal('fetch', fetchOk);

    const provider = createEmailProvider(
      {
        EMAIL_PROVIDER: 'resend',
        RESEND_API_KEY: 're_123',
        SMTP_URL: undefined,
        MAIL_FROM: 'Linktuno <no-reply@linktuno.example>',
        OUTREACH_FROM: undefined,
        DEV_OUTREACH_TO: 'tester@linktuno.example',
        ALLOW_TRANSACTIONAL_ESP_COLD_OUTREACH: 'false',
      },
      {} as never,
    );

    const res = await provider.send(sampleMsg(' Tester@Linktuno.Example '), { idempotencyKey: 'k2' });
    expect(res.messageId).toBe('re_self_1');
    expect(fetchOk).toHaveBeenCalledTimes(1);

    await expect(provider.send(sampleMsg('editor@site.com'), { idempotencyKey: 'k3' })).rejects.toThrow(
      /Cold outreach via transactional ESP \(resend\) is blocked/,
    );
    expect(fetchOk).toHaveBeenCalledTimes(1);
  });

  it('allows EMAIL_PROVIDER=resend when ALLOW_TRANSACTIONAL_ESP_COLD_OUTREACH=true', async () => {
    const fetchOk = vi.fn(async () => new Response(JSON.stringify({ id: 're_override_1' }), { status: 200 }));
    vi.stubGlobal('fetch', fetchOk);

    const cfg = loadConfig({
      ...prod,
      EMAIL_PROVIDER: 'resend',
      RESEND_API_KEY: 're_123',
      ALLOW_TRANSACTIONAL_ESP_COLD_OUTREACH: 'true',
    });
    const provider = createEmailProvider(cfg, {} as never);
    expect(provider).toBeInstanceOf(ResendApiEmailProvider);

    const res = await provider.send(sampleMsg('editor@site.com'), { idempotencyKey: 'k4' });
    expect(res.messageId).toBe('re_override_1');
    expect(fetchOk).toHaveBeenCalledTimes(1);
  });

  it('blocks EMAIL_PROVIDER=brevo for external recipients by default and allows matching DEV_OUTREACH_TO', async () => {
    const fetchOk = vi.fn(async () => new Response(JSON.stringify({ messageId: '<brevo-self-1>' }), { status: 201 }));
    vi.stubGlobal('fetch', fetchOk);

    const provider = createEmailProvider(
      {
        EMAIL_PROVIDER: 'brevo',
        BREVO_API_KEY: 'xkeysib-123',
        SMTP_URL: undefined,
        MAIL_FROM: 'Linktuno <no-reply@linktuno.example>',
        OUTREACH_FROM: undefined,
        DEV_OUTREACH_TO: 'tester@linktuno.example',
      },
      {} as never,
    );

    await expect(provider.send(sampleMsg('editor@site.com'), { idempotencyKey: 'k5' })).rejects.toThrow(
      /Cold outreach via transactional ESP \(brevo\) is blocked/,
    );
    expect(fetchOk).not.toHaveBeenCalled();

    const res = await provider.send(sampleMsg('tester@linktuno.example'), { idempotencyKey: 'k6' });
    expect(res.messageId).toBe('<brevo-self-1>');
    expect(fetchOk).toHaveBeenCalledTimes(1);
  });
});

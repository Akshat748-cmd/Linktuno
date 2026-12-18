import type { Transporter } from 'nodemailer';
import type { EmailProvider, OutboundEmail, Providers } from '@linktuno/providers';
import type { Config } from '../config';
import { createSmtpTransport, parseMailbox, postBrevoEmail, postResendEmail } from './mailer';

/**
 * Delivers through any SMTP server (Mailpit in dev/e2e). It is NOT a production deliverability setup:
 * the real sending provider is an open decision (ADR-003) and plugs in behind the same EmailProvider interface.
 */
export class SmtpEmailProvider implements EmailProvider {
  private readonly transport: Transporter;
  constructor(
    smtpUrl: string,
    private readonly from: string,
  ) {
    this.transport = createSmtpTransport(smtpUrl);
  }
  async send(msg: OutboundEmail, _opts: { idempotencyKey: string }): Promise<{ messageId: string }> {
    const { 'Message-ID': messageId, ...headers } = msg.headers;
    const info = await this.transport.sendMail({
      from: this.from,
      to: msg.to,
      replyTo: msg.replyTo,
      subject: msg.subject,
      text: msg.text,
      ...(msg.html ? { html: msg.html } : {}),
      headers,
      ...(messageId ? { messageId } : {}),
    });
    return { messageId: info.messageId };
  }
}

/** Delivers outreach over HTTPS (port 443) via Brevo v3 API so cloud hosts that block outbound SMTP still send cleanly. */
export class BrevoApiEmailProvider implements EmailProvider {
  constructor(
    private readonly apiKey: string,
    private readonly from: string,
    private readonly fetchImpl?: typeof fetch,
  ) {}

  async send(msg: OutboundEmail, _opts: { idempotencyKey: string }): Promise<{ messageId: string }> {
    const { 'Message-ID': customId, ...extraHeaders } = msg.headers ?? {};
    const body = await postBrevoEmail(
      this.apiKey,
      {
        sender: parseMailbox(this.from),
        to: [{ email: msg.to }],
        ...(msg.replyTo ? { replyTo: parseMailbox(msg.replyTo) } : {}),
        subject: msg.subject,
        textContent: msg.text,
        ...(msg.html ? { htmlContent: msg.html } : {}),
        ...(Object.keys(extraHeaders).length > 0 ? { headers: extraHeaders } : {}),
      },
      this.fetchImpl,
    );
    return { messageId: body.messageId ?? customId ?? `brevo-${Date.now()}` };
  }
}

/** Delivers outreach over HTTPS (port 443) via Resend API so cloud hosts that block outbound SMTP still send cleanly. */
export class ResendApiEmailProvider implements EmailProvider {
  constructor(
    private readonly apiKey: string,
    private readonly from: string,
    private readonly fetchImpl?: typeof fetch,
  ) {}

  async send(msg: OutboundEmail, _opts: { idempotencyKey: string }): Promise<{ messageId: string }> {
    const { 'Message-ID': customId, ...extraHeaders } = msg.headers ?? {};
    const body = await postResendEmail(
      this.apiKey,
      {
        from: this.from,
        to: [msg.to],
        ...(msg.replyTo ? { reply_to: msg.replyTo } : {}),
        subject: msg.subject,
        text: msg.text,
        ...(msg.html ? { html: msg.html } : {}),
        ...(Object.keys(extraHeaders).length > 0 ? { headers: extraHeaders } : {}),
      },
      this.fetchImpl,
    );
    return { messageId: body.id ?? customId ?? `resend-${Date.now()}` };
  }
}

/** Outreach switched off (demo deployments). Never reached while SENDING_ENABLED=false; refuses loudly if it is. */
export class DisabledEmailProvider implements EmailProvider {
  async send(): Promise<{ messageId: string }> {
    throw new Error('Outreach email is disabled (EMAIL_PROVIDER=none)');
  }
}

/**
 * Guards transactional ESPs (Resend, Brevo) against cold outreach, which violates their terms and risks account
 * suspension. Permits self-testing only when `DEV_OUTREACH_TO` matches `msg.to`.
 */
export class TransactionalEspOutreachGuard implements EmailProvider {
  constructor(
    private readonly providerName: 'resend' | 'brevo',
    private readonly inner: EmailProvider,
    private readonly devOutreachTo?: string,
  ) {}

  async send(msg: OutboundEmail, opts: { idempotencyKey: string }): Promise<{ messageId: string }> {
    const allowedTo = this.devOutreachTo?.trim().toLowerCase();
    if (allowedTo && msg.to.trim().toLowerCase() === allowedTo) {
      return this.inner.send(msg, opts);
    }
    throw new Error(
      `Cold outreach via transactional ESP (${this.providerName}) is blocked to prevent account suspension. Set DEV_OUTREACH_TO for self-testing or switch outreach to a dedicated mailbox.`,
    );
  }
}

/**
 * EMAIL_PROVIDER:
 * - none => disabled
 * - resend => Resend HTTPS API (requires RESEND_API_KEY; guarded against cold outreach unless DEV_OUTREACH_TO matches or ALLOW_TRANSACTIONAL_ESP_COLD_OUTREACH=true)
 * - brevo => Brevo HTTPS API (requires BREVO_API_KEY; guarded against cold outreach unless DEV_OUTREACH_TO matches or ALLOW_TRANSACTIONAL_ESP_COLD_OUTREACH=true)
 * - smtp => SMTP_URL only (never hijacked by RESEND_API_KEY or BREVO_API_KEY)
 * - mock => providers package recording sender
 */
export function createEmailProvider(
  config: Pick<Config, 'EMAIL_PROVIDER' | 'SMTP_URL' | 'MAIL_FROM' | 'OUTREACH_FROM'> &
    Partial<Pick<Config, 'BREVO_API_KEY' | 'RESEND_API_KEY' | 'DEV_OUTREACH_TO' | 'ALLOW_TRANSACTIONAL_ESP_COLD_OUTREACH'>>,
  providers: Providers,
): EmailProvider {
  const from = config.OUTREACH_FROM ?? config.MAIL_FROM;
  if (config.EMAIL_PROVIDER === 'none') return new DisabledEmailProvider();
  if (config.EMAIL_PROVIDER === 'resend') {
    if (!config.RESEND_API_KEY) throw new Error('EMAIL_PROVIDER=resend needs RESEND_API_KEY');
    const provider = new ResendApiEmailProvider(config.RESEND_API_KEY, from);
    return config.ALLOW_TRANSACTIONAL_ESP_COLD_OUTREACH === 'true'
      ? provider
      : new TransactionalEspOutreachGuard('resend', provider, config.DEV_OUTREACH_TO);
  }
  if (config.EMAIL_PROVIDER === 'brevo') {
    if (!config.BREVO_API_KEY) throw new Error('EMAIL_PROVIDER=brevo needs BREVO_API_KEY');
    const provider = new BrevoApiEmailProvider(config.BREVO_API_KEY, from);
    return config.ALLOW_TRANSACTIONAL_ESP_COLD_OUTREACH === 'true'
      ? provider
      : new TransactionalEspOutreachGuard('brevo', provider, config.DEV_OUTREACH_TO);
  }
  if (config.EMAIL_PROVIDER === 'smtp') {
    if (!config.SMTP_URL) throw new Error('EMAIL_PROVIDER=smtp needs SMTP_URL');
    return new SmtpEmailProvider(config.SMTP_URL, from);
  }
  return providers.email;
}

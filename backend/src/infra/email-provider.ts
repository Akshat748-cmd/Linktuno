import { createTransport, type Transporter } from 'nodemailer';
import type { EmailProvider, OutboundEmail, Providers } from '@linktuno/providers';
import type { Config } from '../config';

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
    this.transport = createTransport(smtpUrl);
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

/** Outreach switched off (demo deployments). Never reached while SENDING_ENABLED=false; refuses loudly if it is. */
export class DisabledEmailProvider implements EmailProvider {
  async send(): Promise<{ messageId: string }> {
    throw new Error('Outreach email is disabled (EMAIL_PROVIDER=none)');
  }
}

/** EMAIL_PROVIDER: smtp => SMTP_URL, none => disabled, mock => the providers package's recording sender. */
export function createEmailProvider(config: Pick<Config, 'EMAIL_PROVIDER' | 'SMTP_URL' | 'MAIL_FROM' | 'OUTREACH_FROM'>, providers: Providers): EmailProvider {
  if (config.EMAIL_PROVIDER === 'none') return new DisabledEmailProvider();
  if (config.EMAIL_PROVIDER === 'smtp') {
    if (!config.SMTP_URL) throw new Error('EMAIL_PROVIDER=smtp needs SMTP_URL');
    return new SmtpEmailProvider(config.SMTP_URL, config.OUTREACH_FROM ?? config.MAIL_FROM);
  }
  return providers.email;
}

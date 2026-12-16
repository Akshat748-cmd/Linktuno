import nodemailer from 'nodemailer';

export interface Mail {
  to: string;
  subject: string;
  text: string;
  html?: string;
}

/** Transactional email (verification, password reset). Separate from the outreach EmailProvider on purpose. */
export interface Mailer {
  send(mail: Mail): Promise<void>;
}

/** Dev default: prints the mail (and its links) to the log. */
export class ConsoleMailer implements Mailer {
  constructor(private readonly log: { info: (obj: unknown, msg?: string) => void }) {}
  async send(mail: Mail) {
    this.log.info({ to: mail.to, subject: mail.subject, text: mail.text }, 'transactional email (console mailer)');
  }
}

/** Captures mails in memory for tests. */
export class MemoryMailer implements Mailer {
  readonly outbox: Mail[] = [];
  async send(mail: Mail) {
    this.outbox.push(mail);
  }
  last(): Mail | undefined {
    return this.outbox.at(-1);
  }
}

export class SmtpMailer implements Mailer {
  private readonly transport;
  constructor(
    smtpUrl: string,
    private readonly from: string,
  ) {
    this.transport = nodemailer.createTransport(smtpUrl);
  }
  async send(mail: Mail) {
    await this.transport.sendMail({
      from: this.from,
      to: mail.to,
      subject: mail.subject,
      text: mail.text,
      ...(mail.html ? { html: mail.html } : {}),
    });
  }
}

export function extractFirstUrl(text: string): string | null {
  return /https?:\/\/[^\s]+/.exec(text)?.[0] ?? null;
}

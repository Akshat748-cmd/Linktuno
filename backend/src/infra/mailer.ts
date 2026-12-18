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

/** Parses `"Display Name <user@domain>"` or `"user@domain"` into Brevo's `{ name?, email }` shape. */
export function parseMailbox(raw: string): { name?: string; email: string } {
  const s = raw.trim();
  const m = /^(.*?)\s*<([^<>@\s]+@[^<>@\s]+)>$/.exec(s);
  if (m) {
    const name = m[1]?.trim().replace(/^["']|["']$/g, '');
    return name ? { name, email: m[2]!.trim() } : { email: m[2]!.trim() };
  }
  return { email: s };
}

/** Builds a Nodemailer SMTP transport with bounded timeouts so blocked SMTP ports never hang HTTP requests. */
export function createSmtpTransport(smtpUrl: string) {
  const u = new URL(smtpUrl);
  const port = u.port ? Number(u.port) : u.protocol === 'smtps:' ? 465 : 587;
  return nodemailer.createTransport({
    host: u.hostname,
    port,
    secure: u.protocol === 'smtps:',
    ...(u.username ? { auth: { user: decodeURIComponent(u.username), pass: decodeURIComponent(u.password) } } : {}),
    connectionTimeout: 10_000,
    greetingTimeout: 10_000,
    socketTimeout: 15_000,
  });
}

/** Posts a transactional/outreach message to Brevo's HTTPS v3 API (`api.brevo.com`, port 443). */
export async function postBrevoEmail(
  apiKey: string,
  payload: Record<string, unknown>,
  // Fixed vendor host (api.brevo.com), never a user-supplied URL.
  // eslint-disable-next-line no-restricted-globals
  fetchImpl: typeof fetch = (url, init) => fetch(url, init),
): Promise<{ messageId?: string }> {
  const res = await fetchImpl('https://api.brevo.com/v3/smtp/email', {
    method: 'POST',
    headers: {
      'api-key': apiKey,
      'content-type': 'application/json',
      accept: 'application/json',
    },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) {
    const detail = await res.text().catch(() => '');
    throw new Error(`Brevo mail failed (${res.status}): ${detail.slice(0, 200)}`);
  }
  return (await res.json().catch(() => ({}))) as { messageId?: string };
}

export class SmtpMailer implements Mailer {
  private readonly transport;
  constructor(
    smtpUrl: string,
    private readonly from: string,
  ) {
    this.transport = createSmtpTransport(smtpUrl);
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

/** Delivers transactional email over HTTPS (port 443) via Brevo v3 API — works even where SMTP ports are blocked. */
export class BrevoApiMailer implements Mailer {
  constructor(
    private readonly apiKey: string,
    private readonly from: string,
    private readonly fetchImpl?: typeof fetch,
  ) {}

  async send(mail: Mail) {
    await postBrevoEmail(
      this.apiKey,
      {
        sender: parseMailbox(this.from),
        to: [{ email: mail.to }],
        subject: mail.subject,
        textContent: mail.text,
        ...(mail.html ? { htmlContent: mail.html } : {}),
      },
      this.fetchImpl,
    );
  }
}

/** Posts a transactional/outreach message to Resend's HTTPS API (`api.resend.com`, port 443). */
export async function postResendEmail(
  apiKey: string,
  payload: Record<string, unknown>,
  // Fixed vendor host (api.resend.com), never a user-supplied URL.
  // eslint-disable-next-line no-restricted-globals
  fetchImpl: typeof fetch = (url, init) => fetch(url, init),
): Promise<{ id?: string }> {
  const res = await fetchImpl('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      authorization: `Bearer ${apiKey}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) {
    const detail = await res.text().catch(() => '');
    throw new Error(`Resend mail failed (${res.status}): ${detail.slice(0, 200)}`);
  }
  return (await res.json().catch(() => ({}))) as { id?: string };
}

/** Delivers transactional email over HTTPS (port 443) via Resend API — works even where SMTP ports are blocked. */
export class ResendApiMailer implements Mailer {
  constructor(
    private readonly apiKey: string,
    private readonly from: string,
    private readonly fetchImpl?: typeof fetch,
  ) {}

  async send(mail: Mail) {
    await postResendEmail(
      this.apiKey,
      {
        from: this.from,
        to: [mail.to],
        subject: mail.subject,
        text: mail.text,
        ...(mail.html ? { html: mail.html } : {}),
      },
      this.fetchImpl,
    );
  }
}

/** Selects the configured transactional mailer: Resend HTTPS > Brevo HTTPS > SMTP. Returns undefined when none is set. */
export function createConfiguredMailer(config: {
  RESEND_API_KEY?: string | undefined;
  BREVO_API_KEY?: string | undefined;
  SMTP_URL?: string | undefined;
  MAIL_FROM: string;
}): Mailer | undefined {
  if (config.RESEND_API_KEY) return new ResendApiMailer(config.RESEND_API_KEY, config.MAIL_FROM);
  if (config.BREVO_API_KEY) return new BrevoApiMailer(config.BREVO_API_KEY, config.MAIL_FROM);
  if (config.SMTP_URL) return new SmtpMailer(config.SMTP_URL, config.MAIL_FROM);
  return undefined;
}

export function extractFirstUrl(text: string): string | null {
  return /https?:\/\/[^\s]+/.exec(text)?.[0] ?? null;
}

import { createDb } from '@linktuno/db';
import { loadConfig } from '../config';
import { ConsoleMailer, SmtpMailer } from '../infra/mailer';
import { QuotaAlertService } from '../infra/quota-alerts';
import { createRedis } from '../infra/redis';

const config = loadConfig();
const mailer = config.SMTP_URL ? new SmtpMailer(config.SMTP_URL, config.MAIL_FROM) : new ConsoleMailer({ info: (o, m) => console.info(m, o) });
const redis = config.REDIS_URL ? createRedis(config.REDIS_URL) : undefined;
const handle = config.DATABASE_URL ? createDb(config.DATABASE_URL) : undefined;

try {
  const quotas = new QuotaAlertService({
    config,
    mailer,
    ...(redis ? { redis } : {}),
    log: console,
  });

  if (quotas.recipients.length === 0) {
    console.error('No alert email configured. Add ALERT_EMAILS=your-email@gmail.com to .env and re-run.');
    process.exit(1);
  }

  if (!config.SMTP_URL) {
    console.warn('SMTP_URL is not set — printing test alert to console instead of sending real email.');
  }

  const res = await quotas.sendTestAlert(handle?.db.$client);
  console.log(`Live quota status email sent to: ${res.sentTo.join(', ')}`);
  for (const q of res.quotas) {
    console.log(`  - ${q.label} (${q.windowLabel}): ${q.used} / ${q.limit} ${q.unit} (${q.pct}%, ${q.remaining} left)`);
  }
} finally {
  redis?.disconnect();
  await handle?.close();
}

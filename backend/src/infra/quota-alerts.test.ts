import { describe, expect, it } from 'vitest';
import { loadConfig } from '../config';
import { setup } from '../testing/harness';
import { renderQuotaAlertEmail, renderQuotaStatusEmail } from './email-templates';
import { MemoryMailer } from './mailer';
import { QuotaAlertService, withEmailProviderQuota, withMailerQuota } from './quota-alerts';

const silentLog = { warn: () => undefined, error: () => undefined };

describe('renderQuotaAlertEmail & renderQuotaStatusEmail', () => {
  it('escapes HTML and includes remaining usage details', () => {
    const mail = renderQuotaAlertEmail({
      serviceLabel: 'SerpApi <script>alert(1)</script>',
      unit: 'searches',
      windowLabel: 'Monthly (UTC)',
      used: 188,
      limit: 250,
      remaining: 62,
      pct: 75,
      threshold: 75,
      dashboardUrl: 'https://linktuno.com/operator',
    });
    expect(mail.subject).toContain('75% (62 searches left)');
    expect(mail.html).not.toContain('<script>alert(1)</script>');
    expect(mail.html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(mail.html).toContain('https://linktuno.com/operator');

    const status = renderQuotaStatusEmail({
      quotas: [{ serviceLabel: 'SerpApi', unit: 'searches', windowLabel: 'Monthly (UTC)', used: 16, limit: 250, remaining: 234, pct: 6, level: 'ok' }],
      thresholds: [50, 75, 90],
      dashboardUrl: 'https://linktuno.com/operator',
    });
    expect(status.subject).toContain('Quota Check');
    expect(status.subject).toContain('All 1 Services Live Status');
    expect(status.text).toContain('16 / 250 searches');
    expect(status.text).toContain('234 left');
  });
});

describe('QuotaAlertService', () => {
  it('fires 50%, 75%, 90% alerts once per threshold and syncs live SerpApi account usage cleanly', async () => {
    const mailer = new MemoryMailer();
    let day = '2026-12-17T10:00:00.000Z';
    const config = loadConfig({
      NODE_ENV: 'test',
      ALERT_EMAILS: 'owner@gmail.com,ops@company.com',
      SERP_PROVIDER: 'serpapi',
      QUOTA_SERP_LIMIT: '100',
      QUOTA_SERP_WINDOW: 'month',
      QUOTA_ALERT_THRESHOLDS: '50,75,90',
    });
    const svc = new QuotaAlertService({ config, mailer, log: silentLog, now: () => new Date(day) });

    await svc.record('serp', 49);
    expect(mailer.outbox).toHaveLength(0);

    // Crosses 50% -> sends once to each alert email
    await svc.record('serp', 1);
    expect(mailer.outbox).toHaveLength(2);
    expect(mailer.outbox[0]).toMatchObject({ to: 'owner@gmail.com' });
    expect(mailer.outbox[0]!.subject).toContain('at 50% (50 searches left)');
    expect(mailer.outbox[1]).toMatchObject({ to: 'ops@company.com' });

    // Stays above 50% without crossing 75% -> no repeat alert
    await svc.record('serp', 10);
    expect(mailer.outbox).toHaveLength(2);

    // Jumps across 75% and 90% -> fires 90% alert once (not duplicate 75% + 90%)
    await svc.record('serp', 32);
    expect(mailer.outbox).toHaveLength(4);
    expect(mailer.outbox[2]!.subject).toContain('at 92% (8 searches left)');

    // Live SerpApi sync: 16/250 shows exact real usage without triggering a fake 75% alert
    const liveMailer = new MemoryMailer();
    const liveCfg = loadConfig({
      NODE_ENV: 'test',
      ALERT_EMAILS: 'owner@gmail.com',
      SERP_PROVIDER: 'serpapi',
      SERPAPI_API_KEY: 'test-key',
      QUOTA_SERP_LIMIT: '250',
    });
    const liveSvc = new QuotaAlertService({
      config: liveCfg,
      mailer: liveMailer,
      log: silentLog,
      fetchSerpAccount: async () => ({ used: 16, limit: 250, remaining: 234 }),
    });
    await liveSvc.sendTestAlert();
    expect(liveMailer.last()?.subject).toContain('All 3 Services Live Status');
    expect(liveMailer.last()?.subject).not.toContain('75%');
    expect(liveMailer.last()?.text).toContain('16 / 250 searches');
    expect(liveMailer.last()?.text).toContain('234 left');

    // Wrapper helpers count email sends without counting internal alert emails
    day = '2026-12-18T01:00:00.000Z';
    const smallLimit = loadConfig({ NODE_ENV: 'test', ALERT_EMAILS: 'owner@gmail.com', QUOTA_EMAIL_DAILY_LIMIT: '2' });
    const emailSvc = new QuotaAlertService({ config: smallLimit, mailer, log: silentLog, now: () => new Date(day) });
    const wrappedProvider = withEmailProviderQuota({ send: async () => ({ messageId: '<1@test>' }) }, emailSvc);
    await withMailerQuota(mailer, emailSvc).send({ to: 'u@example.com', subject: 'hi', text: 'hi' });
    expect(mailer.outbox.filter((m) => m.subject.includes('Alert'))).toHaveLength(5);
    await wrappedProvider.send({ to: 'p@example.com', replyTo: 'r@example.com', subject: 'o', text: 'o', headers: {} }, { idempotencyKey: 'k1' });
    expect(mailer.outbox.filter((m) => m.subject.includes('Alert'))).toHaveLength(6);
  });

  it('exposes live quotas and live status test endpoint only to verified operators', async () => {
    const h = await setup('memory', {
      config: {
        OPERATOR_EMAILS: 'ops@example.com',
        ALERT_EMAILS: 'personal@gmail.com',
        QUOTA_SERP_LIMIT: '250',
      },
    });
    const anon = h.newClient();
    const user = await h.signup('buyer@example.com');
    const ops = await h.signup('ops@example.com');
    await h.verifyEmail(ops, 'ops@example.com');

    expect((await anon.get('/api/operator/quotas')).statusCode).toBe(401);
    expect((await user.get('/api/operator/quotas')).statusCode).toBe(403);
    expect((await user.post('/api/operator/quotas/test', {})).statusCode).toBe(403);

    const snap = await ops.get('/api/operator/quotas');
    expect(snap.statusCode).toBe(200);
    expect(snap.json()).toMatchObject({
      recipients: ['personal@gmail.com'],
      thresholds: [50, 75, 90],
      quotas: expect.arrayContaining([expect.objectContaining({ key: 'serp', limit: 250, used: 0, remaining: 250 })]),
    });

    const testRes = await ops.post('/api/operator/quotas/test', {});
    expect(testRes.statusCode).toBe(200);
    expect(testRes.json()).toMatchObject({ ok: true, sentTo: ['personal@gmail.com'] });
    expect(h.mailer.last()).toMatchObject({ to: 'personal@gmail.com' });
    expect(h.mailer.last()?.subject).toContain('Quota Check');
    expect(h.mailer.last()?.subject).toContain('All 3 Services Live Status');
    expect(h.mailer.last()?.text).toContain('0 / 250 searches');
  });
});

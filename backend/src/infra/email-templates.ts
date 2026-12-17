import { formatPrice, type LedgerCurrency } from '@linktuno/core';

export interface RenderedEmail {
  subject: string;
  text: string;
  html: string;
}

const FONT = "-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif";

/** Escapes HTML special characters in untrusted or dynamic strings before interpolation. */
export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** Allows only http/https URLs in email anchors and escapes attribute characters. */
export function safeHttpUrl(url: string): string {
  const trimmed = url.trim();
  if (!trimmed) return '#';
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return '#';
    return escapeHtml(trimmed);
  } catch {
    return '#';
  }
}

interface ShellOptions {
  brandName: string;
  badge?: string;
  preheader: string;
  title: string;
  bodyHtml: string;
  ctaLabel: string;
  ctaUrl: string;
  ctaHint?: string;
  footerHtml: string;
}

function renderShell(opts: ShellOptions): string {
  const brand = escapeHtml(opts.brandName);
  const badge = opts.badge
    ? `<span style="display:inline-block;padding:4px 10px;border-radius:999px;background:#eff6ff;color:#1d4ed8;font-size:12px;font-weight:600;border:1px solid #dbeafe;">${escapeHtml(opts.badge)}</span>`
    : '';
  const ctaHref = safeHttpUrl(opts.ctaUrl);
  const hint = opts.ctaHint
    ? `<p style="margin:12px 0 0;font-size:13px;line-height:20px;color:#64748b;">${escapeHtml(opts.ctaHint)}</p>`
    : '';

  return [
    '<!doctype html>',
    '<html lang="en">',
    '<head>',
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width,initial-scale=1">',
    `<title>${escapeHtml(opts.title)}</title>`,
    '</head>',
    `<body style="margin:0;padding:0;background-color:#f8fafc;color:#0f172a;font-family:${FONT};-webkit-font-smoothing:antialiased;">`,
    `<div style="display:none;max-height:0;overflow:hidden;opacity:0;color:transparent;">${escapeHtml(opts.preheader)}</div>`,
    '<table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="background-color:#f8fafc;padding:28px 14px;">',
    '<tr><td align="center">',
    '<table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="max-width:580px;background-color:#ffffff;border:1px solid #e2e8f0;border-radius:12px;overflow:hidden;">',
    // Header bar
    '<tr><td style="padding:20px 28px;border-bottom:1px solid #f1f5f9;">',
    '<table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0"><tr>',
    '<td style="vertical-align:middle;">',
    '<span style="display:inline-block;width:24px;height:24px;line-height:24px;text-align:center;border-radius:6px;background-color:#2563eb;color:#ffffff;font-weight:700;font-size:13px;vertical-align:middle;margin-right:8px;">L</span>',
    `<span style="font-size:16px;font-weight:700;color:#0f172a;vertical-align:middle;letter-spacing:-0.01em;">${brand}</span>`,
    '</td>',
    `<td align="right" style="vertical-align:middle;">${badge}</td>`,
    '</tr></table>',
    '</td></tr>',
    // Main card body
    '<tr><td style="padding:28px;">',
    `<h1 style="margin:0 0 14px;font-size:20px;line-height:28px;font-weight:700;color:#0f172a;">${escapeHtml(opts.title)}</h1>`,
    opts.bodyHtml,
    '<div style="margin:24px 0 8px;">',
    `<a href="${ctaHref}" target="_blank" rel="noopener noreferrer" style="display:inline-block;padding:12px 22px;background-color:#2563eb;color:#ffffff;text-decoration:none;font-size:14px;font-weight:600;border-radius:8px;">${escapeHtml(opts.ctaLabel)}</a>`,
    '</div>',
    hint,
    '</td></tr>',
    // Footer
    '<tr><td style="padding:18px 28px;background-color:#f8fafc;border-top:1px solid #f1f5f9;font-size:12px;line-height:19px;color:#64748b;">',
    opts.footerHtml,
    '</td></tr>',
    '</table>',
    '</td></tr>',
    '</table>',
    '</body>',
    '</html>',
  ].join('');
}

export function renderVerifyEmail(input: { appName: string; verifyUrl: string; supportEmail?: string | undefined }): RenderedEmail {
  const subject = `Confirm your email for ${input.appName}`;
  const supportHtml = input.supportEmail
    ? `Need help? Write to <a href="mailto:${escapeHtml(input.supportEmail)}" style="color:#475569;text-decoration:underline;">${escapeHtml(input.supportEmail)}</a>.`
    : '';
  const text = [
    `Welcome to ${input.appName}.`,
    '',
    'Confirm your email address (link valid for 24 hours):',
    input.verifyUrl,
    '',
    'Verified email is required before you can send outreach.',
  ].join('\n');

  const bodyHtml = [
    `<p style="margin:0 0 14px;font-size:15px;line-height:23px;color:#334155;">Welcome to <strong>${escapeHtml(input.appName)}</strong>. Confirm your email address so you can verify your domain and send guest-post or link-exchange outreach.</p>`,
    '<p style="margin:0;font-size:14px;line-height:22px;color:#475569;">This confirmation link stays valid for <strong>24 hours</strong>.</p>',
  ].join('');

  const footerHtml = [
    `<p style="margin:0 0 6px;">If the button doesn&apos;t work, paste this link into your browser:<br><a href="${safeHttpUrl(input.verifyUrl)}" style="color:#2563eb;word-break:break-all;">${escapeHtml(input.verifyUrl)}</a></p>`,
    supportHtml ? `<p style="margin:6px 0 0;">${supportHtml}</p>` : '',
  ].join('');

  return {
    subject,
    text,
    html: renderShell({
      brandName: input.appName,
      badge: 'Account Verification',
      preheader: `Confirm your email address to start sending outreach with ${input.appName}.`,
      title: 'Confirm your email address',
      bodyHtml,
      ctaLabel: 'Confirm email address',
      ctaUrl: input.verifyUrl,
      footerHtml,
    }),
  };
}

export function renderResetPasswordEmail(input: { appName: string; resetUrl: string; supportEmail?: string | undefined }): RenderedEmail {
  const subject = `Reset your ${input.appName} password`;
  const supportHtml = input.supportEmail
    ? `Questions? Write to <a href="mailto:${escapeHtml(input.supportEmail)}" style="color:#475569;text-decoration:underline;">${escapeHtml(input.supportEmail)}</a>.`
    : '';
  const text = [
    'Someone asked to reset the password for this account.',
    '',
    'Choose a new password (link valid for 1 hour):',
    input.resetUrl,
    '',
    "If this wasn't you, ignore this email: your password stays the same.",
  ].join('\n');

  const bodyHtml = [
    '<p style="margin:0 0 14px;font-size:15px;line-height:23px;color:#334155;">We received a request to reset the password for your account. Click the button below to choose a new password.</p>',
    '<p style="margin:0;font-size:14px;line-height:22px;color:#475569;">This link is valid for <strong>1 hour</strong>. If you didn&apos;t ask for a reset, you can safely ignore this email.</p>',
  ].join('');

  const footerHtml = [
    `<p style="margin:0 0 6px;">If the button doesn&apos;t work, paste this link into your browser:<br><a href="${safeHttpUrl(input.resetUrl)}" style="color:#2563eb;word-break:break-all;">${escapeHtml(input.resetUrl)}</a></p>`,
    supportHtml ? `<p style="margin:6px 0 0;">${supportHtml}</p>` : '',
  ].join('');

  return {
    subject,
    text,
    html: renderShell({
      brandName: input.appName,
      badge: 'Password Reset',
      preheader: `Reset your ${input.appName} password (valid for 1 hour).`,
      title: 'Reset your password',
      bodyHtml,
      ctaLabel: 'Reset password',
      ctaUrl: input.resetUrl,
      footerHtml,
    }),
  };
}

export interface OutreachEmailInput {
  kind: 'paid' | 'exchange' | 'free';
  site: string;
  targetDomain: string;
  targetUrl: string;
  exchangeUrls: readonly string[];
  pitchTopics: readonly string[];
  sampleUrls: readonly string[];
  anchorText?: string | null | undefined;
  articleBrief?: string | null | undefined;
  replyUrl: string;
  unsubUrl: string;
  platformName: string;
  platformAddress: string;
  supportEmail?: string | undefined;
}

function detailRow(label: string, valueHtml: string): string {
  return `<tr><td style="padding:6px 0;vertical-align:top;width:130px;font-size:12.5px;font-weight:600;color:#64748b;">${escapeHtml(label)}</td><td style="padding:6px 0;vertical-align:top;font-size:13.5px;line-height:20px;color:#0f172a;">${valueHtml}</td></tr>`;
}

export function renderOutreachEmail(input: OutreachEmailInput): RenderedEmail {
  const { kind, site, targetDomain, targetUrl, exchangeUrls, pitchTopics, sampleUrls, anchorText, articleBrief, replyUrl, unsubUrl, platformName, platformAddress, supportEmail } = input;

  let badge: string;
  let title: string;
  let subject: string;
  let askText: string;
  let askHtml: string;

  if (kind === 'exchange') {
    badge = 'Link Exchange Proposal';
    title = `Link exchange with ${site}`;
    subject = `Link exchange proposal: ${site} & ${targetDomain}`;
    askText = `We would like to propose a peer link exchange: you link to the page below and ${site} links back to you from one of these verified pages:\n${exchangeUrls.map((u) => `- ${u}`).join('\n')}`;
    askHtml = `We would love to propose a peer link exchange: you link to the reference page below on <strong>${escapeHtml(site)}</strong>, and in return we link back to ${escapeHtml(targetDomain)} from one of the verified pages listed below.`;
  } else if (kind === 'free') {
    badge = 'Guest Article Pitch';
    title = `Guest article idea for ${targetDomain}`;
    subject = `Editorial guest article pitch for ${targetDomain}`;
    const topicsBlock = pitchTopics.map((t, i) => `${i + 1}. ${t}`).join('\n');
    const samplesBlock = sampleUrls.length > 0 ? `\n\nWriting samples from ${site}:\n${sampleUrls.map((u) => `- ${u}`).join('\n')}` : '';
    askText = `Would you be open to an original, practical guest article contributed for your readers? Proposed topic angles:\n${topicsBlock}${samplesBlock}`;
    askHtml = `Would you be open to publishing an original, non-promotional guest article for your readers at <strong>${escapeHtml(targetDomain)}</strong>? Here are the proposed headlines prepared for your editorial team:`;
  } else {
    badge = 'Sponsored Placement Enquiry';
    title = `Placement enquiry for ${targetDomain}`;
    subject = `Sponsored post enquiry for ${targetDomain}`;
    askText = 'Do you accept sponsored posts or listicle placements? If so, what is your price for a placement that links to the page below?';
    askHtml = `Do you accept sponsored guest posts or listicle placements on <strong>${escapeHtml(targetDomain)}</strong>? If so, we would love to know your rate for a placement referencing the page below.`;
  }
  subject = subject.slice(0, 200);

  const extraLines: string[] = [];
  if (anchorText?.trim()) extraLines.push(`Preferred anchor text: ${anchorText.trim()}`);
  if (articleBrief?.trim()) extraLines.push(`Notes / brief: ${articleBrief.trim()}`);
  const extraText = extraLines.length > 0 ? `\n${extraLines.join('\n')}` : '';

  const text = [
    'Hello,',
    '',
    `I am writing on behalf of ${site} through ${platformName}. We found ${targetDomain} while looking for relevant sites in the same field.`,
    '',
    askText,
    '',
    `Reference page on ${site}: ${targetUrl}`,
    ...(extraText ? [extraText.trim()] : []),
    '',
    `Respond in one click (send your rate, accept a swap/topic, or decline): ${replyUrl}`,
    'Or simply reply to this email with your rate or conditions, or a short "no thanks".',
    '',
    `Thanks,\n${platformName}, for ${site}`,
    '',
    '--',
    `${platformName} · ${platformAddress}`,
    ...(supportEmail ? [`Questions about this email? ${supportEmail}`] : []),
    `Not interested? Opt out here and we will not contact you again: ${unsubUrl}`,
  ].join('\n');

  const detailRows: string[] = [
    detailRow('Client website', `<strong>${escapeHtml(site)}</strong>`),
    detailRow('Reference page', `<a href="${safeHttpUrl(targetUrl)}" target="_blank" rel="noopener noreferrer" style="color:#2563eb;word-break:break-all;text-decoration:underline;">${escapeHtml(targetUrl)}</a>`),
  ];

  if (kind === 'exchange' && exchangeUrls.length > 0) {
    const list = exchangeUrls
      .map((u) => `<li style="margin:2px 0;"><a href="${safeHttpUrl(u)}" target="_blank" rel="noopener noreferrer" style="color:#2563eb;word-break:break-all;">${escapeHtml(u)}</a></li>`)
      .join('');
    detailRows.push(detailRow('Pages offered', `<ul style="margin:0;padding-left:18px;">${list}</ul>`));
  }

  if (kind === 'free' && pitchTopics.length > 0) {
    const list = pitchTopics.map((t) => `<li style="margin:3px 0;">${escapeHtml(t)}</li>`).join('');
    detailRows.push(detailRow('Proposed topics', `<ol style="margin:0;padding-left:18px;">${list}</ol>`));
  }

  if (kind === 'free' && sampleUrls.length > 0) {
    const list = sampleUrls
      .map((u) => `<li style="margin:2px 0;"><a href="${safeHttpUrl(u)}" target="_blank" rel="noopener noreferrer" style="color:#2563eb;word-break:break-all;">${escapeHtml(u)}</a></li>`)
      .join('');
    detailRows.push(detailRow('Writing samples', `<ul style="margin:0;padding-left:18px;">${list}</ul>`));
  }

  if (anchorText?.trim()) detailRows.push(detailRow('Preferred anchor', escapeHtml(anchorText.trim())));
  if (articleBrief?.trim()) detailRows.push(detailRow('Notes / brief', escapeHtml(articleBrief.trim())));

  const bodyHtml = [
    '<p style="margin:0 0 12px;font-size:15px;line-height:23px;color:#334155;">Hello,</p>',
    `<p style="margin:0 0 12px;font-size:15px;line-height:23px;color:#334155;">I am writing on behalf of <strong>${escapeHtml(site)}</strong> through ${escapeHtml(platformName)}. We found <strong>${escapeHtml(targetDomain)}</strong> while researching relevant sites in the same space.</p>`,
    `<p style="margin:0 0 18px;font-size:15px;line-height:23px;color:#334155;">${askHtml}</p>`,
    '<table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="background-color:#f8fafc;border:1px solid #e2e8f0;border-radius:10px;">',
    `<tr><td style="padding:14px 16px;"><table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0">${detailRows.join('')}</table></td></tr>`,
    '</table>',
  ].join('');

  const supportLine = supportEmail
    ? `Questions? <a href="mailto:${escapeHtml(supportEmail)}" style="color:#475569;text-decoration:underline;">${escapeHtml(supportEmail)}</a> · `
    : '';

  const footerHtml = [
    `<p style="margin:0 0 6px;">Sent by <strong>${escapeHtml(platformName)}</strong> on behalf of ${escapeHtml(site)} · ${escapeHtml(platformAddress)}</p>`,
    `<p style="margin:0;">${supportLine}Not interested? <a href="${safeHttpUrl(unsubUrl)}" style="color:#475569;text-decoration:underline;">Opt out here</a> and we will not contact you again.</p>`,
  ].join('');

  return {
    subject,
    text,
    html: renderShell({
      brandName: platformName,
      badge,
      preheader: `${badge} from ${site} via ${platformName}.`,
      title,
      bodyHtml,
      ctaLabel: 'Respond in 1 Click →',
      ctaUrl: replyUrl,
      ctaHint: 'Share your rate, accept the collaboration, or decline in 10 seconds — or simply reply directly to this email.',
      footerHtml,
    }),
  };
}

export interface QuotaAlertEmailInput {
  serviceLabel: string;
  unit: string;
  windowLabel: string;
  used: number;
  limit: number;
  remaining: number;
  pct: number;
  threshold: number;
  dashboardUrl: string;
  platformName?: string;
}

export function renderQuotaAlertEmail(input: QuotaAlertEmailInput): RenderedEmail {
  const platformName = input.platformName ?? 'Linktuno';
  const pctClamped = Math.max(0, Math.min(100, Math.round(input.pct)));
  const isCritical = input.threshold >= 90;
  const barColor = isCritical ? '#dc2626' : input.threshold >= 75 ? '#ea580c' : '#d97706';
  const badge = isCritical ? `Critical · ${input.threshold}% Limit` : `Quota Alert · ${input.threshold}%`;

  const subject = `[${platformName} Alert] ${input.serviceLabel} at ${input.pct}% (${input.remaining.toLocaleString('en-US')} ${input.unit} left)`;
  const text = [
    `${input.serviceLabel} crossed ${input.threshold}% of your free-tier limit (${input.windowLabel}).`,
    '',
    `Used:      ${input.used} / ${input.limit} ${input.unit} (${input.pct}%)`,
    `Remaining: ${input.remaining} ${input.unit}`,
    '',
    `View live quotas: ${input.dashboardUrl}`,
  ].join('\n');

  const bodyHtml = [
    `<p style="margin:0 0 14px;font-size:15px;line-height:23px;color:#334155;">Your <strong>${escapeHtml(input.serviceLabel)}</strong> usage (${escapeHtml(input.windowLabel)}) has crossed the <strong>${input.threshold}%</strong> alert threshold.</p>`,
    '<div style="background-color:#e2e8f0;border-radius:99px;height:10px;overflow:hidden;margin:0 0 16px;">',
    `<div style="background-color:${barColor};height:10px;width:${pctClamped}%;border-radius:99px;"></div>`,
    '</div>',
    '<table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="background-color:#f8fafc;border:1px solid #e2e8f0;border-radius:10px;">',
    '<tr><td style="padding:14px 16px;"><table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0">',
    detailRow('Used', `<strong>${input.used.toLocaleString('en-US')} / ${input.limit.toLocaleString('en-US')} ${escapeHtml(input.unit)} (${input.pct}%)</strong>`),
    detailRow('Remaining', `<strong>${input.remaining.toLocaleString('en-US')} ${escapeHtml(input.unit)}</strong>`),
    detailRow('Reset window', escapeHtml(input.windowLabel)),
    '</table></td></tr></table>',
  ].join('');

  return {
    subject,
    text,
    html: renderShell({
      brandName: platformName,
      badge,
      preheader: `${input.serviceLabel}: ${input.remaining} ${input.unit} remaining (${input.pct}% used).`,
      title: `${input.serviceLabel}: ${input.remaining.toLocaleString('en-US')} ${input.unit} left`,
      bodyHtml,
      ctaLabel: 'Open Quota Meter',
      ctaUrl: input.dashboardUrl,
      ctaHint: 'Update limits in Render/env vars when you upgrade a provider tier.',
      footerHtml: `<p style="margin:0;">Automated quota monitor · <strong>${escapeHtml(platformName)}</strong></p>`,
    }),
  };
}

export interface QuotaStatusEmailItem {
  serviceLabel: string;
  unit: string;
  windowLabel: string;
  used: number;
  limit: number;
  remaining: number;
  pct: number;
  level: 'ok' | 'warn50' | 'warn75' | 'critical90';
}

export function renderQuotaStatusEmail(input: {
  quotas: QuotaStatusEmailItem[];
  thresholds: number[];
  dashboardUrl: string;
  platformName?: string;
}): RenderedEmail {
  const platformName = input.platformName ?? 'Linktuno';
  const summary =
    input.quotas.length > 0
      ? input.quotas.map((q) => `${q.serviceLabel} ${q.used}/${q.limit}`).join(' · ')
      : 'Live free-tier summary';

  const subject =
    input.quotas.length > 0
      ? `[${platformName} Quota Check] All ${input.quotas.length} Services Live Status`
      : `[${platformName} Quota Check] Live Free-Tier Status`;
  const text = [
    `Live Free-Tier Quota Summary (${platformName})`,
    '',
    ...input.quotas.map((q) => `- ${q.serviceLabel} (${q.windowLabel}): ${q.used} / ${q.limit} ${q.unit} (${q.pct}%, ${q.remaining} left)`),
    '',
    `Automatic alert emails will trigger at: ${input.thresholds.join('%, ')}%`,
    `View live quotas: ${input.dashboardUrl}`,
  ].join('\n');

  const colorFor = (level: QuotaStatusEmailItem['level']) =>
    level === 'critical90' ? '#dc2626' : level === 'warn75' ? '#ea580c' : level === 'warn50' ? '#d97706' : '#059669';

  const rowsHtml = input.quotas
    .map((q) => {
      const pct = Math.max(0, Math.min(100, Math.round(q.pct)));
      return [
        '<div style="padding:10px 0;border-bottom:1px solid #e2e8f0;">',
        `<div style="font-size:14px;color:#0f172a;margin-bottom:6px;"><strong>${escapeHtml(q.serviceLabel)}</strong> <span style="color:#64748b;font-size:12px;">(${escapeHtml(q.windowLabel)})</span></div>`,
        `<div style="font-size:13px;color:#334155;margin-bottom:6px;">${q.used.toLocaleString('en-US')} / ${q.limit.toLocaleString('en-US')} ${escapeHtml(q.unit)} · <strong>${q.remaining.toLocaleString('en-US')} left (${q.pct}%)</strong></div>`,
        '<div style="background-color:#e2e8f0;border-radius:99px;height:8px;overflow:hidden;">',
        `<div style="background-color:${colorFor(q.level)};height:8px;width:${pct}%;border-radius:99px;"></div>`,
        '</div>',
        '</div>',
      ].join('');
    })
    .join('');

  const bodyHtml = [
    '<p style="margin:0 0 14px;font-size:15px;line-height:23px;color:#334155;">Here is your current live free-tier usage across connected services:</p>',
    '<div style="background-color:#f8fafc;border:1px solid #e2e8f0;border-radius:10px;padding:6px 16px;">',
    rowsHtml || '<p style="margin:10px 0;color:#64748b;">No quota counters enabled.</p>',
    '</div>',
    `<p style="margin:14px 0 0;font-size:13px;color:#64748b;">Automatic warning alerts fire once per period at <strong>${escapeHtml(input.thresholds.join('%, '))}%</strong> usage.</p>`,
  ].join('');

  return {
    subject,
    text,
    html: renderShell({
      brandName: platformName,
      badge: 'Live Quota Check',
      preheader: summary,
      title: 'Live Free-Tier Quotas',
      bodyHtml,
      ctaLabel: 'Open Quota Meter',
      ctaUrl: input.dashboardUrl,
      ctaHint: 'Update thresholds or limits anytime in .env / Render.',
      footerHtml: `<p style="margin:0;">Quota test verification · <strong>${escapeHtml(platformName)}</strong></p>`,
    }),
  };
}

/** Transactional buyer notification sent automatically when a publisher or operator quotes an order. */
export function renderQuoteReadyEmail(input: {
  appName: string;
  publisherDomain: string;
  kind: 'paid' | 'exchange' | 'free';
  currency: LedgerCurrency;
  publisherPriceMinor: number | null;
  feeMinor: number | null;
  totalMinor: number | null;
  orderUrl: string;
  note?: string | null | undefined;
  supportEmail?: string | undefined;
}): RenderedEmail {
  const isPaid = input.kind === 'paid';
  const totalFormatted = isPaid && input.totalMinor !== null ? formatPrice(input.totalMinor, input.currency) : null;
  const priceFormatted = isPaid && input.publisherPriceMinor !== null ? formatPrice(input.publisherPriceMinor, input.currency) : null;
  const feeFormatted = isPaid && input.feeMinor !== null ? formatPrice(input.feeMinor, input.currency) : null;

  const subject = isPaid && totalFormatted
    ? `Quote ready from ${input.publisherDomain} (${totalFormatted})`
    : `${input.publisherDomain} accepted your ${input.kind === 'exchange' ? 'link exchange' : 'editorial pitch'}`;

  const textLines = [
    `${input.publisherDomain} responded to your ${input.appName} request.`,
    '',
    ...(isPaid && priceFormatted && feeFormatted && totalFormatted
      ? [
          `Publisher price: ${priceFormatted}`,
          `${input.appName} fee: ${feeFormatted}`,
          `Total due: ${totalFormatted}`,
        ]
      : [`Placement fee: $0 (${input.kind === 'exchange' ? 'Link exchange' : 'Free editorial'})`]),
    ...(input.note ? ['', `Note: ${input.note}`] : []),
    '',
    isPaid ? `Review & pay with escrow protection: ${input.orderUrl}` : `Review & confirm collaboration: ${input.orderUrl}`,
  ];

  const rows: string[] = [];
  if (isPaid && priceFormatted && feeFormatted && totalFormatted) {
    rows.push(
      `<p style="margin:0 0 6px;font-size:14px;color:#334155;"><strong>Publisher price:</strong> ${escapeHtml(priceFormatted)}</p>`,
      `<p style="margin:0 0 6px;font-size:14px;color:#334155;"><strong>${escapeHtml(input.appName)} fee:</strong> ${escapeHtml(feeFormatted)}</p>`,
      `<p style="margin:0;font-size:15px;color:#0f172a;"><strong>You pay:</strong> ${escapeHtml(totalFormatted)}</p>`,
    );
  } else {
    rows.push(
      `<p style="margin:0;font-size:14px;color:#0f172a;"><strong>Type:</strong> ${input.kind === 'exchange' ? 'Peer link exchange (no fee)' : 'Free editorial guest article (no fee)'}</p>`,
    );
  }

  const bodyHtml = [
    `<p style="margin:0 0 14px;font-size:15px;line-height:23px;color:#334155;"><strong>${escapeHtml(input.publisherDomain)}</strong> reviewed your request and is ready to move forward.</p>`,
    `<div style="background-color:#f8fafc;border:1px solid #e2e8f0;border-radius:10px;padding:12px 16px;margin-bottom:14px;">${rows.join('')}</div>`,
    ...(input.note ? [`<p style="margin:0 0 12px;font-size:14px;line-height:21px;color:#475569;"><strong>Note from publisher:</strong> ${escapeHtml(input.note)}</p>`] : []),
    `<p style="margin:0;font-size:13px;line-height:20px;color:#64748b;">${isPaid ? 'Nothing is released to the publisher until our automated check confirms your live link.' : 'Confirm the collaboration to lock in publication.'}</p>`,
  ].join('');

  const supportHtml = input.supportEmail
    ? `Questions? Reply or write to <a href="mailto:${escapeHtml(input.supportEmail)}" style="color:#475569;text-decoration:underline;">${escapeHtml(input.supportEmail)}</a>.`
    : '';

  return {
    subject,
    text: textLines.join('\n'),
    html: renderShell({
      brandName: input.appName,
      badge: 'Quote Ready',
      preheader: subject,
      title: `${input.publisherDomain} is ready`,
      bodyHtml,
      ctaLabel: isPaid && totalFormatted ? `Review & Pay ${totalFormatted}` : 'Confirm collaboration',
      ctaUrl: input.orderUrl,
      ctaHint: 'Protected by Linktuno escrow & live link verification.',
      footerHtml: supportHtml ? `<p style="margin:0;">${supportHtml}</p>` : `<p style="margin:0;">${escapeHtml(input.appName)}</p>`,
    }),
  };
}

/** 2nd automatic publisher email sent as soon as the buyer funds escrow (`held`). */
export function renderOrderApprovedEmail(input: {
  appName: string;
  platformAddress: string;
  buyerDomain: string;
  targetDomain: string;
  kind: 'paid' | 'exchange' | 'free';
  currency: LedgerCurrency;
  publisherPriceMinor: number | null;
  targetUrl: string;
  anchorText?: string | null | undefined;
  articleBrief?: string | null | undefined;
  replyUrl: string;
  unsubUrl: string;
  supportEmail?: string | undefined;
}): RenderedEmail {
  const isPaid = input.kind === 'paid';
  const payout = isPaid && input.publisherPriceMinor !== null ? formatPrice(input.publisherPriceMinor, input.currency) : null;
  const subject = payout
    ? `Escrow funded (${payout}) — ready to publish for ${input.buyerDomain}`
    : `Approved! Ready to publish collaboration for ${input.buyerDomain}`;

  const textLines = [
    `Good news — ${input.buyerDomain} approved your quote${payout ? ` and locked ${payout} in escrow` : ''}.`,
    '',
    `Target site: ${input.targetDomain}`,
    `Link to include: ${input.targetUrl}`,
    ...(input.anchorText ? [`Requested anchor text: ${input.anchorText}`] : []),
    ...(input.articleBrief ? ['', `Brief / draft:\n${input.articleBrief}`] : []),
    '',
    `Once published, submit your live article URL in 1 click (no login needed): ${input.replyUrl}`,
    '',
    payout ? `Payout of ${payout} unlocks as soon as our automated check verifies your live page.` : '',
    `-- ${input.appName} (${input.platformAddress}) · Opt out: ${input.unsubUrl}`,
  ].filter(Boolean);

  const details: string[] = [
    `<p style="margin:0 0 6px;font-size:14px;color:#334155;"><strong>Link to place:</strong> <a href="${safeHttpUrl(input.targetUrl)}" style="color:#2563eb;word-break:break-all;">${escapeHtml(input.targetUrl)}</a></p>`,
    ...(input.anchorText ? [`<p style="margin:0 0 6px;font-size:14px;color:#334155;"><strong>Anchor text:</strong> &ldquo;${escapeHtml(input.anchorText)}&rdquo;</p>`] : []),
    ...(payout ? [`<p style="margin:0;font-size:14px;color:#0f172a;"><strong>Your locked payout:</strong> ${escapeHtml(payout)}</p>`] : []),
  ];

  const bodyHtml = [
    `<p style="margin:0 0 14px;font-size:15px;line-height:23px;color:#334155;"><strong>${escapeHtml(input.buyerDomain)}</strong> has approved the placement${payout ? ` and locked <strong>${escapeHtml(payout)}</strong> in ${escapeHtml(input.appName)} escrow` : ''}.</p>`,
    `<div style="background-color:#f8fafc;border:1px solid #e2e8f0;border-radius:10px;padding:12px 16px;margin-bottom:14px;">${details.join('')}</div>`,
    ...(input.articleBrief
      ? [`<p style="margin:0 0 14px;font-size:14px;line-height:22px;color:#475569;white-space:pre-wrap;"><strong>Brief / draft:</strong><br>${escapeHtml(input.articleBrief)}</p>`]
      : []),
    `<p style="margin:0;font-size:13px;line-height:20px;color:#64748b;">When your article is live, click the button below to paste your published URL (no account needed).</p>`,
  ].join('');

  const supportHtml = input.supportEmail
    ? ` · <a href="mailto:${escapeHtml(input.supportEmail)}" style="color:#475569;text-decoration:underline;">${escapeHtml(input.supportEmail)}</a>`
    : '';

  return {
    subject,
    text: textLines.join('\n'),
    html: renderShell({
      brandName: input.appName,
      badge: 'Escrow Funded · Ready to Publish',
      preheader: subject,
      title: `Approved for ${input.targetDomain}`,
      bodyHtml,
      ctaLabel: 'Publish & Submit Live URL',
      ctaUrl: input.replyUrl,
      ctaHint: 'No login required — paste your live article URL and payout details.',
      footerHtml: `<p style="margin:0;">Sent on behalf of ${escapeHtml(input.buyerDomain)} via ${escapeHtml(input.appName)} · ${escapeHtml(input.platformAddress)}${supportHtml} · <a href="${safeHttpUrl(input.unsubUrl)}" style="color:#475569;text-decoration:underline;">Opt out</a></p>`,
    }),
  };
}

import { sanitizeScraped } from './sanitize';

export const MERGE_FIELDS = ['target_domain', 'user_site', 'price', 'currency', 'exchange_links', 'sender_name'] as const;
export type MergeField = (typeof MERGE_FIELDS)[number];

export const SUBJECT_MAX = 150;
export const BODY_MAX = 3000;
export const BODY_MAX_URLS = 3;

export const DEFAULT_TEMPLATE = {
  subject: 'Sponsored guest post opportunity for {{target_domain}}',
  body: `Hi,

I run {{user_site}} and enjoy the content on {{target_domain}}.

I'd like to publish a sponsored guest post on your site (with rel="sponsored" on any links) and can offer {{price}} {{currency}} for it.

{{exchange_links}}

If that interests you, just reply to this email and we can agree on a topic.

Thanks,
{{sender_name}}`,
} as const;

const FIELD_RE = /\{\{\s*([a-z_]+)\s*\}\}/g;
const URL_RE = /\bhttps?:\/\/[^\s]+/gi;
// eslint-disable-next-line no-control-regex
const CTRL = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g;

export interface TemplateInput {
  subject: string;
  body: string;
}

/** Validates the author-written template (before merge values are inserted). */
export function validateTemplate(t: TemplateInput): string[] {
  const errors: string[] = [];
  const subject = stripLineBreaks(t.subject);
  if (!subject.trim()) errors.push('Subject is required.');
  if (subject.length > SUBJECT_MAX) errors.push(`Subject must be ${SUBJECT_MAX} characters or fewer.`);
  if (!t.body.trim()) errors.push('Body is required.');
  if (t.body.length > BODY_MAX) errors.push(`Body must be ${BODY_MAX} characters or fewer.`);
  // Counts URLs typed by the author. Merge-inserted links ({{user_site}}, {{exchange_links}}) are validated separately.
  const urls = t.body.match(URL_RE) ?? [];
  if (urls.length > BODY_MAX_URLS) errors.push(`Body may contain at most ${BODY_MAX_URLS} links.`);
  for (const text of [t.subject, t.body]) {
    for (const m of text.matchAll(FIELD_RE)) {
      if (!(MERGE_FIELDS as readonly string[]).includes(m[1] as string)) errors.push(`Unknown merge field {{${m[1]}}}.`);
    }
  }
  return errors;
}

export function stripLineBreaks(s: string): string {
  return s.replace(/[\r\n\u2028\u2029]+/g, ' ');
}

/** Single pass substitution: inserted values are never re-scanned, so they cannot inject more merge fields. */
function substitute(template: string, values: Record<MergeField, string>, multiline: boolean): string {
  return template.replace(FIELD_RE, (_m, name: string) => {
    const raw = (values as Record<string, string | undefined>)[name];
    if (raw === undefined) return '';
    const clean = multiline ? raw.replace(CTRL, '') : stripLineBreaks(raw).replace(CTRL, '');
    return clean;
  });
}

export interface FooterInput {
  senderName: string;
  senderAddress: string;
  targetDomain: string;
  unsubscribeUrl: string;
}

/** Fixed footer the user cannot edit: identity, why received, unsubscribe. */
export function buildFooter(f: FooterInput): string {
  const name = sanitizeScraped(f.senderName, 120);
  const address = sanitizeScraped(f.senderAddress, 300);
  const domain = sanitizeScraped(f.targetDomain, 120);
  return [
    '--',
    `Sent by ${name}, ${address}.`,
    `You received this one-off message because ${domain} may accept sponsored guest posts. It was sent through Linktuno on behalf of ${name}.`,
    `Unsubscribe and never be contacted again: ${f.unsubscribeUrl}`,
  ].join('\n');
}

export interface RenderInput {
  template: TemplateInput;
  values: Record<MergeField, string>;
  footer: FooterInput;
}

export function renderEmail(input: RenderInput): { subject: string; text: string } {
  const errors = validateTemplate(input.template);
  if (errors.length > 0) throw new Error(`Invalid template: ${errors.join(' ')}`);
  const subject = substitute(stripLineBreaks(input.template.subject), input.values, false).trim().slice(0, SUBJECT_MAX);
  const body = substitute(input.template.body, input.values, true)
    .replace(/\r\n?/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  return { subject, text: `${body}\n\n${buildFooter(input.footer)}\n` };
}

/** Text inserted for {{exchange_links}}: empty when link exchange is off. */
export function exchangeLinksText(enabled: boolean, urls: string[]): string {
  const list = urls.map((u) => u.trim()).filter(Boolean);
  if (!enabled || list.length === 0) return '';
  return `If it helps, I'm also happy to link back to you in return from:\n${list.map((u) => `- ${u}`).join('\n')}`;
}

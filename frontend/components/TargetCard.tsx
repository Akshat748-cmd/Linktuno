import type { TargetView } from '@linktuno/shared-types';
import { formatContactLabel, SITE_TYPE_LABELS, TargetInsights } from './TargetInsights';

const GRADIENTS = [
  'linear-gradient(135deg,#3b82f6,#2563eb)',
  'linear-gradient(135deg,#6366f1,#4f46e5)',
  'linear-gradient(135deg,#0ea5e9,#0284c7)',
  'linear-gradient(135deg,#14b8a6,#0d9488)',
];

function gradientFor(domain: string): string {
  let h = 0;
  for (const ch of domain) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return GRADIENTS[h % GRADIENTS.length] as string;
}

function num(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

/** Real numbers only: a stat is shown when the vendor gave one, never invented. */
function Stats({ metrics }: { metrics: TargetView['metrics'] }) {
  const above = num(metrics['keywordsAbove']);
  const checked = num(metrics['keywordsChecked']);
  const rank = num(metrics['rank']);
  const spam = num(metrics['spamScore']);
  const date = typeof metrics['metricsDate'] === 'string' ? metrics['metricsDate'] : null;
  if (above === null && rank === null && spam === null) return null;
  return (
    <div className="t-stats">
      {above !== null && <span className="stat"><strong>{above}</strong>{checked ? ` of ${checked}` : ''} keywords rank above you</span>}
      {rank !== null && <span className="stat">Rank <strong>{Math.round(rank)}</strong></span>}
      {spam !== null && <span className="stat">Spam score <strong>{Math.round(spam)}%</strong></span>}
      {date && <span className="stat faint">data {date}</span>}
    </div>
  );
}

export function TargetCard({ target, index }: { target: TargetView; index: number }) {
  return (
    <article className="target glass" style={{ animationDelay: `${index * 90}ms` }}>
      <div className="avatar" style={{ background: gradientFor(target.domain) }} aria-hidden="true">{target.domain[0]}</div>
      <div className="t-body">
        <div className="t-domain">{target.domain}</div>
        <div className="t-title" title={target.title}>{target.title}</div>
        <Stats metrics={target.metrics} />
        <TargetInsights target={target} showIndustries={false} />
        <div className="t-meta">
          <span className={`chip ${target.siteType === 'listicle' ? 'accent' : ''}`}>
            {SITE_TYPE_LABELS[target.siteType] ?? 'Blog'}
          </span>
          <span className={`chip ${target.contactAvailable ? 'ok' : ''}`}>
            <span className="dot" />
            {formatContactLabel(target)}
          </span>
          {target.catalog?.acceptsPaid && target.catalog.paidPriceMinor !== null && (
            <span className="chip accent">
              Instant quote {target.catalog.currency === 'USD' ? '$' : '₹'}{Math.round(target.catalog.paidPriceMinor / 100)}
            </span>
          )}
          {target.acceptsGuestPosts === true && <span className="chip accent">Accepts guest posts</span>}
        </div>
      </div>
    </article>
  );
}

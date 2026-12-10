import type { TargetView } from '@linktuno/shared-types';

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

export function TargetCard({ target, index }: { target: TargetView; index: number }) {
  return (
    <article className="target glass" style={{ animationDelay: `${index * 90}ms` }}>
      <div className="avatar" style={{ background: gradientFor(target.domain) }} aria-hidden="true">{target.domain[0]}</div>
      <div className="t-body">
        <div className="t-domain">{target.domain}</div>
        <div className="t-title" title={target.title}>{target.title}</div>
        <div className="t-meta">
          <span className="chip">{target.categoryLabel}</span>
          <span className={`chip ${target.contactAvailable ? 'ok' : ''}`}>
            <span className="dot" />
            {target.contactAvailable ? 'Contact available' : 'No contact found'}
          </span>
          {target.acceptsGuestPosts === true && <span className="chip accent">Accepts guest posts</span>}
        </div>
      </div>
    </article>
  );
}

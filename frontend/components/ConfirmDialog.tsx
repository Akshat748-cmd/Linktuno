'use client';

import { useEffect, useRef } from 'react';

/** Small accessible confirm modal: Esc cancels, focus lands on the safe button, backdrop click cancels. */
export function ConfirmDialog(props: {
  title: string;
  children: React.ReactNode;
  confirmLabel: string;
  cancelLabel?: string;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const ref = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    ref.current?.focus();
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && props.onCancel();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [props]);
  return (
    <div className="scrim" onMouseDown={(e) => e.target === e.currentTarget && props.onCancel()}>
      <div className="modal glass" role="dialog" aria-modal="true" aria-labelledby="cd-title">
        <h3 id="cd-title">{props.title}</h3>
        <div className="cd-body">{props.children}</div>
        <div className="row" style={{ marginTop: 20 }}>
          <button ref={ref} className="btn btn-ghost" onClick={props.onCancel}>{props.cancelLabel ?? 'Cancel'}</button>
          <button className="btn btn-primary" onClick={props.onConfirm}>{props.confirmLabel}</button>
        </div>
      </div>
    </div>
  );
}

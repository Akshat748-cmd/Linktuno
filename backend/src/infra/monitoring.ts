import * as Sentry from '@sentry/node';
import type { Config } from '../config';

let enabled = false;

/**
 * Error monitoring, off unless SENTRY_DSN is set. Request bodies, cookies and user details are never attached
 * (PII collection is left at its default of off and `beforeSend` strips request data), because they can hold emails and tokens.
 */
export function initMonitoring(config: Pick<Config, 'SENTRY_DSN' | 'NODE_ENV'>, role: 'api' | 'worker'): boolean {
  if (!config.SENTRY_DSN || enabled) return enabled;
  Sentry.init({
    dsn: config.SENTRY_DSN,
    environment: config.NODE_ENV,
    tracesSampleRate: 0,
    initialScope: { tags: { role } },
    beforeSend(event) {
      delete event.request?.data;
      delete event.request?.cookies;
      delete event.request?.headers;
      return event;
    },
  });
  enabled = true;
  return true;
}

export function captureError(err: unknown, context: Record<string, string | undefined> = {}): void {
  if (!enabled) return;
  Sentry.withScope((scope) => {
    for (const [k, v] of Object.entries(context)) if (v) scope.setTag(k, v);
    Sentry.captureException(err);
  });
}

export async function flushMonitoring(timeoutMs = 2000): Promise<void> {
  if (enabled) await Sentry.flush(timeoutMs);
}

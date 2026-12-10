import type { AnalysisRunner } from '../analysis/runner';
import type { Queues } from './queues';

/**
 * API-side runner: enqueues work for the worker process. jobIds make enqueueing idempotent, so a double
 * click / retry never runs the same analysis twice. If Redis is down these reject and the caller returns 503.
 */
export class QueueRunner implements AnalysisRunner {
  constructor(private readonly queues: Queues) {}

  async start(id: string) {
    await this.queues.analysis.add('analyse', { analysisId: id }, this.queues.jobOptions(`analyse-${id}`));
  }
  async resume(id: string) {
    await this.queues.analysis.add('analyse', { analysisId: id }, this.queues.jobOptions(`resume-${id}`));
  }
  async enrichContacts(id: string) {
    await this.queues.contacts.add('enrich', { analysisId: id }, this.queues.jobOptions(`enrich-${id}`));
  }
}

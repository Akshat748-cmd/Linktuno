import type { SendDispatcher } from '../routes/sending';
import type { SendPipeline } from './send-pipeline';

/** Dev/test sender (no Redis): processes recipients one by one in the background, with simple retries. */
export class InlineSendDispatcher implements SendDispatcher {
  private chain: Promise<void> = Promise.resolve();
  constructor(
    private readonly pipeline: SendPipeline,
    private readonly log: { error: (o: unknown, m?: string) => void },
    private readonly retryDelayMs = 20,
  ) {}

  dispatch(ids: string[]): void {
    this.chain = this.chain.then(async () => {
      for (const id of ids) {
        for (let attempt = 1; attempt <= 3; attempt++) {
          try {
            await this.pipeline.process(id, { final: attempt === 3 });
            break;
          } catch (err) {
            this.log.error({ err, id, attempt }, 'inline send attempt failed');
            await new Promise((r) => setTimeout(r, this.retryDelayMs * attempt));
          }
        }
      }
    });
  }

  /** Test helper: resolves when everything dispatched so far has finished. */
  idle(): Promise<void> {
    return this.chain;
  }
}

import Anthropic from '@anthropic-ai/sdk';
import { LlmError, parseJsonLoose, type LlmProvider, type LlmRequest } from './llm';

/** The one SDK method we use, so tests can pass a fake. */
export interface ClaudeClientLike {
  beta: { messages: { create(params: Anthropic.Beta.MessageCreateParamsNonStreaming): Promise<Anthropic.Beta.BetaMessage> } };
}

export interface ClaudeOptions {
  apiKey?: string;
  /** Defaults to claude-haiku-5-5 for cost control. Set LLM_MODEL=claude-sonnet-5-5 or claude-opus-5-5 to override. */
  model?: string;
  client?: ClaudeClientLike;
}

export const CLAUDE_DEFAULT_MODEL = 'claude-haiku-5-5';

/**
 * Claude through the official SDK. Small extraction/classification jobs, so effort is `low`.
 * Server-side `fallbacks: "default"` is on: if a safety classifier declines, the API re-runs the request on a
 * fallback model inside the same call instead of failing the analysis.
 */
export class ClaudeLlmProvider implements LlmProvider {
  readonly name = 'claude';
  private readonly client: ClaudeClientLike;
  private readonly model: string;

  constructor(opts: ClaudeOptions) {
    this.model = opts.model ?? CLAUDE_DEFAULT_MODEL;
    this.client = opts.client ?? (new Anthropic({ apiKey: opts.apiKey }) as unknown as ClaudeClientLike);
  }

  async generateJson(req: LlmRequest): Promise<unknown> {
    let res: Anthropic.Beta.BetaMessage;
    try {
      res = await this.client.beta.messages.create({
        model: this.model,
        max_tokens: req.maxTokens ?? 4000,
        betas: ['server-side-fallback-2026-07-01'],
        fallbacks: 'default',
        output_config: { effort: 'low' },
        system: req.system,
        messages: [{ role: 'user', content: req.user }],
      });
    } catch (err) {
      // The SDK already retried rate limits and 5xx; what reaches here is final.
      throw new LlmError('REQUEST_FAILED', err instanceof Anthropic.APIError ? `Claude API error ${err.status ?? ''}` : 'Claude request failed', { cause: err });
    }
    if (res.stop_reason === 'refusal') throw new LlmError('REFUSED', 'The model declined this request.');
    const text = res.content
      .filter((b): b is Anthropic.Beta.BetaTextBlock => b.type === 'text')
      .map((b) => b.text)
      .join('')
      .trim();
    if (!text) throw new LlmError('EMPTY', 'The model returned no text.');
    return parseJsonLoose(text);
  }
}

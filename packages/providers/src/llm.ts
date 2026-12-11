export type LlmErrorCode = 'REQUEST_FAILED' | 'REFUSED' | 'EMPTY' | 'INVALID_JSON' | 'INVALID_OUTPUT';

export class LlmError extends Error {
  constructor(
    readonly code: LlmErrorCode,
    message: string,
    options?: { cause?: unknown },
  ) {
    super(message, options);
    this.name = 'LlmError';
  }
}

export interface LlmRequest {
  /** Fixed instructions written by us. Never put scraped text here. */
  system: string;
  /** The task input; untrusted scraped content belongs here, inside delimiters. */
  user: string;
  maxTokens?: number;
}

/** Any chat model that can answer with JSON. Claude and Gemini adapters implement it; tasks never know which one runs. */
export interface LlmProvider {
  readonly name: string;
  /** Returns the model's parsed JSON answer. The caller MUST validate its shape: it is model output, not trusted data. */
  generateJson(req: LlmRequest): Promise<unknown>;
}

/** Parses a JSON object out of a model reply, tolerating code fences and a sentence before/after the object. */
export function parseJsonLoose(text: string): unknown {
  const trimmed = text.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
  try {
    return JSON.parse(trimmed);
  } catch {
    const start = trimmed.indexOf('{');
    const end = trimmed.lastIndexOf('}');
    if (start !== -1 && end > start) {
      try {
        return JSON.parse(trimmed.slice(start, end + 1));
      } catch {
        /* fall through */
      }
    }
    throw new LlmError('INVALID_JSON', 'The model did not return valid JSON.');
  }
}

import { LlmError, parseJsonLoose, type LlmProvider, type LlmRequest } from './llm';

export interface GeminiOptions {
  apiKey: string;
  /** Check Google's current model list; override with LLM_MODEL. */
  model?: string;
  /** Test seam. */
  fetchFn?: typeof fetch;
  timeoutMs?: number;
}

export const GEMINI_DEFAULT_MODEL = 'gemini-3.5-flash-lite';
const ENDPOINT = 'https://generativelanguage.googleapis.com/v1beta/models';

interface GeminiResponse {
  candidates?: { finishReason?: string; content?: { parts?: { text?: string; thought?: boolean }[] } }[];
  promptFeedback?: { blockReason?: string };
}

/** Gemini over its REST API (fixed Google host, key in a header, JSON-only responses). */
export class GeminiLlmProvider implements LlmProvider {
  readonly name = 'gemini';
  private readonly model: string;
  private readonly fetchFn: typeof fetch;

  constructor(private readonly opts: GeminiOptions) {
    this.model = opts.model ?? GEMINI_DEFAULT_MODEL;
    this.fetchFn = opts.fetchFn ?? fetch;
  }

  async generateJson(req: LlmRequest): Promise<unknown> {
    let res: Response;
    try {
      res = await this.fetchFn(`${ENDPOINT}/${encodeURIComponent(this.model)}:generateContent`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-goog-api-key': this.opts.apiKey },
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: req.system }] },
          contents: [{ role: 'user', parts: [{ text: req.user }] }],
          generationConfig: { responseMimeType: 'application/json', maxOutputTokens: req.maxTokens ?? 4000, temperature: 0.2 },
        }),
        signal: AbortSignal.timeout(this.opts.timeoutMs ?? 30_000),
      });
    } catch (err) {
      throw new LlmError('REQUEST_FAILED', 'Gemini request failed', { cause: err });
    }
    if (!res.ok) throw new LlmError('REQUEST_FAILED', `Gemini API error ${res.status}`);
    let body: GeminiResponse;
    try {
      body = (await res.json()) as GeminiResponse;
    } catch (err) {
      throw new LlmError('INVALID_JSON', 'Gemini returned a non-JSON response', { cause: err });
    }
    if (body.promptFeedback?.blockReason) throw new LlmError('REFUSED', 'The model declined this request.');
    const candidate = body.candidates?.[0];
    if (candidate?.finishReason === 'SAFETY' || candidate?.finishReason === 'PROHIBITED_CONTENT') throw new LlmError('REFUSED', 'The model declined this request.');
    const parts = candidate?.content?.parts ?? [];
    const nonThought = parts.filter((p) => !p.thought);
    const text = (nonThought.length > 0 ? nonThought : parts).map((p) => p.text ?? '').join('').trim();
    if (!text) throw new LlmError('EMPTY', 'The model returned no text.');
    return parseJsonLoose(text);
  }
}

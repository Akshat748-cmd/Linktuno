import { ClaudeLlmProvider } from './llm-claude';
import { GeminiLlmProvider } from './llm-gemini';
import type { LlmProvider } from './llm';

export interface LlmEnv {
  LLM_PROVIDER?: 'none' | 'claude' | 'gemini' | undefined;
  ANTHROPIC_API_KEY?: string | undefined;
  GEMINI_API_KEY?: string | undefined;
  /** Overrides the adapter's default model. */
  LLM_MODEL?: string | undefined;
}

/** null = no model configured; callers fall back to the built-in keyword heuristics. */
export function createLlmProvider(env: LlmEnv): LlmProvider | null {
  switch (env.LLM_PROVIDER ?? 'none') {
    case 'claude':
      if (!env.ANTHROPIC_API_KEY) throw new Error('LLM_PROVIDER=claude needs ANTHROPIC_API_KEY');
      return new ClaudeLlmProvider({ apiKey: env.ANTHROPIC_API_KEY, ...(env.LLM_MODEL ? { model: env.LLM_MODEL } : {}) });
    case 'gemini':
      if (!env.GEMINI_API_KEY) throw new Error('LLM_PROVIDER=gemini needs GEMINI_API_KEY');
      return new GeminiLlmProvider({ apiKey: env.GEMINI_API_KEY, ...(env.LLM_MODEL ? { model: env.LLM_MODEL } : {}) });
    default:
      return null;
  }
}

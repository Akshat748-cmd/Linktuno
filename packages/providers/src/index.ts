import { MockCaptchaProvider, MockContactProvider, MockEmailProvider, MockSerpProvider } from './mock';
import { TurnstileCaptchaProvider } from './turnstile';
import type { Providers } from './types';

export * from './types';
export * from './mock';
export { TurnstileCaptchaProvider } from './turnstile';

export interface ProviderEnv {
  PROVIDER_MODE: 'mock' | 'live';
  TURNSTILE_SECRET?: string | undefined;
}

/**
 * Picks implementations from env. Live SERP / contact / email adapters are added
 * behind the same interfaces in the next phase; until then `live` refuses to start
 * rather than silently serving fake data.
 */
export function createProviders(env: ProviderEnv): Providers {
  if (env.PROVIDER_MODE === 'mock') {
    return {
      serp: new MockSerpProvider(),
      contacts: new MockContactProvider(),
      captcha: env.TURNSTILE_SECRET ? new TurnstileCaptchaProvider(env.TURNSTILE_SECRET) : new MockCaptchaProvider(),
      email: new MockEmailProvider(),
      isMock: true,
    };
  }
  throw new Error('PROVIDER_MODE=live is not implemented yet: add real SERP/contact/email adapters first.');
}

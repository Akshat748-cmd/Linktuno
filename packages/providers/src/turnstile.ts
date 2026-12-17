import type { CaptchaProvider } from './types';

/** Cloudflare Turnstile. Fixed vendor hostname, so this is the one place plain fetch is acceptable. */
export class TurnstileCaptchaProvider implements CaptchaProvider {
  constructor(
    private readonly secret: string,
    private readonly fetchFn: typeof fetch = fetch,
  ) {}

  async verify(token: string | undefined, remoteIp: string): Promise<boolean> {
    if (!token) return false;
    try {
      const res = await this.fetchFn('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ secret: this.secret, response: token, remoteip: remoteIp }),
        signal: AbortSignal.timeout(5000),
      });
      if (!res.ok) return false;
      const data = (await res.json()) as { success?: boolean };
      return data.success === true;
    } catch {
      return false; // fail closed
    }
  }
}

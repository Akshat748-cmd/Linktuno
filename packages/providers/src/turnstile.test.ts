import { describe, expect, it, vi } from 'vitest';
import { TurnstileCaptchaProvider } from './turnstile';

describe('TurnstileCaptchaProvider', () => {
  it('returns false immediately when token is empty without calling fetch', async () => {
    const fetchMock = vi.fn<typeof fetch>();
    const provider = new TurnstileCaptchaProvider('secret-key', fetchMock);

    expect(await provider.verify(undefined, '1.2.3.4')).toBe(false);
    expect(await provider.verify('', '1.2.3.4')).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('posts form-encoded secret, token, and remoteIp and returns true on success', async () => {
    const fetchMock = vi.fn<typeof fetch>(async (url, init) => {
      expect(url).toBe('https://challenges.cloudflare.com/turnstile/v0/siteverify');
      expect(init?.method).toBe('POST');
      expect(init?.headers).toEqual({ 'content-type': 'application/x-www-form-urlencoded' });
      const params = init?.body as URLSearchParams;
      expect(params.get('secret')).toBe('secret-key');
      expect(params.get('response')).toBe('tok-123');
      expect(params.get('remoteip')).toBe('203.0.113.5');
      return new Response(JSON.stringify({ success: true }), { status: 200 });
    });

    const provider = new TurnstileCaptchaProvider('secret-key', fetchMock);
    expect(await provider.verify('tok-123', '203.0.113.5')).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('fails closed on verification rejection, HTTP error, or network throw', async () => {
    const rejectProvider = new TurnstileCaptchaProvider(
      'secret-key',
      vi.fn<typeof fetch>(async () => new Response(JSON.stringify({ success: false }), { status: 200 })),
    );
    expect(await rejectProvider.verify('bad-tok', '1.2.3.4')).toBe(false);

    const httpErrProvider = new TurnstileCaptchaProvider(
      'secret-key',
      vi.fn<typeof fetch>(async () => new Response('server error', { status: 500 })),
    );
    expect(await httpErrProvider.verify('tok', '1.2.3.4')).toBe(false);

    const throwProvider = new TurnstileCaptchaProvider(
      'secret-key',
      vi.fn<typeof fetch>(async () => {
        throw new Error('network down');
      }),
    );
    expect(await throwProvider.verify('tok', '1.2.3.4')).toBe(false);
  });
});

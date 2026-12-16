import type { SafeFetcher } from '@linktuno/net';
import { describe, expect, it } from 'vitest';
import { checkDomainToken } from './check';

const T = 'tok123';
const offline: SafeFetcher = async () => {
  throw new Error('site unreachable');
};

describe('checkDomainToken with DNS', () => {
  it('verifies from a TXT record even when the website is unreachable', async () => {
    const asked: string[] = [];
    const resolver = async (host: string) => {
      asked.push(host);
      return [[`linktuno-verify=${T}`]];
    };
    expect(await checkDomainToken(offline, 'example.com', T, resolver)).toBe('verified');
    expect(asked).toEqual(['_linktuno-verify.example.com']);
  });
  it('falls back to the website when there is no usable TXT record, and treats a failing lookup as no record', async () => {
    const none = async () => [];
    const boom = async () => {
      throw new Error('SERVFAIL');
    };
    expect(await checkDomainToken(offline, 'example.com', T, none)).toBe('unreachable');
    expect(await checkDomainToken(offline, 'example.com', T, boom)).toBe('unreachable');
    expect(await checkDomainToken(offline, 'example.com', T, null)).toBe('unreachable');
  });
});

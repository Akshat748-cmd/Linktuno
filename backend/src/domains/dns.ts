import { resolveTxt } from 'node:dns/promises';

export type TxtResolver = (host: string) => Promise<string[][]>;

const TIMEOUT_MS = 4000;

/** Real DNS lookup with a hard timeout. A missing record or a failing lookup is "no record", never an error. */
export const systemTxtResolver: TxtResolver = async (host) => {
  try {
    return await Promise.race([resolveTxt(host), new Promise<string[][]>((_, rej) => setTimeout(() => rej(new Error('dns timeout')), TIMEOUT_MS).unref())]);
  } catch {
    return [];
  }
};

let current: TxtResolver | null = systemTxtResolver;
/** Swap the resolver (tests use null so no real DNS is queried). */
export function setTxtResolver(r: TxtResolver | null): void {
  current = r;
}
export const getTxtResolver = (): TxtResolver | null => current;

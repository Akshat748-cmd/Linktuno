import { utcDay } from '@linktuno/core';
import type { Redis } from 'ioredis';

/** Provider cost units (rough relative cost). Replace with real vendor pricing when live adapters land. */
export const COST = { serpQuery: 1, contactLookup: 0.2, metricsLookup: 3, llmCall: 0.5 } as const;

/** Global provider spend per UTC day; when the limit is reached new analyses return 429. */
export interface SpendTracker {
  add(units: number): Promise<void>;
  today(): Promise<number>;
}

export class MemorySpendTracker implements SpendTracker {
  private readonly byDay = new Map<string, number>();
  async add(units: number) {
    const d = utcDay();
    this.byDay.set(d, (this.byDay.get(d) ?? 0) + units);
  }
  async today() {
    return this.byDay.get(utcDay()) ?? 0;
  }
}

export class RedisSpendTracker implements SpendTracker {
  constructor(private readonly redis: Redis) {}
  private key() {
    return `spend:${utcDay()}`;
  }
  async add(units: number) {
    const k = this.key();
    await this.redis.incrbyfloat(k, units);
    await this.redis.expire(k, 3 * 24 * 3600);
  }
  async today() {
    return Number((await this.redis.get(this.key())) ?? 0);
  }
}

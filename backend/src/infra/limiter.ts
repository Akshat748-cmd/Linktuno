import type { Redis } from 'ioredis';

export interface LimitResult {
  allowed: boolean;
  /** Hits left in the current window (0 when blocked). */
  remaining: number;
  /** Seconds until the window resets. */
  retryAfterSec: number;
}

/** Fixed-window counter. Redis in production (shared across instances), memory for dev/tests. */
export interface Limiter {
  hit(key: string, max: number, windowSec: number): Promise<LimitResult>;
}

export class MemoryLimiter implements Limiter {
  private readonly buckets = new Map<string, { count: number; resetAt: number }>();

  async hit(key: string, max: number, windowSec: number): Promise<LimitResult> {
    const now = Date.now();
    let b = this.buckets.get(key);
    if (!b || b.resetAt <= now) {
      b = { count: 0, resetAt: now + windowSec * 1000 };
      this.buckets.set(key, b);
    }
    b.count += 1;
    const retryAfterSec = Math.max(1, Math.ceil((b.resetAt - now) / 1000));
    return { allowed: b.count <= max, remaining: Math.max(0, max - b.count), retryAfterSec };
  }
}

const HIT_SCRIPT = `
local c = redis.call('INCR', KEYS[1])
if c == 1 then redis.call('EXPIRE', KEYS[1], ARGV[1]) end
local ttl = redis.call('TTL', KEYS[1])
return {c, ttl}
`;

export class RedisLimiter implements Limiter {
  constructor(
    private readonly redis: Redis,
    private readonly prefix = 'rl:',
  ) {}

  async hit(key: string, max: number, windowSec: number): Promise<LimitResult> {
    // INCR + EXPIRE in one atomic script so a crash can never leave a counter without a TTL.
    const [count, ttl] = (await this.redis.eval(HIT_SCRIPT, 1, `${this.prefix}${key}`, String(windowSec))) as [number, number];
    return { allowed: count <= max, remaining: Math.max(0, max - count), retryAfterSec: Math.max(1, ttl) };
  }
}

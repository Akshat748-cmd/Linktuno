import { Redis } from 'ioredis';

export function createRedis(url: string): Redis {
  const redis = new Redis(url, { maxRetriesPerRequest: 2, enableReadyCheck: true });
  // Connection errors surface as failed commands (and readiness), they must not crash the process.
  redis.on('error', () => undefined);
  return redis;
}

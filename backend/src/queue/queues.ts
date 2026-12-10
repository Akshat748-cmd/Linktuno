import { Queue, type ConnectionOptions, type JobsOptions } from 'bullmq';

/** BullMQ custom job ids may not contain ':'; use '-' in every jobId / outbox dedupe key. */
export const QUEUE_NAMES = { analysis: 'analysis', contacts: 'contacts', maintenance: 'maintenance', send: 'send' } as const;
export type QueueName = (typeof QUEUE_NAMES)[keyof typeof QUEUE_NAMES];

/** Parses redis://[user:pass@]host:port/db (rediss:// = TLS) into BullMQ connection options. */
export function bullConnection(redisUrl: string): ConnectionOptions {
  const u = new URL(redisUrl);
  return {
    host: u.hostname,
    port: u.port ? Number(u.port) : 6379,
    ...(u.username ? { username: decodeURIComponent(u.username) } : {}),
    ...(u.password ? { password: decodeURIComponent(u.password) } : {}),
    ...(u.pathname.length > 1 ? { db: Number(u.pathname.slice(1)) } : {}),
    ...(u.protocol === 'rediss:' ? { tls: {} } : {}),
    maxRetriesPerRequest: null, // required by BullMQ workers
  };
}

export interface QueueEnv {
  redisUrl: string;
  prefix: string;
  backoffMs: number;
}

export interface Queues {
  analysis: Queue;
  contacts: Queue;
  maintenance: Queue;
  send: Queue;
  env: QueueEnv;
  jobOptions(jobId: string): JobsOptions;
  close(): Promise<void>;
}

export function createQueues(env: QueueEnv): Queues {
  const connection = bullConnection(env.redisUrl);
  const make = (name: QueueName) => new Queue(name, { connection, prefix: env.prefix });
  const q = { analysis: make('analysis'), contacts: make('contacts'), maintenance: make('maintenance'), send: make('send') };
  return {
    ...q,
    env,
    jobOptions: (jobId) => ({
      jobId,
      attempts: 3,
      backoff: { type: 'exponential', delay: env.backoffMs },
      removeOnComplete: { age: 3600, count: 1000 },
      removeOnFail: { age: 7 * 86_400 },
    }),
    async close() {
      await Promise.all(Object.values(q).map((x) => x.close()));
    },
  };
}

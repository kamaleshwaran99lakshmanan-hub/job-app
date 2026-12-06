export interface QueueSettings {
  connectionString: string;
  /** Postgres schema pg-boss keeps its tables in. */
  schema: string;
  /** When false the process only enqueues: no workers, no scheduler, no maintenance supervisor. */
  workersEnabled: boolean;
}

export const QUEUE_SETTINGS = Symbol('QUEUE_SETTINGS');

export interface QueueSendOptions {
  /** Jobs sharing a key are collapsed while one is already waiting (queue policy "short"). */
  singletonKey?: string;
  retryLimit?: number;
  retryDelaySeconds?: number;
}

export interface QueueJob<T> {
  id: string;
  data: T;
}

export interface QueueDeclaration {
  /** "short": at most one waiting job per singletonKey. */
  policy?: 'standard' | 'short';
}

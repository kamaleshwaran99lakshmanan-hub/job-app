import { Inject, Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { PgBoss } from 'pg-boss';
import { QUEUE_SETTINGS, type QueueDeclaration, type QueueJob, type QueueSendOptions, type QueueSettings } from './queue.types';

/**
 * Thin typed wrapper over pg-boss (jobs live in Postgres, no Redis).
 *
 * pg-boss starts in onModuleInit when workers are enabled. A process with workers disabled still
 * needs to enqueue (POST /emails/sync), so it starts lazily on first use, without the scheduler
 * or maintenance supervisor.
 */
@Injectable()
export class QueueService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(QueueService.name);
  private boss: PgBoss | null = null;
  private starting: Promise<PgBoss> | null = null;
  private readonly declared = new Set<string>();

  constructor(@Inject(QUEUE_SETTINGS) private readonly settings: QueueSettings) {}

  get workersEnabled(): boolean {
    return this.settings.workersEnabled;
  }

  async onModuleInit(): Promise<void> {
    if (this.settings.workersEnabled) await this.start();
  }

  async onModuleDestroy(): Promise<void> {
    const pending = this.starting;
    this.starting = null;
    if (!pending) return;
    // Wait for an in-flight start so its pool is closed too.
    const boss = await pending.catch(() => null);
    this.boss = null;
    this.declared.clear();
    if (boss) await boss.stop({ graceful: true, timeout: 10_000 });
  }

  async declare(queue: string, declaration: QueueDeclaration = {}): Promise<void> {
    const boss = await this.start();
    if (this.declared.has(queue)) return;
    await boss.createQueue(queue, { policy: declaration.policy ?? 'standard' });
    this.declared.add(queue);
  }

  /** Returns the job id, or null when a job with the same singletonKey is already waiting. */
  async send<T extends object>(queue: string, data: T, options: QueueSendOptions = {}): Promise<string | null> {
    const boss = await this.start();
    return boss.send(queue, data, {
      ...(options.singletonKey ? { singletonKey: options.singletonKey } : {}),
      ...(options.retryLimit !== undefined ? { retryLimit: options.retryLimit } : {}),
      ...(options.retryDelaySeconds !== undefined ? { retryDelay: options.retryDelaySeconds } : {}),
    });
  }

  /** Registers a worker handling one job at a time. A thrown error fails the job (pg-boss retries it). */
  async work<T extends object>(queue: string, handler: (job: QueueJob<T>) => Promise<void>): Promise<void> {
    const boss = await this.start();
    await boss.work<T>(queue, async (jobs) => {
      for (const job of jobs) await handler({ id: job.id, data: job.data });
    });
  }

  /** Creates or updates a cron schedule (UTC) that enqueues `data` on `queue`. */
  async schedule<T extends object>(queue: string, cron: string, data: T): Promise<void> {
    const boss = await this.start();
    await boss.schedule(queue, cron, data);
  }

  private start(): Promise<PgBoss> {
    if (this.boss) return Promise.resolve(this.boss);
    this.starting ??= this.boot();
    return this.starting;
  }

  private async boot(): Promise<PgBoss> {
    const workers = this.settings.workersEnabled;
    const boss = new PgBoss({
      connectionString: this.settings.connectionString,
      schema: this.settings.schema,
      application_name: 'job-assistant-queue',
      max: 4,
      supervise: workers,
      schedule: workers,
    });
    boss.on('error', (err: Error) => this.logger.error(`pg-boss error: ${err.message}`));
    try {
      await boss.start();
    } catch (err) {
      this.starting = null;
      await boss.stop({ graceful: false }).catch(() => undefined);
      throw err;
    }
    this.boss = boss;
    this.logger.log(`pg-boss started (schema "${this.settings.schema}", workers ${workers ? 'on' : 'off'})`);
    return boss;
  }
}

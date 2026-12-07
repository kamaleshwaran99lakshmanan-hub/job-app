import { Global, Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Env } from '../config/env';
import { QUEUE_SETTINGS, type QueueSettings } from './queue.types';
import { QueueService } from './queue.service';

@Global()
@Module({
  providers: [
    {
      provide: QUEUE_SETTINGS,
      inject: [ConfigService],
      useFactory: (config: ConfigService<Env, true>): QueueSettings => ({
        connectionString: config.get('DATABASE_URL', { infer: true }),
        schema: config.get('QUEUE_SCHEMA', { infer: true }),
        workersEnabled: config.get('QUEUE_WORKERS_ENABLED', { infer: true }),
      }),
    },
    QueueService,
  ],
  exports: [QueueService, QUEUE_SETTINGS],
})
export class QueueModule {}

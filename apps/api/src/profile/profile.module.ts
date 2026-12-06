import path from 'node:path';
import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AuthModule } from '../auth/auth.module';
import type { Env } from '../config/env';
import { JobsModule } from '../jobs/jobs.module';
import { LocalDiskResumeStorage } from './local-disk-resume.storage';
import { ProfileController } from './profile.controller';
import { ProfileService } from './profile.service';
import { RESUME_STORAGE } from './resume-storage';

@Module({
  imports: [AuthModule, JobsModule],
  controllers: [ProfileController],
  providers: [
    {
      // Swap this factory for an Azure Blob Storage adapter later; nothing else changes.
      provide: RESUME_STORAGE,
      inject: [ConfigService],
      useFactory: (config: ConfigService<Env, true>) => new LocalDiskResumeStorage(path.resolve(process.cwd(), config.get('RESUME_STORAGE_DIR', { infer: true }))),
    },
    ProfileService,
  ],
  exports: [RESUME_STORAGE],
})
export class ProfileModule {}

import path from 'node:path';
import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AuthModule } from '../auth/auth.module';
import type { Env } from '../config/env';
import { JobsModule } from '../jobs/jobs.module';
import { LocalDiskResumeStorage } from './local-disk-resume.storage';
import { ProfileController } from './profile.controller';
import { ProfileService } from './profile.service';
import { ResumeDownloadController } from './resume-download.controller';
import { RESUME_URL_SETTINGS, ResumeUrlSigner, type ResumeUrlSettings } from './resume-url-signer';
import { RESUME_STORAGE } from './resume-storage';

@Module({
  imports: [AuthModule, JobsModule],
  controllers: [ProfileController, ResumeDownloadController],
  providers: [
    {
      // Swap this factory for an Azure Blob Storage adapter later; nothing else changes.
      provide: RESUME_STORAGE,
      inject: [ConfigService],
      useFactory: (config: ConfigService<Env, true>) => new LocalDiskResumeStorage(path.resolve(process.cwd(), config.get('RESUME_STORAGE_DIR', { infer: true }))),
    },
    {
      provide: RESUME_URL_SETTINGS,
      inject: [ConfigService],
      useFactory: (config: ConfigService<Env, true>): ResumeUrlSettings => ({
        secret: config.get('JWT_SECRET', { infer: true }),
        baseUrl: config.get('API_PUBLIC_URL', { infer: true }) ?? `http://localhost:${config.get('API_PORT', { infer: true })}`,
      }),
    },
    { provide: ResumeUrlSigner, inject: [RESUME_URL_SETTINGS], useFactory: (settings: ResumeUrlSettings) => new ResumeUrlSigner(settings) },
    ProfileService,
  ],
  exports: [RESUME_STORAGE, ProfileService],
})
export class ProfileModule {}

import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { CryptoModule } from '../crypto/crypto.module';
import { EmailsModule } from '../emails/emails.module';
import { EmailSyncService } from './email-sync.service';
import { GmailApiClient, GoogleGmailApiClient } from './gmail-api.client';
import { JobEmailPrefilterService } from './job-email-prefilter.service';
import { SyncController } from './sync.controller';

@Module({
  imports: [AuthModule, CryptoModule, EmailsModule],
  controllers: [SyncController],
  providers: [{ provide: GmailApiClient, useClass: GoogleGmailApiClient }, JobEmailPrefilterService, EmailSyncService],
  exports: [EmailSyncService, JobEmailPrefilterService],
})
export class GmailModule {}

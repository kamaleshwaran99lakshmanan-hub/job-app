import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { validateEnv } from './config/env';
import { HealthController } from './health/health.controller';
import { PrismaModule } from './prisma/prisma.module';
import { AuthModule } from './auth/auth.module';
import { CryptoModule } from './crypto/crypto.module';
import { EmailsModule } from './emails/emails.module';
import { CompaniesModule } from './companies/companies.module';
import { ApplicationsModule } from './applications/applications.module';
import { ExtensionModule } from './extension/extension.module';
import { GmailModule } from './gmail/gmail.module';
import { JobsModule } from './jobs/jobs.module';
import { ProfileModule } from './profile/profile.module';
import { QueueModule } from './queue/queue.module';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      envFilePath: ['.env', '../../.env'],
      validate: validateEnv,
    }),
    PrismaModule,
    CryptoModule,
    AuthModule,
    QueueModule,
    EmailsModule,
    GmailModule,
    JobsModule,
    CompaniesModule,
    ProfileModule,
    ApplicationsModule,
    ExtensionModule,
  ],
  controllers: [HealthController],
})
export class AppModule {}

import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { JobsModule } from '../jobs/jobs.module';
import { LlmModule } from '../llm/llm.module';
import { ConfigService } from '@nestjs/config';
import type { Env } from '../config/env';
import { CompanyRegistryService, REGISTRY_SETTINGS, type RegistrySettings } from './company-registry.service';
import { DomainService } from './domain.service';
import { EmailCheckService } from './email-check.service';
import { EmailExtractorService } from './email-extractor.service';
import { EmailParserService } from './email-parser.service';
import { EmailReportRepository } from './email-report.repository';
import { EmailsController } from './emails.controller';
import { HeaderAuthService } from './header-auth.service';
import { LINK_REPUTATION_SETTINGS, LinkReputationService, type LinkReputationSettings } from './link-reputation.service';
import { RdapService } from './rdap.service';
import { RiskScoringService } from './risk-scoring.service';
import { RiskSummaryService } from './risk-summary.service';
import { ScamRulesService } from './scam-rules.service';

@Module({
  imports: [AuthModule, LlmModule, JobsModule],
  controllers: [EmailsController],
  providers: [
    EmailParserService,
    HeaderAuthService,
    DomainService,
    RdapService,
    ScamRulesService,
    EmailExtractorService,
    RiskScoringService,
    RiskSummaryService,
    EmailReportRepository,
    {
      provide: LINK_REPUTATION_SETTINGS,
      inject: [ConfigService],
      useFactory: (config: ConfigService<Env, true>): LinkReputationSettings => ({
        safeBrowsingApiKey: config.get('SAFE_BROWSING_API_KEY', { infer: true }),
        virusTotalApiKey: config.get('VIRUSTOTAL_API_KEY', { infer: true }),
      }),
    },
    {
      provide: REGISTRY_SETTINGS,
      inject: [ConfigService],
      useFactory: (config: ConfigService<Env, true>): RegistrySettings => ({
        apiUrl: config.get('REGISTRY_API_URL', { infer: true }),
        apiKey: config.get('REGISTRY_API_KEY', { infer: true }),
        provider: config.get('REGISTRY_PROVIDER', { infer: true }),
      }),
    },
    LinkReputationService,
    CompanyRegistryService,
    EmailCheckService,
  ],
  exports: [EmailCheckService, EmailParserService],
})
export class EmailsModule {}

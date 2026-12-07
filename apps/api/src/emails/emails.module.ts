import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { JobsModule } from '../jobs/jobs.module';
import { LlmModule } from '../llm/llm.module';
import { DomainService } from './domain.service';
import { EmailCheckService } from './email-check.service';
import { EmailExtractorService } from './email-extractor.service';
import { EmailParserService } from './email-parser.service';
import { EmailReportRepository } from './email-report.repository';
import { EmailsController } from './emails.controller';
import { HeaderAuthService } from './header-auth.service';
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
    EmailCheckService,
  ],
  exports: [EmailCheckService, EmailParserService],
})
export class EmailsModule {}

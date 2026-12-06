import { Module } from '@nestjs/common';
import { DomainService } from './domain.service';
import { EmailCheckService } from './email-check.service';
import { EmailParserService } from './email-parser.service';
import { EmailsController } from './emails.controller';
import { HeaderAuthService } from './header-auth.service';
import { RdapService } from './rdap.service';
import { ScamRulesService } from './scam-rules.service';

@Module({
  controllers: [EmailsController],
  providers: [
    EmailParserService,
    HeaderAuthService,
    DomainService,
    RdapService,
    ScamRulesService,
    EmailCheckService,
  ],
  exports: [EmailCheckService],
})
export class EmailsModule {}

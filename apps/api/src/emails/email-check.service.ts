import { Injectable, Logger } from '@nestjs/common';
import type {
  CheckerError,
  CheckPasteEmailRequest,
  DeterministicSignal,
  EmailCheckPreviewResponse,
} from '@job-assistant/shared';
import { DomainService } from './domain.service';
import type { ParsedEmail } from './email.types';
import { EmailParserService } from './email-parser.service';
import { HeaderAuthService } from './header-auth.service';
import { RdapService } from './rdap.service';
import { ScamRulesService } from './scam-rules.service';

@Injectable()
export class EmailCheckService {
  private readonly logger = new Logger(EmailCheckService.name);

  constructor(
    private readonly parser: EmailParserService,
    private readonly headerAuth: HeaderAuthService,
    private readonly domain: DomainService,
    private readonly rdap: RdapService,
    private readonly rules: ScamRulesService,
  ) {}

  async checkEml(buffer: Buffer): Promise<EmailCheckPreviewResponse> {
    return this.run(await this.parser.parseEml(buffer));
  }

  async checkPaste(input: CheckPasteEmailRequest): Promise<EmailCheckPreviewResponse> {
    return this.run(this.parser.parsePaste(input));
  }

  /** Runs every deterministic checker in parallel; one failure never fails the request. */
  async run(email: ParsedEmail): Promise<EmailCheckPreviewResponse> {
    const checkers: Array<[string, () => DeterministicSignal[] | Promise<DeterministicSignal[]>]> = [
      ['header-auth', () => this.headerAuth.evaluate(email)],
      ['domain', () => this.domain.evaluate(email)],
      ['rdap', () => this.rdap.evaluate(email)],
      ['scam-rules', () => this.rules.evaluate(email)],
    ];
    const settled = await Promise.allSettled(
      checkers.map(async ([, fn]) => fn()),
    );

    const signals: DeterministicSignal[] = [];
    const errors: CheckerError[] = [];
    settled.forEach((res, i) => {
      const name = checkers[i]?.[0] ?? 'unknown';
      if (res.status === 'fulfilled') {
        signals.push(...res.value);
      } else {
        const message = res.reason instanceof Error ? res.reason.message : String(res.reason);
        this.logger.warn(`Checker ${name} failed: ${message}`);
        errors.push({ checker: name, message });
      }
    });

    return {
      source: email.source,
      degradedMode: email.degradedMode,
      contentHash: email.contentHash,
      parsedFields: this.parser.toParsedFields(email),
      signals,
      errors,
    };
  }
}

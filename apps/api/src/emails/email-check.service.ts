import { Injectable, Logger } from '@nestjs/common';
import type {
  CheckerError,
  CheckPasteEmailRequest,
  DeterministicSignal,
  ExtractedEmailData,
  RiskReportResponse,
} from '@job-assistant/shared';
import { DevUserService } from './dev-user.service';
import { DomainService } from './domain.service';
import type { ParsedEmail } from './email.types';
import { EmailExtractorService } from './email-extractor.service';
import { EmailParserService } from './email-parser.service';
import { EmailReportRepository } from './email-report.repository';
import { HeaderAuthService } from './header-auth.service';
import { RdapService } from './rdap.service';
import { RiskScoringService } from './risk-scoring.service';
import { RiskSummaryService } from './risk-summary.service';
import { ScamRulesService } from './scam-rules.service';

export interface CheckOptions {
  /** Re-run and persist again even if an identical content hash already has a report. */
  force: boolean;
}

export interface CheckOutcome {
  report: RiskReportResponse;
  /** False when an existing report was returned. */
  created: boolean;
}

@Injectable()
export class EmailCheckService {
  private readonly logger = new Logger(EmailCheckService.name);

  constructor(
    private readonly parser: EmailParserService,
    private readonly headerAuth: HeaderAuthService,
    private readonly domain: DomainService,
    private readonly rdap: RdapService,
    private readonly rules: ScamRulesService,
    private readonly extractor: EmailExtractorService,
    private readonly scoring: RiskScoringService,
    private readonly summary: RiskSummaryService,
    private readonly reports: EmailReportRepository,
    private readonly devUser: DevUserService,
  ) {}

  async checkEml(buffer: Buffer, options: CheckOptions): Promise<CheckOutcome> {
    return this.process(await this.parser.parseEml(buffer), options);
  }

  async checkPaste(input: CheckPasteEmailRequest, options: CheckOptions): Promise<CheckOutcome> {
    return this.process(this.parser.parsePaste(input), options);
  }

  async getReport(emailId: string): Promise<RiskReportResponse | null> {
    return this.reports.findByEmailId(await this.devUser.getUserId(), emailId);
  }

  private async process(email: ParsedEmail, options: CheckOptions): Promise<CheckOutcome> {
    const userId = await this.devUser.getUserId();
    if (!options.force) {
      const existing = await this.reports.findByContentHash(userId, email.contentHash);
      if (existing) return { report: existing, created: false };
    }

    const { signals, extraction, errors } = await this.analyze(email);
    const scored = this.scoring.score({ signals, degradedMode: email.degradedMode, extraction });
    const { summary, llmError } = await this.summary.summarize({
      score: scored.score,
      band: scored.band,
      degradedMode: email.degradedMode,
      signals: scored.signals,
    });
    if (llmError) errors.push({ checker: 'llm-summary', message: `Used deterministic summary: ${llmError}` });

    const parsedFields = this.parser.toParsedFields(email);
    if (!parsedFields.claimedCompany && extraction?.companyName) {
      parsedFields.claimedCompany = extraction.companyName.slice(0, 200);
    }

    const report = await this.reports.create({
      userId,
      email,
      parsedFields,
      score: scored.score,
      band: scored.band,
      signals: scored.signals,
      summary,
      recommendedAction: scored.recommendedAction,
      checkerErrors: errors,
    });
    return { report, created: true };
  }

  /** Deterministic checkers and LLM extraction run in parallel; no single failure fails the request. */
  private async analyze(email: ParsedEmail): Promise<{
    signals: DeterministicSignal[];
    extraction: ExtractedEmailData | null;
    errors: CheckerError[];
  }> {
    const checkers: Array<[string, () => DeterministicSignal[] | Promise<DeterministicSignal[]>]> = [
      ['header-auth', () => this.headerAuth.evaluate(email)],
      ['domain', () => this.domain.evaluate(email)],
      ['rdap', () => this.rdap.evaluate(email)],
      ['scam-rules', () => this.rules.evaluate(email)],
    ];
    const [deterministic, extraction] = await Promise.all([
      Promise.allSettled(checkers.map(async ([, fn]) => fn())),
      Promise.allSettled([this.extractor.extract(email)]),
    ]);

    const signals: DeterministicSignal[] = [];
    const errors: CheckerError[] = [];
    deterministic.forEach((res, i) => {
      const name = checkers[i]?.[0] ?? 'unknown';
      if (res.status === 'fulfilled') signals.push(...res.value);
      else errors.push(this.error(name, res.reason));
    });

    const llm = extraction[0];
    if (llm?.status === 'fulfilled') return { signals, extraction: llm.value, errors };
    errors.push(this.error('llm-extraction', llm?.reason, 'Deterministic-only scoring used: '));
    return { signals, extraction: null, errors };
  }

  private error(checker: string, reason: unknown, prefix = ''): CheckerError {
    const message = reason instanceof Error ? reason.message : String(reason);
    this.logger.warn(`Checker ${checker} failed: ${message}`);
    return { checker, message: `${prefix}${message}` };
  }
}

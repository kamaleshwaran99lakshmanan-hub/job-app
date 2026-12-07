import { Injectable, Logger } from '@nestjs/common';
import type {
  CheckerError,
  CheckPasteEmailRequest,
  DeterministicSignal,
  EmailListQuery,
  EmailListResponse,
  ExtractedEmailData,
  RiskReportResponse,
} from '@job-assistant/shared';
import { AtsCrossCheckService } from '../jobs/ats-cross-check.service';
import { CompanyRegistryService } from './company-registry.service';
import { DomainService } from './domain.service';
import type { ParsedEmail } from './email.types';
import { EmailExtractorService } from './email-extractor.service';
import { EmailParserService } from './email-parser.service';
import { EmailReportRepository } from './email-report.repository';
import { HeaderAuthService } from './header-auth.service';
import { LinkReputationService } from './link-reputation.service';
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
    private readonly atsCrossCheck: AtsCrossCheckService,
    private readonly linkReputation: LinkReputationService,
    private readonly companyRegistry: CompanyRegistryService,
  ) {}

  async checkEml(userId: string, buffer: Buffer, options: CheckOptions): Promise<CheckOutcome> {
    return this.process(userId, await this.parser.parseEml(buffer), options);
  }

  async checkPaste(userId: string, input: CheckPasteEmailRequest, options: CheckOptions): Promise<CheckOutcome> {
    return this.process(userId, this.parser.parsePaste(input), options);
  }

  /** Scores an already-parsed email (used by Gmail sync after the pre-filter). */
  async checkParsed(userId: string, email: ParsedEmail, options: CheckOptions): Promise<CheckOutcome> {
    return this.process(userId, email, options);
  }

  async listEmails(userId: string, query: EmailListQuery): Promise<EmailListResponse> {
    return this.reports.list(userId, query);
  }

  async existingGmailIds(userId: string, messageIds: string[]): Promise<Set<string>> {
    return this.reports.existingGmailIds(userId, messageIds);
  }

  async getReport(userId: string, emailId: string): Promise<RiskReportResponse | null> {
    return this.reports.findByEmailId(userId, emailId);
  }

  /** Returns false when the email does not exist or belongs to someone else. */
  async deleteEmail(userId: string, emailId: string): Promise<boolean> {
    return this.reports.deleteByEmailId(userId, emailId);
  }

  private async process(userId: string, email: ParsedEmail, options: CheckOptions): Promise<CheckOutcome> {
    if (!options.force) {
      const existing = await this.reports.findByContentHash(userId, email.contentHash);
      if (existing) return { report: existing, created: false };
    }

    const { signals, extraction, errors } = await this.analyze(userId, email);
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
    if (extraction) Object.assign(parsedFields, this.extractedMetadata(extraction, email));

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

  /** Validated LLM metadata persisted in parsed_fields. Links must really appear in the email. */
  private extractedMetadata(extraction: ExtractedEmailData, email: ParsedEmail) {
    const clip = (v: string | null, max: number): string | null => v?.trim().slice(0, max) || null;
    const links = [...new Set(extraction.extractedLinks.map((l) => l.trim()).filter((l) => /^https?:\/\//i.test(l) && email.bodyText.includes(l)))]
      .map((l) => l.slice(0, 500))
      .slice(0, 20);
    return {
      roleTitle: clip(extraction.roleTitle, 200),
      compensation: clip(extraction.compensation, 200),
      extractedLinks: links,
    };
  }

  /** Deterministic checkers and LLM extraction run in parallel; no single failure fails the request. */
  private async analyze(userId: string, email: ParsedEmail): Promise<{
    signals: DeterministicSignal[];
    extraction: ExtractedEmailData | null;
    errors: CheckerError[];
  }> {
    // Started first so the ATS cross-check can use the extracted role title if it arrives in time.
    const extractionRun = this.extractor.extract(email);
    const roleTitle = extractionRun.then((e) => e.roleTitle).catch(() => null);
    // The registry needs a company name: prefer the parsed claim, else wait (briefly) for the LLM extraction.
    const parsedCompany = this.parser.toParsedFields(email).claimedCompany;
    const companyName = parsedCompany ? Promise.resolve(parsedCompany) : extractionRun.then((e) => e.companyName).catch(() => null);
    const checkers: Array<[string, () => DeterministicSignal[] | Promise<DeterministicSignal[]>]> = [
      ['header-auth', () => this.headerAuth.evaluate(email)],
      ['domain', () => this.domain.evaluate(email)],
      ['rdap', () => this.rdap.evaluate(email)],
      ['scam-rules', () => this.rules.evaluate(email)],
      // Own 3-second budget; never rejects.
      ['ats-cross-check', () => this.atsCrossCheck.evaluate(userId, email, roleTitle)],
      // Phase 5 verifiers: feature-flagged by API keys, 3-second hard budget each, disabled = no-op.
      ['link-reputation', () => this.linkReputation.evaluate(email)],
      ['company-registry', async () => (this.companyRegistry.enabled ? this.companyRegistry.evaluate(email, await companyName) : [])],
    ];
    const [deterministic, extraction] = await Promise.all([
      Promise.allSettled(checkers.map(async ([, fn]) => fn())),
      Promise.allSettled([extractionRun]),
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

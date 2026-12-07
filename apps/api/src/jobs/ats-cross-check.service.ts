import { Injectable, Logger } from '@nestjs/common';
import type { DeterministicSignal } from '@job-assistant/shared';
import { OFFICIAL_ATS_MATCH } from '@job-assistant/shared';
import { domainOfAddress } from '../emails/domain.util';
import type { ParsedEmail } from '../emails/email.types';
import { makeSignal } from '../emails/signal.util';
import { PrismaService } from '../prisma/prisma.service';
import { JobScrapeService } from './job-scrape.service';
import { significantTokens, titleTokens } from './job-text';

/** Hard budget for the whole cross-check, inline feed fetch included. */
export const ATS_CROSS_CHECK_TIMEOUT_MS = 3000;
/** A board scraped within this window is trusted as is; an older one is refreshed inline. */
export const ATS_FRESH_MS = 60 * 60 * 1000;

const LABEL = 'Role listed on the official careers board (ATS)';

/**
 * Module A trust check: does the role in this email exist on the company's own Greenhouse/Lever board?
 * Only the user's own target companies count, and only when the sender domain IS the company's official
 * domain. It never throws: any failure or timeout just means "no trust signal".
 */
@Injectable()
export class AtsCrossCheckService {
  private readonly logger = new Logger(AtsCrossCheckService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly scraper: JobScrapeService,
  ) {}

  /**
   * @param roleTitleHint resolves to the LLM-extracted role title (or null); subject tokens are the fallback
   *   when it is not available within the time budget.
   */
  async evaluate(userId: string, email: ParsedEmail, roleTitleHint: Promise<string | null> = Promise.resolve(null)): Promise<DeterministicSignal[]> {
    // Unverifiable senders earn no trust: pasted text has no authenticated headers.
    if (email.degradedMode || email.source === 'PASTE') return [];
    const senderDomain = domainOfAddress(email.from.address);
    if (!senderDomain) return [];

    const started = Date.now();
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<'timeout'>((resolve) => {
      timer = setTimeout(() => resolve('timeout'), ATS_CROSS_CHECK_TIMEOUT_MS);
    });
    const work = this.run(userId, email, senderDomain, roleTitleHint, started).catch((err: unknown): DeterministicSignal[] => {
      this.logger.warn(`ATS cross-check failed: ${err instanceof Error ? err.message : 'error'}`);
      return [note(`Official careers board could not be checked (${err instanceof Error ? err.message : 'error'}).`)];
    });
    try {
      const result = await Promise.race([work, timeout]);
      if (result === 'timeout') {
        this.logger.warn(`ATS cross-check exceeded ${ATS_CROSS_CHECK_TIMEOUT_MS} ms; continuing without it`);
        return [note(`Official careers board check skipped: it did not finish within ${ATS_CROSS_CHECK_TIMEOUT_MS / 1000}s.`)];
      }
      return result;
    } finally {
      clearTimeout(timer);
    }
  }

  private async run(
    userId: string,
    email: ParsedEmail,
    senderDomain: string,
    roleTitleHint: Promise<string | null>,
    started: number,
  ): Promise<DeterministicSignal[]> {
    const company = await this.prisma.company.findFirst({
      where: { officialDomain: senderDomain, targetedBy: { some: { userId } } },
    });
    if (!company) return [];
    if (!['GREENHOUSE', 'LEVER'].includes(company.atsType) || !company.atsBoardSlug) return [];

    const fresh = company.lastScrapedAt && Date.now() - company.lastScrapedAt.getTime() < ATS_FRESH_MS;
    let feedNote = '';
    if (!fresh) {
      // The scrape saves into `jobs`, so later emails inside the hour read the cached rows.
      const outcome = await this.scraper.scrapeCompany(company.id);
      if (outcome.status === 'failed') feedNote = ` Live feed refresh failed, so the last saved copy of the board was used.`;
    }

    const jobs = await this.prisma.job.findMany({ where: { companyId: company.id, isActive: true }, select: { title: true, url: true }, take: 5000 });
    if (jobs.length === 0) {
      return [note(`No open roles are saved for ${company.name} on its official ${atsName(company.atsType)} board.${feedNote}`)];
    }

    const budgetLeft = Math.max(0, ATS_CROSS_CHECK_TIMEOUT_MS - (Date.now() - started) - 250);
    const extracted = await withDeadline(roleTitleHint, budgetLeft);
    const match = jobs.find((j) => titleMatches(j.title, extracted, email.subject));
    if (!match) {
      return [note(`No open role matching this email was found on ${company.name}'s official ${atsName(company.atsType)} board.${feedNote}`)];
    }
    return [
      makeSignal({
        code: OFFICIAL_ATS_MATCH,
        label: LABEL,
        severity: 'LOW',
        triggered: true,
        evidence: `"${match.title}" is an active opening on ${company.name}'s official ${atsName(company.atsType)} board (${match.url}).${feedNote}`,
      }),
    ];
  }
}

function note(evidence: string): DeterministicSignal {
  return makeSignal({ code: OFFICIAL_ATS_MATCH, label: LABEL, severity: 'LOW', triggered: false, evidence });
}

const atsName = (type: string): string => (type === 'GREENHOUSE' ? 'Greenhouse' : 'Lever');

async function withDeadline<T>(promise: Promise<T | null>, ms: number): Promise<T | null> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      promise.catch(() => null),
      new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), ms);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Extracted role vs a job title: at least 75% of the role's tokens (min. 2, or an exact single word) must
 * be in the title. Without an extracted role, every distinctive word of the job title (min. 2) must
 * appear in the email subject.
 */
export function titleMatches(jobTitle: string, extractedRole: string | null, subject: string): boolean {
  const job = titleTokens(jobTitle);
  if (job.length === 0) return false;
  const jobSet = new Set(job);
  if (extractedRole) {
    const role = titleTokens(extractedRole);
    const hits = role.filter((t) => jobSet.has(t)).length;
    if (role.length > 0 && hits === role.length && (hits >= 2 || job.length === 1)) return true;
    if (role.length >= 2 && hits >= 2 && hits / role.length >= 0.75) return true;
  }
  const subjectSet = new Set(significantTokens(subject));
  return job.length >= 2 && job.every((t) => subjectSet.has(t));
}

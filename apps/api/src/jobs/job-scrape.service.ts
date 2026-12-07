import { Inject, Injectable, Logger } from '@nestjs/common';
import { Prisma } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { QueueService } from '../queue/queue.service';
import { ATS_FEED_CLIENTS, type AtsFeedClient, type FeedJob } from './ats-feed.client';

export const JOB_SCRAPE_QUEUE = 'job-scrape';
export const MATCH_QUEUE = 'match';
export const JOB_SCRAPE_CRON = '0 */6 * * *';

export interface JobScrapePayload {
  /** Absent on the scheduled sweep, which fans out one job per company. */
  companyId?: string;
}

export interface MatchPayload {
  userId: string;
  /** Re-rank every job instead of only the ones without a match. */
  force?: boolean;
}

export type ScrapeOutcome =
  | { status: 'skipped'; reason: 'company-not-found' | 'unsupported-ats' | 'no-board-slug' }
  | { status: 'failed'; error: string }
  | {
      status: 'completed';
      fetched: number;
      created: number;
      updated: number;
      reactivated: number;
      unchanged: number;
      deactivated: number;
      matchesQueued: number;
    };

const SUPPORTED = new Set(['GREENHOUSE', 'LEVER']);

@Injectable()
export class JobScrapeService {
  private readonly logger = new Logger(JobScrapeService.name);
  /** One feed fetch per company at a time: concurrent callers (worker + inline cross-check) share it. */
  private readonly inFlight = new Map<string, Promise<ScrapeOutcome>>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly queue: QueueService,
    @Inject(ATS_FEED_CLIENTS) private readonly clients: AtsFeedClient[],
  ) {}

  /** Enqueues an immediate scrape for one company. Returns null when one is already waiting. */
  async enqueueScrape(companyId: string): Promise<string | null> {
    await this.queue.declare(JOB_SCRAPE_QUEUE, { policy: 'short' });
    return this.queue.send<JobScrapePayload>(JOB_SCRAPE_QUEUE, { companyId }, { singletonKey: `job-scrape:${companyId}`, retryLimit: 1, retryDelaySeconds: 60 });
  }

  /** Fan-out for the 6-hourly schedule: only companies somebody targets and that we can read. */
  async sweep(): Promise<number> {
    const companies = await this.prisma.company.findMany({
      where: { atsType: { in: ['GREENHOUSE', 'LEVER'] }, atsBoardSlug: { not: null }, targetedBy: { some: {} } },
      select: { id: true },
    });
    for (const c of companies) await this.enqueueScrape(c.id);
    this.logger.log(`Job scrape sweep queued ${companies.length} company board(s)`);
    return companies.length;
  }

  scrapeCompany(companyId: string): Promise<ScrapeOutcome> {
    const running = this.inFlight.get(companyId);
    if (running) return running;
    const run = this.doScrape(companyId).finally(() => this.inFlight.delete(companyId));
    this.inFlight.set(companyId, run);
    return run;
  }

  private async doScrape(companyId: string): Promise<ScrapeOutcome> {
    const company = await this.prisma.company.findUnique({ where: { id: companyId } });
    if (!company) return { status: 'skipped', reason: 'company-not-found' };
    if (!SUPPORTED.has(company.atsType)) return { status: 'skipped', reason: 'unsupported-ats' };
    if (!company.atsBoardSlug) return { status: 'skipped', reason: 'no-board-slug' };
    const client = this.clients.find((c) => c.provider === company.atsType);
    if (!client) return { status: 'skipped', reason: 'unsupported-ats' };

    let feed: FeedJob[];
    try {
      feed = await client.fetchJobs(company.atsBoardSlug);
    } catch (err) {
      // A failed fetch says nothing about which jobs are open, so nothing is touched.
      const message = err instanceof Error ? err.message : 'feed fetch failed';
      this.logger.warn(`Scrape of company ${companyId} failed: ${message}`);
      return { status: 'failed', error: message };
    }

    const stats = await this.persist(companyId, dedupe(feed));
    const changed = stats.created + stats.updated + stats.reactivated;
    const matchesQueued = changed > 0 ? await this.enqueueMatches(companyId) : 0;
    return { status: 'completed', fetched: feed.length, ...stats, matchesQueued };
  }

  private async persist(companyId: string, feed: FeedJob[]) {
    const now = new Date();
    return this.prisma.$transaction(
      async (tx) => {
        const existing = await tx.job.findMany({ where: { companyId } });
        const byExternal = new Map(existing.map((j) => [j.externalId, j]));

        const toCreate: Prisma.JobCreateManyInput[] = [];
        const toUpdate: Array<{ id: string; job: FeedJob }> = [];
        const unchangedIds: string[] = [];
        let reactivated = 0;

        for (const job of feed) {
          const row = byExternal.get(job.externalId);
          if (!row) {
            toCreate.push({ companyId, ...job, firstSeenAt: now, lastSeenAt: now, isActive: true });
            continue;
          }
          const same = row.title === job.title && row.location === job.location && row.url === job.url && row.description === job.description;
          if (same && row.isActive) unchangedIds.push(row.id);
          else {
            if (!row.isActive) reactivated++;
            toUpdate.push({ id: row.id, job });
          }
        }

        if (toCreate.length > 0) await tx.job.createMany({ data: toCreate, skipDuplicates: true });
        for (const { id, job } of toUpdate) {
          await tx.job.update({
            where: { id },
            data: { title: job.title, location: job.location, url: job.url, description: job.description, lastSeenAt: now, isActive: true },
          });
        }
        if (unchangedIds.length > 0) await tx.job.updateMany({ where: { id: { in: unchangedIds } }, data: { lastSeenAt: now } });

        // Changed content invalidates earlier rankings: they are recomputed by the next match run.
        if (toUpdate.length > 0) await tx.jobMatch.deleteMany({ where: { jobId: { in: toUpdate.map((u) => u.id) } } });

        const feedIds = feed.map((j) => j.externalId);
        const { count: deactivated } = await tx.job.updateMany({
          where: { companyId, isActive: true, externalId: { notIn: feedIds } },
          data: { isActive: false },
        });
        await tx.company.update({ where: { id: companyId }, data: { lastScrapedAt: now } });

        return {
          created: toCreate.length,
          updated: toUpdate.length - reactivated,
          reactivated,
          unchanged: unchangedIds.length,
          deactivated,
        };
      },
      { timeout: 30_000, maxWait: 10_000 },
    );
  }

  /** One `match` job per user who targets the company (collapsed while one is already waiting). */
  private async enqueueMatches(companyId: string): Promise<number> {
    const links = await this.prisma.userTargetCompany.findMany({ where: { companyId }, select: { userId: true } });
    if (links.length === 0) return 0;
    try {
      await this.queue.declare(MATCH_QUEUE, { policy: 'short' });
      for (const { userId } of links) {
        await this.queue.send<MatchPayload>(MATCH_QUEUE, { userId }, { singletonKey: `match:${userId}`, retryLimit: 1, retryDelaySeconds: 30 });
      }
    } catch (err) {
      this.logger.warn(`Could not queue match jobs for company ${companyId}: ${err instanceof Error ? err.message : 'error'}`);
      return 0;
    }
    return links.length;
  }

  /** Asks for a normal match run (only jobs without a current ranking). Best effort. */
  async enqueueMatch(userId: string): Promise<void> {
    try {
      await this.queue.declare(MATCH_QUEUE, { policy: 'short' });
      await this.queue.send<MatchPayload>(MATCH_QUEUE, { userId }, { singletonKey: `match:${userId}`, retryLimit: 1, retryDelaySeconds: 30 });
    } catch (err) {
      this.logger.warn(`Could not queue a match for user ${userId}: ${err instanceof Error ? err.message : 'error'}`);
    }
  }

  /** Asks for a re-rank of everything for one user (profile or resume changed). Best effort. */
  async enqueueFullMatch(userId: string): Promise<void> {
    try {
      await this.queue.declare(MATCH_QUEUE, { policy: 'short' });
      await this.queue.send<MatchPayload>(MATCH_QUEUE, { userId, force: true }, { singletonKey: `match:force:${userId}`, retryLimit: 1, retryDelaySeconds: 30 });
    } catch (err) {
      this.logger.warn(`Could not queue a re-match for user ${userId}: ${err instanceof Error ? err.message : 'error'}`);
    }
  }
}

/** A feed that repeats an id keeps its last entry, so the unique key is never violated. */
function dedupe(feed: FeedJob[]): FeedJob[] {
  return [...new Map(feed.map((j) => [j.externalId, j])).values()];
}

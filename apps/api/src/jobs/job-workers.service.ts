import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { QueueService } from '../queue/queue.service';
import { JOB_SCRAPE_CRON, JOB_SCRAPE_QUEUE, MATCH_QUEUE, JobScrapeService, type JobScrapePayload, type MatchPayload } from './job-scrape.service';
import { JobMatchService } from './job-match.service';

/** Registers the `job-scrape` and `match` workers and the 6-hourly schedule (only when workers are enabled). */
@Injectable()
export class JobWorkersService implements OnModuleInit {
  private readonly logger = new Logger(JobWorkersService.name);

  constructor(
    private readonly queue: QueueService,
    private readonly scraper: JobScrapeService,
    private readonly matcher: JobMatchService,
  ) {}

  async onModuleInit(): Promise<void> {
    if (!this.queue.workersEnabled) return;
    await this.queue.declare(JOB_SCRAPE_QUEUE, { policy: 'short' });
    await this.queue.declare(MATCH_QUEUE, { policy: 'short' });
    await this.queue.work<JobScrapePayload>(JOB_SCRAPE_QUEUE, (job) => this.handleScrape(job.data));
    await this.queue.work<MatchPayload>(MATCH_QUEUE, (job) => this.handleMatch(job.data));
    await this.queue.schedule(JOB_SCRAPE_QUEUE, JOB_SCRAPE_CRON, {});
  }

  /** With a companyId: scrape it. Without (the scheduled job): fan out one job per company. */
  async handleScrape(payload: JobScrapePayload): Promise<void> {
    if (!payload.companyId) {
      await this.scraper.sweep();
      return;
    }
    const outcome = await this.scraper.scrapeCompany(payload.companyId);
    this.logger.log(`job-scrape ${payload.companyId}: ${outcome.status}`);
  }

  async handleMatch(payload: MatchPayload): Promise<void> {
    const result = await this.matcher.matchUser(payload.userId, { force: payload.force === true });
    // The rest of an oversized batch is ranked by a normal (non-forced) run, which skips what is already ranked;
    // a forced follow-up would re-rank the same first jobs forever.
    if (result.deferred > 0) await this.scraper.enqueueMatch(payload.userId);
    this.logger.log(`match ${payload.userId}: ranked ${result.ranked} (${result.rankedByLlm} LLM, ${result.rankedByFallback} fallback), deferred ${result.deferred}`);
  }
}

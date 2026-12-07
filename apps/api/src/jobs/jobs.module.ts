import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { LlmModule } from '../llm/llm.module';
import { AtsCrossCheckService } from './ats-cross-check.service';
import { ATS_FEED_CLIENTS, GreenhouseFeedClient, LeverFeedClient } from './ats-feed.client';
import { JobMatchService } from './job-match.service';
import { JobScrapeService } from './job-scrape.service';
import { JobWorkersService } from './job-workers.service';
import { JobsController } from './jobs.controller';
import { JobsQueryService } from './jobs-query.service';
import { PoliteHttpClient } from './polite-http.client';

@Module({
  imports: [AuthModule, LlmModule],
  controllers: [JobsController],
  providers: [
    // Built by hand: its constructor takes test-only options, not injectable dependencies.
    { provide: PoliteHttpClient, useFactory: () => new PoliteHttpClient() },
    GreenhouseFeedClient,
    LeverFeedClient,
    {
      provide: ATS_FEED_CLIENTS,
      inject: [GreenhouseFeedClient, LeverFeedClient],
      useFactory: (greenhouse: GreenhouseFeedClient, lever: LeverFeedClient) => [greenhouse, lever],
    },
    JobScrapeService,
    JobMatchService,
    JobsQueryService,
    JobWorkersService,
    AtsCrossCheckService,
  ],
  exports: [JobScrapeService, JobMatchService, AtsCrossCheckService],
})
export class JobsModule {}

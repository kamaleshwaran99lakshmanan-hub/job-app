import { BadRequestException, Controller, Get, Query, UseGuards } from '@nestjs/common';
import { JobListQuerySchema, type JobListResponse } from '@job-assistant/shared';
import type { AuthUser } from '../auth/auth.types';
import { CurrentUser, JwtAuthGuard } from '../auth/jwt-auth.guard';
import { JobsQueryService } from './jobs-query.service';

@Controller('jobs')
@UseGuards(JwtAuthGuard)
export class JobsController {
  constructor(private readonly jobs: JobsQueryService) {}

  /** Jobs from the caller's target companies with their fit score and application status. */
  @Get()
  list(@CurrentUser() user: AuthUser, @Query() query: Record<string, unknown>): Promise<JobListResponse> {
    const parsed = JobListQuerySchema.safeParse(query);
    if (!parsed.success) {
      throw new BadRequestException({
        message: 'Invalid query parameters',
        issues: parsed.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
      });
    }
    return this.jobs.list(user.id, parsed.data);
  }
}

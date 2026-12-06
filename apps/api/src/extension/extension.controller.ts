import { BadRequestException, Body, Controller, Get, HttpCode, Param, Post, Query, UseGuards } from '@nestjs/common';
import {
  DraftAnswerRequestSchema,
  ExtensionEventRequestSchema,
  type DraftAnswerResponse,
  type ExtensionEventResponse,
  type ExtensionPrefillResponse,
} from '@job-assistant/shared';
import type { AuthUser } from '../auth/auth.types';
import { CurrentUser, ExtensionAccessible, JwtAuthGuard } from '../auth/jwt-auth.guard';
import { ExtensionService } from './extension.service';

const bad = (message: string, issues: Array<{ path: PropertyKey[]; message: string }>) =>
  new BadRequestException({ message, issues: issues.map((i) => ({ path: i.path.join('.'), message: i.message })) });

@Controller('extension')
@UseGuards(JwtAuthGuard)
@ExtensionAccessible()
export class ExtensionController {
  constructor(private readonly extension: ExtensionService) {}

  /** `?url=` for the page the user is on (works even when we have not scraped the job). */
  @Get('prefill')
  prefillByUrl(@CurrentUser() user: AuthUser, @Query('url') url: unknown): Promise<ExtensionPrefillResponse> {
    if (typeof url !== 'string' || url.length === 0 || url.length > 2000) throw new BadRequestException('Query parameter "url" is required');
    return this.extension.prefillByUrl(user, url);
  }

  @Get('prefill/:jobId')
  prefillByJob(@CurrentUser() user: AuthUser, @Param('jobId') jobId: string): Promise<ExtensionPrefillResponse> {
    return this.extension.prefillByJobId(user, jobId);
  }

  @Post('draft-answer')
  @HttpCode(200)
  draft(@CurrentUser() user: AuthUser, @Body() body: unknown): Promise<DraftAnswerResponse> {
    const parsed = DraftAnswerRequestSchema.safeParse(body);
    if (!parsed.success) throw bad('Invalid request', parsed.error.issues);
    return this.extension.draftAnswer(user.id, parsed.data);
  }

  @Post('events')
  @HttpCode(200)
  event(@CurrentUser() user: AuthUser, @Body() body: unknown): Promise<ExtensionEventResponse> {
    const parsed = ExtensionEventRequestSchema.safeParse(body);
    if (!parsed.success) throw bad('Invalid request', parsed.error.issues);
    return this.extension.recordEvent(user.id, parsed.data);
  }
}

import { BadRequestException, Controller, ForbiddenException, HttpCode, Post, UseGuards } from '@nestjs/common';
import type { TriggerSyncResponse } from '@job-assistant/shared';
import type { AuthUser } from '../auth/auth.types';
import { CurrentUser, JwtAuthGuard } from '../auth/jwt-auth.guard';
import { ConsentRequiredError, EmailSyncService, GmailNotConnectedError } from './email-sync.service';

@Controller('emails')
@UseGuards(JwtAuthGuard)
export class SyncController {
  constructor(private readonly sync: EmailSyncService) {}

  /** Queues a background Gmail sync for the caller. 400 when Gmail is not connected, 403 without consent. */
  @Post('sync')
  @HttpCode(202)
  async trigger(@CurrentUser() user: AuthUser): Promise<TriggerSyncResponse> {
    try {
      return await this.sync.trigger(user.id);
    } catch (err) {
      if (err instanceof GmailNotConnectedError) throw new BadRequestException(err.message);
      if (err instanceof ConsentRequiredError) throw new ForbiddenException(err.message);
      throw err;
    }
  }
}

import { BadRequestException, Body, Controller, Get, HttpCode, Param, Post, Query, UseGuards } from '@nestjs/common';
import {
  ApplicationListQuerySchema,
  ConfirmApplicationRequestSchema,
  type ApplicationItem,
  type ApplicationListResponse,
} from '@job-assistant/shared';
import type { AuthUser } from '../auth/auth.types';
import { CurrentUser, ExtensionAccessible, JwtAuthGuard } from '../auth/jwt-auth.guard';
import { ApplicationsService } from './applications.service';

@Controller('applications')
@UseGuards(JwtAuthGuard)
@ExtensionAccessible()
export class ApplicationsController {
  constructor(private readonly applications: ApplicationsService) {}

  @Get()
  list(@CurrentUser() user: AuthUser, @Query() query: unknown): Promise<ApplicationListResponse> {
    const parsed = ApplicationListQuerySchema.safeParse(query);
    if (!parsed.success) throw new BadRequestException({ message: 'Invalid query', issues: parsed.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })) });
    return this.applications.list(user.id, parsed.data.limit, parsed.data.offset);
  }

  @Post(':id/confirm')
  @HttpCode(200)
  confirm(@CurrentUser() user: AuthUser, @Param('id') id: string, @Body() body: unknown): Promise<ApplicationItem> {
    const parsed = ConfirmApplicationRequestSchema.safeParse(body ?? {});
    if (!parsed.success) throw new BadRequestException({ message: 'Invalid request', issues: parsed.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })) });
    return this.applications.confirm(user.id, id, parsed.data);
  }
}

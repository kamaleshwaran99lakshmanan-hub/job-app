import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  NotFoundException,
  Param,
  Post,
  Query,
  Res,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import {
  CheckPasteEmailRequestSchema,
  EmailListQuerySchema,
  type DeleteEmailResponse,
  type EmailListResponse,
  type RiskReportResponse,
} from '@job-assistant/shared';
import type { AuthUser } from '../auth/auth.types';
import { CurrentUser, JwtAuthGuard } from '../auth/jwt-auth.guard';
import { EmailCheckService } from './email-check.service';
import { MAX_EML_BYTES } from './email-parser.service';

@Controller('emails')
@UseGuards(JwtAuthGuard)
export class EmailsController {
  constructor(private readonly checks: EmailCheckService) {}

  /** 201 for a new report, 200 when an identical email was already checked (unless ?force=true). */
  @Post('check')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: MAX_EML_BYTES, files: 1 } }))
  async check(
    @CurrentUser() user: AuthUser,
    @UploadedFile() file: Express.Multer.File | undefined,
    @Body() body: unknown,
    @Query('force') force: string | undefined,
    @Res({ passthrough: true }) res: { status(code: number): unknown },
  ): Promise<RiskReportResponse> {
    const options = { force: force === 'true' || force === '1' };
    const outcome = file
      ? await this.checks.checkEml(user.id, file.buffer, options)
      : await this.checks.checkPaste(user.id, parsePaste(body), options);
    res.status(outcome.created ? 201 : 200);
    return outcome.report;
  }

  /** The caller's checked emails, newest first. Always scoped to the session user. */
  @Get()
  list(@CurrentUser() user: AuthUser, @Query() query: Record<string, unknown>): Promise<EmailListResponse> {
    const parsed = EmailListQuerySchema.safeParse(query);
    if (!parsed.success) {
      throw new BadRequestException({
        message: 'Invalid query parameters',
        issues: parsed.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
      });
    }
    return this.checks.listEmails(user.id, parsed.data);
  }

  @Get(':id/report')
  async report(@CurrentUser() user: AuthUser, @Param('id') id: string): Promise<RiskReportResponse> {
    const report = await this.checks.getReport(user.id, id);
    if (!report) throw new NotFoundException(`No report found for email ${id}`);
    return report;
  }

  /** Deletes the caller's email and its report; other users' emails are indistinguishable from missing ones. */
  @Delete(':id')
  async remove(@CurrentUser() user: AuthUser, @Param('id') id: string): Promise<DeleteEmailResponse> {
    if (!(await this.checks.deleteEmail(user.id, id))) throw new NotFoundException(`No email found for ${id}`);
    return { deleted: true, emailId: id };
  }
}

function parsePaste(body: unknown) {
  const parsed = CheckPasteEmailRequestSchema.safeParse(body);
  if (!parsed.success) {
    throw new BadRequestException({
      message: 'Provide a .eml file in multipart field "file" or a JSON paste payload',
      issues: parsed.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
    });
  }
  return parsed.data;
}

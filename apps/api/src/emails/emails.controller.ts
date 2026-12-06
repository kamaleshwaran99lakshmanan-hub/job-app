import {
  BadRequestException,
  Body,
  Controller,
  Get,
  NotFoundException,
  Param,
  Post,
  Query,
  Res,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { CheckPasteEmailRequestSchema, type RiskReportResponse } from '@job-assistant/shared';
import { EmailCheckService } from './email-check.service';
import { MAX_EML_BYTES } from './email-parser.service';

@Controller('emails')
export class EmailsController {
  constructor(private readonly checks: EmailCheckService) {}

  /** 201 for a new report, 200 when an identical email was already checked (unless ?force=true). */
  @Post('check')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: MAX_EML_BYTES, files: 1 } }))
  async check(
    @UploadedFile() file: Express.Multer.File | undefined,
    @Body() body: unknown,
    @Query('force') force: string | undefined,
    @Res({ passthrough: true }) res: { status(code: number): unknown },
  ): Promise<RiskReportResponse> {
    const options = { force: force === 'true' || force === '1' };
    const outcome = file
      ? await this.checks.checkEml(file.buffer, options)
      : await this.checks.checkPaste(parsePaste(body), options);
    res.status(outcome.created ? 201 : 200);
    return outcome.report;
  }

  @Get(':id/report')
  async report(@Param('id') id: string): Promise<RiskReportResponse> {
    const report = await this.checks.getReport(id);
    if (!report) throw new NotFoundException(`No report found for email ${id}`);
    return report;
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

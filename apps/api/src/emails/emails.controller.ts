import {
  BadRequestException,
  Body,
  Controller,
  Post,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import {
  CheckPasteEmailRequestSchema,
  EmailCheckPreviewResponseSchema,
  type EmailCheckPreviewResponse,
} from '@job-assistant/shared';
import { EmailCheckService } from './email-check.service';
import { MAX_EML_BYTES } from './email-parser.service';

@Controller('emails')
export class EmailsController {
  constructor(private readonly checks: EmailCheckService) {}

  /** Temporary P3 preview endpoint: deterministic signals only, nothing is persisted. */
  @Post('check')
  @UseInterceptors(
    FileInterceptor('file', { limits: { fileSize: MAX_EML_BYTES, files: 1 } }),
  )
  async check(
    @UploadedFile() file: Express.Multer.File | undefined,
    @Body() body: unknown,
  ): Promise<EmailCheckPreviewResponse> {
    const result = file
      ? await this.checks.checkEml(file.buffer)
      : await this.checks.checkPaste(parsePaste(body));
    return EmailCheckPreviewResponseSchema.parse(result);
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

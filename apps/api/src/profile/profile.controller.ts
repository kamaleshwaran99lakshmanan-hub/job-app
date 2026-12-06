import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Post,
  Put,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import {
  MAX_RESUME_BYTES,
  UpdateProfileRequestSchema,
  type DeleteResumeResponse,
  type ProfileResponse,
  type ResumeVersion,
} from '@job-assistant/shared';
import type { AuthUser } from '../auth/auth.types';
import { CurrentUser, JwtAuthGuard } from '../auth/jwt-auth.guard';
import { ProfileService } from './profile.service';

@Controller('profile')
@UseGuards(JwtAuthGuard)
export class ProfileController {
  constructor(private readonly profile: ProfileService) {}

  @Get()
  get(@CurrentUser() user: AuthUser): Promise<ProfileResponse> {
    return this.profile.get(user.id);
  }

  @Put()
  update(@CurrentUser() user: AuthUser, @Body() body: unknown): Promise<ProfileResponse> {
    const parsed = UpdateProfileRequestSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException({
        message: 'Invalid profile',
        issues: parsed.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
      });
    }
    return this.profile.update(user.id, parsed.data);
  }

  /** multipart/form-data: `file` (PDF, max 5 MB) and an optional `label`. */
  @Post('resumes')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: MAX_RESUME_BYTES, files: 1, fields: 5 } }))
  async upload(
    @CurrentUser() user: AuthUser,
    @UploadedFile() file: Express.Multer.File | undefined,
    @Body() body: { label?: unknown },
  ): Promise<ResumeVersion> {
    if (!file) throw new BadRequestException('Send the PDF in multipart field "file"');
    const label = typeof body?.label === 'string' ? body.label : undefined;
    return this.profile.addResume(user.id, { buffer: file.buffer, originalname: file.originalname }, label);
  }

  @Delete('resumes/:versionId')
  async removeResume(@CurrentUser() user: AuthUser, @Param('versionId') versionId: string): Promise<DeleteResumeResponse> {
    await this.profile.deleteResume(user.id, versionId);
    return { deleted: true, versionId };
  }
}

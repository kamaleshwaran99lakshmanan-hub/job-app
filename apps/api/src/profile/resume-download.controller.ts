import { Controller, ForbiddenException, Get, NotFoundException, Param, Query, Res, StreamableFile } from '@nestjs/common';
import { ProfileService } from './profile.service';

/**
 * Not behind the session guard on purpose: the extension's background worker downloads the PDF with the
 * 60-second signed link it was just handed. The HMAC (resume + user + expiry) is the credential.
 */
@Controller('profile/resumes')
export class ResumeDownloadController {
  constructor(private readonly profile: ProfileService) {}

  @Get(':versionId/signed')
  async download(
    @Param('versionId') versionId: string,
    @Query('uid') uid: unknown,
    @Query('exp') exp: unknown,
    @Query('sig') sig: unknown,
    @Res({ passthrough: true }) res: { setHeader(name: string, value: string): unknown },
  ): Promise<StreamableFile> {
    if (typeof uid !== 'string' || typeof exp !== 'string' || typeof sig !== 'string' || !/^\d{1,12}$/.test(exp) || sig.length > 100) {
      throw new ForbiddenException('Invalid or expired link');
    }
    const file = await this.profile.readSignedResume(versionId, uid, Number(exp), sig);
    if (!file) throw new NotFoundException('Resume not found');
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    const asciiName = file.filename.replace(/[^A-Za-z0-9._ -]/g, '_') || 'resume.pdf';
    return new StreamableFile(file.buffer, { type: 'application/pdf', disposition: `attachment; filename="${asciiName}"` });
  }
}

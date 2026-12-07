import { randomUUID } from 'node:crypto';
import { BadRequestException, ConflictException, ForbiddenException, Inject, Injectable, NotFoundException, PayloadTooLargeException } from '@nestjs/common';
import {
  MAX_RESUME_BYTES,
  MAX_RESUME_VERSIONS,
  SIGNED_URL_TTL_SECONDS,
  ResumeVersionSchema,
  SavedAnswersSchema,
  type ProfileResponse,
  type ResumeVersion,
  type UpdateProfileRequest,
} from '@job-assistant/shared';
import { Prisma } from '../generated/prisma/client';
import { JobScrapeService } from '../jobs/job-scrape.service';
import { PrismaService } from '../prisma/prisma.service';
import { extractPdfText, hasPdfMagic } from './pdf-text';
import { ResumeUrlSigner } from './resume-url-signer';
import { RESUME_STORAGE, type ResumeStorage } from './resume-storage';

const json = (v: unknown): Prisma.InputJsonValue => v as Prisma.InputJsonValue;
const PREVIEW_CHARS = 500;

/** Stored shape: the public ResumeVersion plus the longer text the matcher reads. */
type StoredResume = ResumeVersion & { extractedText?: string };

@Injectable()
export class ProfileService {
  constructor(
    private readonly prisma: PrismaService,
    @Inject(RESUME_STORAGE) private readonly storage: ResumeStorage,
    private readonly jobs: JobScrapeService,
    private readonly signer: ResumeUrlSigner,
  ) {}

  async get(userId: string): Promise<ProfileResponse> {
    return toResponse(await this.ensure(userId));
  }

  async update(userId: string, input: UpdateProfileRequest): Promise<ProfileResponse> {
    await this.ensure(userId);
    const row = await this.prisma.profile.update({
      where: { userId },
      data: {
        ...(input.targetRoles ? { targetRoles: input.targetRoles } : {}),
        ...(input.locations ? { locations: input.locations } : {}),
        ...(input.savedAnswers ? { savedAnswers: json(input.savedAnswers) } : {}),
      },
    });
    // Roles/locations decide which jobs are ranked, so rankings are recomputed.
    if (input.targetRoles || input.locations) await this.jobs.enqueueFullMatch(userId);
    return toResponse(row);
  }

  /** The most recently uploaded resume with its full extracted text, or null when there is none. */
  async primaryResume(userId: string): Promise<{ version: ResumeVersion; text: string } | null> {
    const row = await this.prisma.profile.findUnique({ where: { userId }, select: { resumeVersions: true } });
    const latest = [...parseStored(row?.resumeVersions)].sort((a, b) => Date.parse(a.uploadedAt) - Date.parse(b.uploadedAt)).at(-1);
    return latest ? { version: toPublicResume(latest), text: latest.extractedText ?? latest.textPreview } : null;
  }

  /** A 60-second signed download link for one of the user's resumes. */
  async signResumeUrl(userId: string, versionId: string): Promise<{ url: string; expiresAt: Date }> {
    if (this.storage.createReadUrl) {
      const row = await this.prisma.profile.findUnique({ where: { userId }, select: { resumeVersions: true } });
      const version = parseStored(row?.resumeVersions).find((v) => v.id === versionId);
      // Native storage URL (Azure Blob SAS) when the storage supports it; otherwise the API's HMAC link.
      if (version) return this.storage.createReadUrl(version.storageKey, SIGNED_URL_TTL_SECONDS, version.filename);
    }
    return this.signer.create(versionId, userId);
  }

  /**
   * Validates a signed link and returns the PDF. 403 for a bad or expired signature (nothing else is
   * revealed), null when the signature is valid but the resume no longer exists.
   */
  async readSignedResume(versionId: string, userId: string, exp: number, sig: string): Promise<{ buffer: Buffer; filename: string } | null> {
    if (this.signer.verify(versionId, userId, exp, sig) !== 'ok') throw new ForbiddenException('Invalid or expired link');
    const row = await this.prisma.profile.findUnique({ where: { userId }, select: { resumeVersions: true } });
    const version = parseStored(row?.resumeVersions).find((v) => v.id === versionId);
    if (!version) return null;
    try {
      return { buffer: await this.storage.getBuffer(version.storageKey), filename: version.filename };
    } catch {
      return null;
    }
  }

  async addResume(userId: string, file: { buffer: Buffer; originalname: string }, label?: string): Promise<ResumeVersion> {
    if (file.buffer.length > MAX_RESUME_BYTES) throw new PayloadTooLargeException('Resume exceeds the 5 MB limit');
    if (!hasPdfMagic(file.buffer)) throw new BadRequestException('Only PDF files are accepted (the file does not start with %PDF-)');

    await this.ensure(userId);
    const existing = await this.prisma.profile.findUniqueOrThrow({ where: { userId }, select: { resumeVersions: true } });
    if (parseStored(existing.resumeVersions).length >= MAX_RESUME_VERSIONS) {
      throw new ConflictException(`You can keep at most ${MAX_RESUME_VERSIONS} resumes. Delete one first.`);
    }

    const extractedText = await extractPdfText(file.buffer);
    const id = randomUUID();
    const filename = safeFilename(file.originalname);
    const stored: StoredResume = {
      id,
      label: (label?.trim() || filename.replace(/\.pdf$/i, '')).slice(0, 100) || 'Resume',
      filename,
      storageKey: `${userId}/${id}.pdf`,
      uploadedAt: new Date().toISOString(),
      textPreview: extractedText.slice(0, PREVIEW_CHARS),
      extractedText,
    };

    // File first: if the database write fails the file is removed again, so nothing is left orphaned.
    await this.storage.put(stored.storageKey, file.buffer, 'application/pdf');
    try {
      await this.prisma.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT id FROM profile WHERE user_id = ${userId} FOR UPDATE`;
        const current = await tx.profile.findUniqueOrThrow({ where: { userId }, select: { resumeVersions: true } });
        const versions = parseStored(current.resumeVersions);
        if (versions.length >= MAX_RESUME_VERSIONS) throw new ConflictException(`You can keep at most ${MAX_RESUME_VERSIONS} resumes. Delete one first.`);
        await tx.profile.update({ where: { userId }, data: { resumeVersions: json([...versions, stored]) } });
        await tx.auditLog.create({
          data: {
            userId,
            action: 'RESUME_UPLOADED',
            target: id,
            // Never the file name or text: only that a resume exists and how big it was.
            metadata: json({ versionId: id, bytes: file.buffer.length, textExtracted: extractedText.length > 0 }),
          },
        });
      });
    } catch (err) {
      await this.storage.delete(stored.storageKey).catch(() => undefined);
      throw err;
    }
    await this.jobs.enqueueFullMatch(userId);
    return toPublicResume(stored);
  }

  async deleteResume(userId: string, versionId: string): Promise<void> {
    const storageKey = await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM profile WHERE user_id = ${userId} FOR UPDATE`;
      const current = await tx.profile.findUnique({ where: { userId }, select: { resumeVersions: true } });
      const versions = parseStored(current?.resumeVersions);
      const target = versions.find((v) => v.id === versionId);
      if (!current || !target) throw new NotFoundException(`No resume found for ${versionId}`);
      await tx.profile.update({ where: { userId }, data: { resumeVersions: json(versions.filter((v) => v.id !== versionId)) } });
      await tx.auditLog.create({ data: { userId, action: 'RESUME_DELETED', target: versionId, metadata: json({}) } });
      return target.storageKey;
    });
    await this.storage.delete(storageKey);
    await this.jobs.enqueueFullMatch(userId);
  }

  /** Creates the empty profile on first use (accounts made before profiles existed, or via OAuth only). */
  private ensure(userId: string) {
    return this.prisma.profile.upsert({
      where: { userId },
      update: {},
      create: { userId, resumeVersions: [], savedAnswers: {}, targetRoles: [], locations: [] },
    });
  }
}

function parseStored(raw: unknown): StoredResume[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((item) => {
    const parsed = ResumeVersionSchema.safeParse(item);
    if (!parsed.success) return [];
    const extra = (item as { extractedText?: unknown }).extractedText;
    return [{ ...parsed.data, ...(typeof extra === 'string' ? { extractedText: extra } : {}) }];
  });
}

/** The long extracted text stays server-side; clients get the short preview. */
function toPublicResume(v: StoredResume): ResumeVersion {
  const { extractedText: _drop, ...rest } = v;
  return rest;
}

function toResponse(row: { resumeVersions: unknown; savedAnswers: unknown; targetRoles: string[]; locations: string[] }): ProfileResponse {
  const answers = SavedAnswersSchema.safeParse(row.savedAnswers);
  return {
    resumeVersions: parseStored(row.resumeVersions).map(toPublicResume),
    savedAnswers: answers.success ? answers.data : {},
    targetRoles: row.targetRoles,
    locations: row.locations,
  };
}

/** Original names are display text only; path and control characters are dropped. */
function safeFilename(name: string): string {
  const base = name.split(/[\\/]/).pop() ?? '';
  const cleaned = base.replace(/[\u0000-\u001f\u007f<>:"|?*]/g, '').trim().slice(0, 200);
  return cleaned || 'resume.pdf';
}

import { Injectable, NotFoundException } from '@nestjs/common';
import {
  type ApplicationItem,
  type ApplicationListResponse,
  type ApplicationStatus,
  type ConfirmApplicationRequest,
} from '@job-assistant/shared';
import { z } from 'zod';
import { Prisma } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';

const json = (v: unknown): Prisma.InputJsonValue => v as Prisma.InputJsonValue;
const RANK: Record<ApplicationStatus, number> = { OPENED: 1, PREFILLED: 2, SUBMITTED: 3 };
const include = { job: { include: { company: { select: { id: true, name: true } } } } } satisfies Prisma.ApplicationInclude;
type Row = Prisma.ApplicationGetPayload<{ include: typeof include }>;
const AnswersSchema = z.record(z.string(), z.string());

@Injectable()
export class ApplicationsService {
  constructor(private readonly prisma: PrismaService) {}

  async list(userId: string, limit: number, offset: number): Promise<ApplicationListResponse> {
    const [rows, total] = await Promise.all([
      this.prisma.application.findMany({ where: { userId }, include, orderBy: [{ updatedAt: 'desc' }, { id: 'desc' }], take: limit, skip: offset }),
      this.prisma.application.count({ where: { userId } }),
    ]);
    return { items: rows.map(toItem), total, limit, offset };
  }

  /**
   * The user says they submitted. Only the owner can confirm; confirming twice keeps the first
   * submission time and writes no second audit row.
   */
  async confirm(userId: string, applicationId: string, input: ConfirmApplicationRequest): Promise<ApplicationItem> {
    return this.prisma.$transaction(async (tx) => {
      const existing = await tx.application.findFirst({ where: { id: applicationId, userId }, include });
      if (!existing) throw new NotFoundException(`No application found for ${applicationId}`);
      if (existing.status === 'SUBMITTED') return toItem(existing);
      const updated = await tx.application.update({
        where: { id: existing.id },
        data: {
          status: 'SUBMITTED',
          submittedAt: new Date(),
          ...(input.resumeVersion ? { resumeVersion: input.resumeVersion } : {}),
          ...(input.answers ? { answers: json(input.answers) } : {}),
        },
        include,
      });
      await tx.auditLog.create({
        data: { userId, action: 'APPLICATION_SUBMITTED', target: existing.id, metadata: json({ jobId: existing.jobId, answersStored: Boolean(input.answers) }) },
      });
      return toItem(updated);
    });
  }

  /**
   * Moves an application forward (OPENED -> PREFILLED), creating it on first sight. It never goes backwards,
   * and SUBMITTED is final. Serialised per (user, job) so two tabs cannot create duplicates.
   */
  async advance(
    userId: string,
    jobId: string,
    target: Exclude<ApplicationStatus, 'SUBMITTED'>,
    resumeVersion?: string,
  ): Promise<{ id: string; status: ApplicationStatus }> {
    return this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`application:${userId}:${jobId}`}))`;
      const rows = await tx.application.findMany({ where: { userId, jobId }, orderBy: [{ updatedAt: 'desc' }] });
      const current = [...rows].sort((a, b) => RANK[b.status] - RANK[a.status])[0];
      if (!current) {
        const created = await tx.application.create({ data: { userId, jobId, status: target, resumeVersion: resumeVersion ?? '' } });
        return { id: created.id, status: created.status };
      }
      if (current.status === 'SUBMITTED' || RANK[current.status] > RANK[target]) return { id: current.id, status: current.status };
      const updated = await tx.application.update({
        where: { id: current.id },
        data: { status: target, ...(resumeVersion ? { resumeVersion } : {}) },
      });
      return { id: updated.id, status: updated.status };
    });
  }
}

function toItem(row: Row): ApplicationItem {
  const answers = AnswersSchema.safeParse(row.answers);
  return {
    id: row.id,
    status: row.status,
    resumeVersion: row.resumeVersion,
    answers: answers.success ? answers.data : {},
    submittedAt: row.submittedAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    job: { id: row.job.id, title: row.job.title, location: row.job.location, url: row.job.url, isActive: row.job.isActive },
    company: { id: row.job.company.id, name: row.job.company.name },
  };
}

import { Injectable } from '@nestjs/common';
import {
  CheckerErrorSchema,
  DeterministicSignalSchema,
  ParsedEmailFieldsSchema,
  RiskReportResponseSchema,
  type CheckerError,
  type DeterministicSignal,
  type ParsedEmailFields,
  type RiskBand,
  type RiskReportResponse,
} from '@job-assistant/shared';
import { z } from 'zod';
import { Prisma } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import type { ParsedEmail } from './email.types';

export interface NewReport {
  userId: string;
  email: ParsedEmail;
  parsedFields: ParsedEmailFields;
  score: number;
  band: RiskBand;
  signals: DeterministicSignal[];
  summary: string;
  recommendedAction: string;
  checkerErrors: CheckerError[];
}

const json = (value: unknown): Prisma.InputJsonValue => value as Prisma.InputJsonValue;

type EmailWithReport = Prisma.EmailGetPayload<{ include: { riskReport: true } }>;

@Injectable()
export class EmailReportRepository {
  constructor(private readonly prisma: PrismaService) {}

  async findByContentHash(userId: string, contentHash: string): Promise<RiskReportResponse | null> {
    const row = await this.prisma.email.findFirst({
      where: { userId, contentHash, riskReport: { isNot: null } },
      orderBy: { createdAt: 'desc' },
      include: { riskReport: true },
    });
    return row ? this.toResponse(row, true) : null;
  }

  async findByEmailId(userId: string, emailId: string): Promise<RiskReportResponse | null> {
    const row = await this.prisma.email.findFirst({
      where: { id: emailId, userId },
      include: { riskReport: true },
    });
    return row?.riskReport ? this.toResponse(row, false) : null;
  }

  /** Raw bodies are never persisted: only metadata, the hash and structured parsed fields. */
  async create(input: NewReport): Promise<RiskReportResponse> {
    const row = await this.prisma.$transaction(async (tx) => {
      const email = await tx.email.create({
        data: {
          userId: input.userId,
          source: input.email.source,
          contentHash: input.email.contentHash,
          sender: input.email.from.address ?? input.email.from.name ?? '',
          subject: input.email.subject,
          parsedFields: json(input.parsedFields),
          receivedAt: input.email.date ?? new Date(),
          riskReport: {
            create: {
              score: input.score,
              band: input.band,
              signals: json(input.signals),
              summary: input.summary,
              recommendedAction: input.recommendedAction,
              checkerErrors: json(input.checkerErrors),
            },
          },
        },
        include: { riskReport: true },
      });
      await tx.auditLog.create({
        data: {
          userId: input.userId,
          action: 'EMAIL_CHECKED',
          target: email.id,
          metadata: json({
            source: input.email.source,
            score: input.score,
            band: input.band,
            degradedMode: input.email.degradedMode,
            contentHash: input.email.contentHash,
          }),
        },
      });
      return email;
    });
    return this.toResponse(row, false);
  }

  /** Deletes only when the email belongs to the user; cascades to risk_reports. Stores no email content. */
  async deleteByEmailId(userId: string, emailId: string): Promise<boolean> {
    return this.prisma.$transaction(async (tx) => {
      const { count } = await tx.email.deleteMany({ where: { id: emailId, userId } });
      if (count === 0) return false;
      await tx.auditLog.create({ data: { userId, action: 'EMAIL_DELETED', target: emailId, metadata: json({}) } });
      return true;
    });
  }

  private toResponse(row: EmailWithReport, deduplicated: boolean): RiskReportResponse {
    const report = row.riskReport;
    if (!report) throw new Error(`Email ${row.id} has no risk report`);
    return RiskReportResponseSchema.parse({
      emailId: row.id,
      reportId: report.id,
      source: row.source,
      degradedMode: row.source === 'PASTE',
      deduplicated,
      score: report.score,
      band: report.band,
      recommendedAction: report.recommendedAction,
      summary: report.summary,
      parsedFields: ParsedEmailFieldsSchema.parse(row.parsedFields),
      signals: z.array(DeterministicSignalSchema).parse(report.signals),
      checkerErrors: z.array(CheckerErrorSchema).parse(report.checkerErrors),
      createdAt: report.createdAt.toISOString(),
    });
  }
}

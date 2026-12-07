import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import type { AddCompanyRequest, CompanyItem, CompanyListResponse, ScrapeTriggerResponse } from '@job-assistant/shared';
import { Prisma } from '../generated/prisma/client';
import { JobScrapeService } from '../jobs/job-scrape.service';
import { PrismaService } from '../prisma/prisma.service';
import { normalizeOfficialDomain } from './company-domain';

const json = (v: unknown): Prisma.InputJsonValue => v as Prisma.InputJsonValue;

const PROBLEMS = {
  invalid: 'officialDomain is not a valid registrable domain (for example acme.com).',
  'free-mail': 'officialDomain cannot be a free mail provider; use the company\'s own domain.',
  'shared-platform': 'officialDomain cannot be a job board or hosting platform; use the company\'s own domain.',
} as const;

const withCount = {
  _count: { select: { jobs: { where: { isActive: true } } } },
} satisfies Prisma.CompanyInclude;

type CompanyRow = Prisma.CompanyGetPayload<{ include: typeof withCount }>;

@Injectable()
export class CompaniesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly scraper: JobScrapeService,
  ) {}

  async list(userId: string): Promise<CompanyListResponse> {
    const links = await this.prisma.userTargetCompany.findMany({
      where: { userId },
      include: { company: { include: withCount } },
      orderBy: [{ createdAt: 'desc' }, { companyId: 'asc' }],
    });
    return { items: links.map((l) => toItem(l.company)) };
  }

  /**
   * Companies are global (unique on official domain) and shared between users, so an existing row is
   * never overwritten by a later user: only fields that are still empty are filled in.
   * Returns `created: false` when this user already targeted the company.
   */
  async add(userId: string, input: AddCompanyRequest): Promise<{ item: CompanyItem; created: boolean }> {
    const normalized = normalizeOfficialDomain(input.officialDomain);
    if ('problem' in normalized) throw new BadRequestException(PROBLEMS[normalized.problem]);

    return this.prisma.$transaction(async (tx) => {
      // Native INSERT .. ON CONFLICT: two users adding the same domain at once cannot collide.
      const company0 = await tx.company.upsert({
        where: { officialDomain: normalized.domain },
        update: {},
        create: {
          name: input.name,
          officialDomain: normalized.domain,
          careersUrl: input.careersUrl ?? null,
          atsType: input.atsType,
          atsBoardSlug: input.atsBoardSlug ?? null,
        },
      });
      const fill: Prisma.CompanyUpdateInput = {};
      if (!company0.careersUrl && input.careersUrl) fill.careersUrl = input.careersUrl;
      if (company0.atsType === 'UNKNOWN' && input.atsType !== 'UNKNOWN') fill.atsType = input.atsType;
      if (!company0.atsBoardSlug && input.atsBoardSlug) fill.atsBoardSlug = input.atsBoardSlug;
      if (Object.keys(fill).length > 0) await tx.company.update({ where: { id: company0.id }, data: fill });
      const company = await tx.company.findUniqueOrThrow({ where: { id: company0.id }, include: withCount });

      const { count } = await tx.userTargetCompany.createMany({ data: [{ userId, companyId: company.id }], skipDuplicates: true });
      if (count > 0) {
        await tx.auditLog.create({
          data: {
            userId,
            action: 'COMPANY_ADDED',
            target: company.id,
            metadata: json({ officialDomain: company.officialDomain, atsType: company.atsType }),
          },
        });
      }
      return { item: toItem(company), created: count > 0 };
    });
  }

  /** Removes only this user's link (and their rankings for the company's jobs); the global company stays. */
  async unlink(userId: string, companyId: string): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      const { count } = await tx.userTargetCompany.deleteMany({ where: { userId, companyId } });
      if (count === 0) throw new NotFoundException(`No target company found for ${companyId}`);
      await tx.jobMatch.deleteMany({ where: { userId, job: { companyId } } });
      await tx.auditLog.create({ data: { userId, action: 'COMPANY_REMOVED', target: companyId, metadata: json({}) } });
    });
  }

  async triggerScrape(userId: string, companyId: string): Promise<ScrapeTriggerResponse> {
    const link = await this.prisma.userTargetCompany.findUnique({ where: { userId_companyId: { userId, companyId } } });
    if (!link) throw new NotFoundException(`No target company found for ${companyId}`);
    const jobId = await this.scraper.enqueueScrape(companyId);
    return jobId ? { status: 'queued', jobId } : { status: 'already_queued', jobId: null };
  }
}

function toItem(row: CompanyRow): CompanyItem {
  return {
    id: row.id,
    name: row.name,
    officialDomain: row.officialDomain,
    careersUrl: row.careersUrl,
    atsType: row.atsType,
    atsBoardSlug: row.atsBoardSlug,
    activeJobCount: row._count.jobs,
    lastScrapedAt: row.lastScrapedAt?.toISOString() ?? null,
  };
}

import { Injectable } from '@nestjs/common';
import type { JobApplicationStatus, JobListQuery, JobListResponse } from '@job-assistant/shared';
import { Prisma } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';

interface IdRow {
  id: string;
}

@Injectable()
export class JobsQueryService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Sorted by fit score (unranked last) then newest first. The sort needs the user's match and
   * application rows, so ordering and paging happen in SQL; row details are then loaded by id.
   */
  async list(userId: string, query: JobListQuery): Promise<JobListResponse> {
    const where: Prisma.Sql[] = [Prisma.sql`utc.user_id = ${userId}`];
    if (query.activeOnly) where.push(Prisma.sql`j.is_active = true`);
    if (query.companyId) where.push(Prisma.sql`j.company_id = ${query.companyId}`);
    if (query.minFitScore !== undefined) where.push(Prisma.sql`m.fit_score >= ${query.minFitScore}`);
    if (query.status === 'UNAPPLIED') where.push(Prisma.sql`a.status IS NULL`);
    else if (query.status) where.push(Prisma.sql`a.status::text = ${query.status}`);

    // The furthest application stage wins when a job has several applications.
    const from = Prisma.sql`
      FROM jobs j
      JOIN user_target_companies utc ON utc.company_id = j.company_id
      LEFT JOIN job_matches m ON m.job_id = j.id AND m.user_id = ${userId}
      LEFT JOIN LATERAL (
        SELECT status FROM applications ap
        WHERE ap.job_id = j.id AND ap.user_id = ${userId}
        ORDER BY CASE ap.status::text WHEN 'SUBMITTED' THEN 3 WHEN 'PREFILLED' THEN 2 ELSE 1 END DESC
        LIMIT 1
      ) a ON true
      WHERE ${Prisma.join(where, ' AND ')}`;

    const [countRows, idRows] = await Promise.all([
      this.prisma.$queryRaw<Array<{ n: bigint }>>(Prisma.sql`SELECT count(*) AS n ${from}`),
      this.prisma.$queryRaw<IdRow[]>(Prisma.sql`
        SELECT j.id ${from}
        ORDER BY m.fit_score DESC NULLS LAST, j.first_seen_at DESC, j.id ASC
        LIMIT ${query.limit} OFFSET ${query.offset}`),
    ]);
    const total = Number(countRows[0]?.n ?? 0);
    const ids = idRows.map((r) => r.id);
    if (ids.length === 0) return { items: [], total, limit: query.limit, offset: query.offset };

    const [jobs, applications] = await Promise.all([
      this.prisma.job.findMany({
        where: { id: { in: ids } },
        include: { company: { select: { name: true } }, matches: { where: { userId } } },
      }),
      this.prisma.application.findMany({ where: { userId, jobId: { in: ids } }, select: { jobId: true, status: true } }),
    ]);
    const byId = new Map(jobs.map((j) => [j.id, j]));
    const rank = { OPENED: 1, PREFILLED: 2, SUBMITTED: 3 } as const;
    const status = new Map<string, JobApplicationStatus>();
    for (const app of applications) {
      const current = status.get(app.jobId);
      if (!current || current === 'UNAPPLIED' || rank[app.status] > rank[current]) status.set(app.jobId, app.status);
    }

    const items = ids.flatMap((id) => {
      const job = byId.get(id);
      if (!job) return [];
      const match = job.matches[0] ?? null;
      return [
        {
          id: job.id,
          companyId: job.companyId,
          companyName: job.company.name,
          title: job.title,
          location: job.location,
          url: job.url,
          isActive: job.isActive,
          firstSeenAt: job.firstSeenAt.toISOString(),
          lastSeenAt: job.lastSeenAt.toISOString(),
          fitScore: match?.fitScore ?? null,
          matchReason: match?.reason ?? null,
          resumeVersionId: match?.resumeVersionId ?? null,
          applicationStatus: status.get(id) ?? 'UNAPPLIED',
        },
      ];
    });
    return { items, total, limit: query.limit, offset: query.offset };
  }
}

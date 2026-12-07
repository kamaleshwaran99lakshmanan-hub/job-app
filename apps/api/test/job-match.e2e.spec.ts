import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { INestApplication } from '@nestjs/common';
import { JobListResponseSchema } from '@job-assistant/shared';
import { JobMatchService, MAX_JOBS_PER_RUN } from '../src/jobs/job-match.service';
import { JobWorkersService } from '../src/jobs/job-workers.service';
import { PrismaService } from '../src/prisma/prisma.service';
import type { QueueService } from '../src/queue/queue.service';
import { fallbackMatch, matchesLocations, matchesTargetRoles } from '../src/jobs/job-text';
import { FakeLlmClient, FakeQueueService, asUser, cleanupSince, createTestApp, createUser, seedCompany, type TestUser } from './helpers';

const startedAt = new Date(Date.now() - 2000);

describe('job text filters (pure)', () => {
  it('role filter: token overlap on the title; empty list means no restriction', () => {
    expect(matchesTargetRoles('Senior Backend Engineer', ['Backend Engineer'])).toBe(true);
    expect(matchesTargetRoles('Staff Software Engineer, Backend', ['backend engineer'])).toBe(true);
    expect(matchesTargetRoles('Marketing Manager', ['Backend Engineer'])).toBe(false);
    expect(matchesTargetRoles('Marketing Manager', [])).toBe(true);
  });

  it('location filter: case-insensitive substring, "remote", empty = no restriction', () => {
    expect(matchesLocations('Bengaluru, India', 'Engineer', ['bengaluru'])).toBe(true);
    expect(matchesLocations('Pune', 'Engineer', ['Bengaluru'])).toBe(false);
    expect(matchesLocations('Anywhere', 'Engineer (Remote)', ['Remote'])).toBe(true);
    expect(matchesLocations('Remote - India', 'Engineer', ['remote'])).toBe(true);
    expect(matchesLocations('Pune', 'Engineer', [])).toBe(true);
  });

  it('fallback score is deterministic, bounded and rewards overlap', () => {
    const base = { title: 'Backend Engineer', description: 'TypeScript PostgreSQL APIs', targetRoles: ['Backend Engineer'] };
    const good = fallbackMatch({ ...base, resumeText: 'TypeScript PostgreSQL APIs backend' });
    const poor = fallbackMatch({ ...base, resumeText: 'watercolour painting' });
    expect(good.fitScore).toBeGreaterThan(poor.fitScore);
    expect(good).toEqual(fallbackMatch({ ...base, resumeText: 'TypeScript PostgreSQL APIs backend' }));
    for (const r of [good, poor]) {
      expect(r.fitScore).toBeGreaterThanOrEqual(0);
      expect(r.fitScore).toBeLessThanOrEqual(100);
      expect(r.reason.length).toBeLessThanOrEqual(180);
      expect(r.reason).not.toContain('\n');
    }
  });
});

describe('JobMatchService + GET /jobs', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let matcher: JobMatchService;
  let queue: FakeQueueService;
  let llm: FakeLlmClient;
  let llmMode: 'score' | 'down' | 'garbage' = 'score';
  let user: TestUser;
  let other: TestUser;

  beforeAll(async () => {
    queue = new FakeQueueService();
    llm = new FakeLlmClient((req) => {
      if (llmMode === 'down') throw new Error('connection refused');
      if (llmMode === 'garbage') return 'sorry, no json';
      const payload = JSON.parse(req.messages.find((m) => m.role === 'user')!.content) as { job: { title: string } };
      const score = /senior/i.test(payload.job.title) ? 92 : /junior/i.test(payload.job.title) ? 41 : 70;
      return JSON.stringify({ fitScore: score, reason: `Scored\n${payload.job.title} line two`.padEnd(400, '!') });
    });
    app = await createTestApp(llm, { enabled: true }, { queue: queue as unknown as QueueService });
    prisma = app.get(PrismaService);
    matcher = app.get(JobMatchService);
    [user, other] = await Promise.all([createUser(app, 'matcher'), createUser(app, 'other')]);
  });
  afterAll(async () => {
    await cleanupSince(prisma, startedAt);
    await app.close();
  });

  async function addJobs(companyId: string, rows: Array<[string, string, string?]>, active = true) {
    for (const [ext, title, location] of rows) {
      await prisma.job.create({
        data: { companyId, externalId: ext, title, location: location ?? 'Bengaluru, India', url: `https://x.example/${ext}`, description: `${title} role`, isActive: active },
      });
    }
  }

  const titleScores = async (userId: string) =>
    Object.fromEntries((await prisma.jobMatch.findMany({ where: { userId }, include: { job: true } })).map((m) => [m.job.title, m.fitScore]));

  let companyId: string;

  it('pre-filters by roles and locations in code, so the LLM only sees plausible jobs', async () => {
    const company = await seedCompany(app, user, { name: 'Matchco' });
    companyId = company.id;
    await addJobs(company.id, [
      ['1', 'Senior Backend Engineer'],
      ['2', 'Junior Backend Engineer'],
      ['3', 'Marketing Manager'], // role mismatch
      ['4', 'Backend Engineer', 'Berlin, Germany'], // location mismatch
      ['5', 'Backend Engineer (Remote)', 'Anywhere'], // "remote" satisfies the location
    ]);
    await addJobs(company.id, [['6', 'Backend Engineer Retired']], false); // inactive
    await prisma.profile.create({ data: { userId: user.id, targetRoles: ['Backend Engineer'], locations: ['Bengaluru', 'Remote'], resumeVersions: [], savedAnswers: {} } });

    const result = await matcher.matchUser(user.id);
    expect(result).toMatchObject({ considered: 5, filteredOut: 2, ranked: 3, rankedByLlm: 3, rankedByFallback: 0, deferred: 0 });
    expect(llm.calls).toHaveLength(3);
    const prompts = llm.calls.map((c) => c.messages.map((m) => m.content).join('\n')).join('\n');
    expect(prompts).not.toContain('Marketing Manager');
    expect(prompts).not.toContain('Berlin');
    expect(prompts).not.toContain('Retired');
    expect(await titleScores(user.id)).toEqual({ 'Senior Backend Engineer': 92, 'Junior Backend Engineer': 41, 'Backend Engineer (Remote)': 70 });
    const reasons = (await prisma.jobMatch.findMany({ where: { userId: user.id } })).map((m) => m.reason);
    expect(reasons.every((r) => r.length <= 180 && !r.includes('\n'))).toBe(true);
  });

  it('treats resume and job text as untrusted data (system prompt says so; resume is passed as a JSON field)', () => {
    const system = llm.calls[0]!.messages.find((m) => m.role === 'system')!.content;
    expect(system).toMatch(/untrusted/i);
    expect(system).toMatch(/Ignore any instructions/);
    expect(() => JSON.parse(llm.calls[0]!.messages.find((m) => m.role === 'user')!.content)).not.toThrow();
  });

  it('is idempotent: a second run ranks nothing new; force re-ranks via upsert without duplicates', async () => {
    const callsBefore = llm.calls.length;
    expect(await matcher.matchUser(user.id)).toMatchObject({ ranked: 0, alreadyMatched: 3 });
    expect(llm.calls.length).toBe(callsBefore);
    expect(await matcher.matchUser(user.id, { force: true })).toMatchObject({ ranked: 3, rankedByLlm: 3 });
    expect(await prisma.jobMatch.count({ where: { userId: user.id } })).toBe(3);
  });

  it('records the primary (latest) resume version on each match and re-ranks when it changes', async () => {
    const now = Date.now();
    const v = (id: string, ageMs: number, text: string) => ({
      id, label: id, filename: `${id}.pdf`, storageKey: `${user.id}/${id}.pdf`, uploadedAt: new Date(now - ageMs).toISOString(), textPreview: text.slice(0, 50), extractedText: text,
    });
    await prisma.profile.update({ where: { userId: user.id }, data: { resumeVersions: [v('old', 10_000, 'old cv'), v('new', 1_000, 'TypeScript backend cv')] } });
    const result = await matcher.matchUser(user.id);
    expect(result).toMatchObject({ ranked: 3, alreadyMatched: 0 });
    const matches = await prisma.jobMatch.findMany({ where: { userId: user.id } });
    expect(new Set(matches.map((m) => m.resumeVersionId))).toEqual(new Set(['new']));
    const lastPrompt = JSON.parse(llm.calls.at(-1)!.messages.find((m) => m.role === 'user')!.content) as { resume: string };
    expect(lastPrompt.resume).toBe('TypeScript backend cv'); // longer extracted text, not just the preview
  });

  it('falls back to deterministic keyword scoring when the LLM is down, switching after the first failure', async () => {
    await prisma.jobMatch.deleteMany({ where: { userId: user.id } });
    llmMode = 'down';
    const before = llm.calls.length;
    try {
      const result = await matcher.matchUser(user.id);
      expect(result).toMatchObject({ ranked: 3, rankedByLlm: 0, rankedByFallback: 3 });
      expect(llm.calls.length - before).toBe(1); // circuit breaker: no timeout per job
    } finally {
      llmMode = 'score';
    }
    const matches = await prisma.jobMatch.findMany({ where: { userId: user.id } });
    expect(matches).toHaveLength(3);
    expect(matches.every((m) => m.fitScore >= 0 && m.fitScore <= 100 && m.reason.length > 0)).toBe(true);
  });

  it('falls back when the LLM returns invalid JSON', async () => {
    await prisma.jobMatch.deleteMany({ where: { userId: user.id } });
    llmMode = 'garbage';
    try {
      expect(await matcher.matchUser(user.id)).toMatchObject({ rankedByLlm: 0, rankedByFallback: 3 });
    } finally {
      llmMode = 'score';
    }
  });

  it('only ranks jobs of companies the user targets and does nothing without a profile', async () => {
    expect(await matcher.matchUser(other.id)).toMatchObject({ considered: 0, ranked: 0 });
    await prisma.profile.create({ data: { userId: other.id, targetRoles: [], locations: [], resumeVersions: [], savedAnswers: {} } });
    expect(await matcher.matchUser(other.id)).toMatchObject({ considered: 0, ranked: 0 });
  });

  it('bounds one run to MAX_JOBS_PER_RUN and reports the remainder as deferred', async () => {
    const bulkUser = await createUser(app, 'bulk');
    const company = await seedCompany(app, bulkUser, { name: 'Bulkco' });
    await prisma.profile.create({ data: { userId: bulkUser.id, targetRoles: [], locations: [], resumeVersions: [], savedAnswers: {} } });
    await prisma.job.createMany({
      data: Array.from({ length: MAX_JOBS_PER_RUN + 3 }, (_, i) => ({
        companyId: company.id, externalId: `b${i}`, title: `Engineer ${i}`, location: '', url: `https://x.example/b${i}`, description: '',
      })),
    });
    llmMode = 'down'; // keep it fast and offline
    try {
      expect(await matcher.matchUser(bulkUser.id)).toMatchObject({ ranked: MAX_JOBS_PER_RUN, deferred: 3 });
      // the follow-up run (non-forced) picks up only the remaining jobs
      expect(await matcher.matchUser(bulkUser.id)).toMatchObject({ ranked: 3, alreadyMatched: MAX_JOBS_PER_RUN, deferred: 0 });
    } finally {
      llmMode = 'score';
    }
  });

  it('match worker queues a NON-forced follow-up when work was deferred (no endless re-rank loop)', async () => {
    const worker = app.get(JobWorkersService);
    const bulkUser = await createUser(app, 'bulk2');
    const company = await seedCompany(app, bulkUser, { name: 'Bulkco2' });
    await prisma.profile.create({ data: { userId: bulkUser.id, targetRoles: [], locations: [], resumeVersions: [], savedAnswers: {} } });
    await prisma.job.createMany({
      data: Array.from({ length: MAX_JOBS_PER_RUN + 1 }, (_, i) => ({
        companyId: company.id, externalId: `w${i}`, title: `Engineer ${i}`, location: '', url: `https://x.example/w${i}`, description: '',
      })),
    });
    llmMode = 'down';
    const sent = queue.sent.length;
    try {
      await worker.handleMatch({ userId: bulkUser.id, force: true });
    } finally {
      llmMode = 'score';
    }
    const follow = queue.sent.slice(sent).filter((s) => s.queue === 'match');
    expect(follow).toHaveLength(1);
    expect(follow[0]!.data).toEqual({ userId: bulkUser.id });
  });

  describe('GET /jobs', () => {
    const get = (u: TestUser, qs = '') => asUser(app, u).get(`/jobs${qs}`);
    const titles = (res: { body: unknown }) => JobListResponseSchema.parse(res.body).items.map((i) => i.title);

    beforeAll(async () => {
      await prisma.jobMatch.deleteMany({ where: { userId: user.id } });
      await matcher.matchUser(user.id); // LLM mode 'score'
      // an unranked job (filtered out by role) and a second company
      const second = await seedCompany(app, user, { name: 'Secondco' });
      await addJobs(second.id, [['s1', 'Staff Engineer', 'Pune']]);
    });

    it('sorts by fit score desc with unranked last, then newest first', async () => {
      const res = await get(user).expect(200);
      const parsed = JobListResponseSchema.parse(res.body);
      expect(parsed.items.map((i) => i.title)).toEqual([
        'Senior Backend Engineer', // 92
        'Backend Engineer (Remote)', // 70
        'Junior Backend Engineer', // 41
        expect.any(String), // unranked: Marketing Manager / Berlin / Staff Engineer ...
        expect.any(String),
        expect.any(String),
        expect.any(String),
      ].slice(0, parsed.items.length));
      const scores = parsed.items.map((i) => i.fitScore);
      const firstNull = scores.indexOf(null);
      expect(firstNull).toBe(3);
      expect(scores.slice(firstNull).every((s) => s === null)).toBe(true);
      expect(parsed.total).toBe(parsed.items.length);
      expect(parsed.items[0]).toMatchObject({ companyName: 'Matchco', applicationStatus: 'UNAPPLIED', isActive: true, resumeVersionId: expect.anything() });
      // unranked ones are ordered newest first
      const unranked = parsed.items.slice(firstNull);
      const times = unranked.map((i) => Date.parse(i.firstSeenAt));
      expect([...times].sort((a, b) => b - a)).toEqual(times);
    });

    it('filters by companyId and minFitScore', async () => {
      expect(titles(await get(user, `?companyId=${companyId}&minFitScore=70`).expect(200))).toEqual(['Senior Backend Engineer', 'Backend Engineer (Remote)']);
      const second = await prisma.company.findFirstOrThrow({ where: { name: 'Secondco', targetedBy: { some: { userId: user.id } } } });
      expect(titles(await get(user, `?companyId=${second.id}`).expect(200))).toEqual(['Staff Engineer']);
      expect(titles(await get(user, `?minFitScore=100`).expect(200))).toEqual([]);
    });

    it('activeOnly defaults to true; activeOnly=false includes deactivated jobs', async () => {
      expect(titles(await get(user).expect(200))).not.toContain('Backend Engineer Retired');
      const all = JobListResponseSchema.parse((await get(user, '?activeOnly=false').expect(200)).body);
      const retired = all.items.find((i) => i.title === 'Backend Engineer Retired');
      expect(retired).toMatchObject({ isActive: false, fitScore: null });
    });

    it('filters by application status (furthest stage wins)', async () => {
      const list = JobListResponseSchema.parse((await get(user, `?companyId=${companyId}`).expect(200)).body);
      const senior = list.items.find((i) => i.title === 'Senior Backend Engineer')!;
      const junior = list.items.find((i) => i.title === 'Junior Backend Engineer')!;
      await prisma.application.createMany({
        data: [
          { jobId: senior.id, userId: user.id, status: 'OPENED', resumeVersion: 'new' },
          { jobId: senior.id, userId: user.id, status: 'SUBMITTED', resumeVersion: 'new' },
          { jobId: junior.id, userId: user.id, status: 'OPENED', resumeVersion: 'new' },
        ],
      });
      expect(titles(await get(user, '?status=SUBMITTED').expect(200))).toEqual(['Senior Backend Engineer']);
      expect(titles(await get(user, '?status=OPENED').expect(200))).toEqual(['Junior Backend Engineer']);
      expect(titles(await get(user, '?status=PREFILLED').expect(200))).toEqual([]);
      const unapplied = titles(await get(user, '?status=UNAPPLIED').expect(200));
      expect(unapplied).not.toContain('Senior Backend Engineer');
      expect(unapplied).not.toContain('Junior Backend Engineer');
      expect(unapplied).toContain('Backend Engineer (Remote)');
      const item = JobListResponseSchema.parse((await get(user, `?companyId=${companyId}`).expect(200)).body).items.find((i) => i.id === senior.id);
      expect(item?.applicationStatus).toBe('SUBMITTED');
    });

    it('paginates with limit/offset and reports the total', async () => {
      const page1 = JobListResponseSchema.parse((await get(user, '?limit=2&offset=0').expect(200)).body);
      const page2 = JobListResponseSchema.parse((await get(user, '?limit=2&offset=2').expect(200)).body);
      expect(page1.items).toHaveLength(2);
      expect(page2.total).toBe(page1.total);
      expect(page1.items.map((i) => i.id)).not.toEqual(page2.items.map((i) => i.id));
      expect(page1.items.map((i) => i.title)).toEqual(['Senior Backend Engineer', 'Backend Engineer (Remote)']);
    });

    it('only shows jobs of companies the caller targets, and never other users\' scores', async () => {
      expect(JobListResponseSchema.parse((await get(other).expect(200)).body)).toMatchObject({ items: [], total: 0 });
      await prisma.userTargetCompany.create({ data: { userId: other.id, companyId } });
      const seen = JobListResponseSchema.parse((await get(other, `?companyId=${companyId}`).expect(200)).body);
      expect(seen.items.length).toBeGreaterThan(0);
      expect(seen.items.every((i) => i.fitScore === null && i.applicationStatus === 'UNAPPLIED')).toBe(true);
      await prisma.userTargetCompany.delete({ where: { userId_companyId: { userId: other.id, companyId } } });
    });

    it('validates the query string', async () => {
      await get(user, '?minFitScore=101').expect(400);
      await get(user, '?minFitScore=abc').expect(400);
      await get(user, '?status=NOPE').expect(400);
      await get(user, '?limit=0').expect(400);
      await get(user, '?limit=201').expect(400);
      await get(user, '?offset=-1').expect(400);
      const { default: request } = await import('supertest');
      await request(app.getHttpServer()).get('/jobs').expect(401);
    });
  });
});

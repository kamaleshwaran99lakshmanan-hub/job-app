import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { INestApplication } from '@nestjs/common';
import {
  CompanyItemSchema,
  CompanyListResponseSchema,
  ScrapeTriggerResponseSchema,
  UnlinkCompanyResponseSchema,
} from '@job-assistant/shared';
import { ATS_FEED_CLIENTS } from '../src/jobs/ats-feed.client';
import { JobScrapeService } from '../src/jobs/job-scrape.service';
import { QueueService } from '../src/queue/queue.service';
import { PrismaService } from '../src/prisma/prisma.service';
import {
  COMPANY_DOMAIN, FakeAtsFeedClient, FakeLlmClient, FakeQueueService, asUser, cleanupSince, createTestApp, createUser, feedJob, seedCompany,
  type TestUser,
} from './helpers';

const startedAt = new Date(Date.now() - 2000);

describe('Companies (global rows, per-user links)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let queue: FakeQueueService;
  let alice: TestUser;
  let bob: TestUser;

  beforeAll(async () => {
    queue = new FakeQueueService();
    app = await createTestApp(new FakeLlmClient(), undefined, { queue: queue as unknown as QueueService });
    prisma = app.get(PrismaService);
    [alice, bob] = await Promise.all([createUser(app, 'alice'), createUser(app, 'bob')]);
  });
  afterAll(async () => {
    await cleanupSince(prisma, startedAt);
    await app.close();
  });

  const domain = COMPANY_DOMAIN('dedupe');

  it('requires authentication', async () => {
    const { default: request } = await import('supertest');
    await request(app.getHttpServer()).get('/companies').expect(401);
    await request(app.getHttpServer()).post('/companies').send({}).expect(401);
  });

  it('adds a company, normalizing the domain to a lowercase eTLD+1, and audits it', async () => {
    const res = await asUser(app, alice)
      .post('/companies')
      .send({ name: 'Acme Robotics', officialDomain: `https://Careers.${domain.toUpperCase()}/jobs`, atsType: 'GREENHOUSE', atsBoardSlug: 'acme' })
      .expect(201);
    const item = CompanyItemSchema.parse(res.body);
    expect(item).toMatchObject({ name: 'Acme Robotics', officialDomain: domain, atsType: 'GREENHOUSE', atsBoardSlug: 'acme', activeJobCount: 0, lastScrapedAt: null });
    const audit = await prisma.auditLog.findMany({ where: { userId: alice.id, action: 'COMPANY_ADDED' } });
    expect(audit).toHaveLength(1);
    expect(audit[0]?.target).toBe(item.id);
  });

  it('is idempotent for the same user (200, one link, one audit row)', async () => {
    const res = await asUser(app, alice)
      .post('/companies')
      .send({ name: 'Acme Robotics', officialDomain: domain, atsType: 'GREENHOUSE', atsBoardSlug: 'acme' })
      .expect(200);
    expect(await prisma.userTargetCompany.count({ where: { userId: alice.id, companyId: res.body.id } })).toBe(1);
    expect(await prisma.auditLog.count({ where: { userId: alice.id, action: 'COMPANY_ADDED' } })).toBe(1);
  });

  it('dedupes across users: one global row, never overwritten by the second user', async () => {
    const res = await asUser(app, bob)
      .post('/companies')
      .send({ name: 'Totally Different Name', officialDomain: `www.${domain}`, atsType: 'LEVER', atsBoardSlug: 'other', careersUrl: 'https://careers.example.com' })
      .expect(201);
    expect(await prisma.company.count({ where: { officialDomain: domain } })).toBe(1);
    // existing values win; only empty fields (careersUrl) are filled in
    expect(res.body).toMatchObject({ name: 'Acme Robotics', atsType: 'GREENHOUSE', atsBoardSlug: 'acme', careersUrl: 'https://careers.example.com' });
    expect(await prisma.userTargetCompany.count({ where: { company: { officialDomain: domain } } })).toBe(2);
  });

  it('lists only the caller\'s companies, with active job counts', async () => {
    const mine = await seedCompany(app, alice, { name: 'Only Alice' });
    await prisma.job.createMany({
      data: [
        { companyId: mine.id, externalId: '1', title: 'A', location: '', url: 'https://x.example/1', description: '', isActive: true },
        { companyId: mine.id, externalId: '2', title: 'B', location: '', url: 'https://x.example/2', description: '', isActive: false },
      ],
    });
    const a = CompanyListResponseSchema.parse((await asUser(app, alice).get('/companies').expect(200)).body);
    const b = CompanyListResponseSchema.parse((await asUser(app, bob).get('/companies').expect(200)).body);
    expect(a.items.map((i) => i.name).sort()).toEqual(['Acme Robotics', 'Only Alice']);
    expect(a.items.find((i) => i.name === 'Only Alice')?.activeJobCount).toBe(1);
    expect(b.items.map((i) => i.name)).toEqual(['Acme Robotics']);
  });

  it('unlinking removes only the caller\'s link and matches; the global company and the other user stay', async () => {
    const shared = await prisma.company.findUniqueOrThrow({ where: { officialDomain: domain } });
    const job = await prisma.job.create({
      data: { companyId: shared.id, externalId: 'j1', title: 'Backend Engineer', location: '', url: 'https://x.example/j1', description: '' },
    });
    await prisma.jobMatch.createMany({ data: [{ userId: alice.id, jobId: job.id, fitScore: 80, reason: 'r' }, { userId: bob.id, jobId: job.id, fitScore: 70, reason: 'r' }] });

    const res = await asUser(app, alice).delete(`/companies/${shared.id}`).expect(200);
    expect(UnlinkCompanyResponseSchema.parse(res.body)).toEqual({ unlinked: true, companyId: shared.id });

    expect(await prisma.company.count({ where: { id: shared.id } })).toBe(1);
    expect(await prisma.userTargetCompany.count({ where: { userId: alice.id, companyId: shared.id } })).toBe(0);
    expect(await prisma.userTargetCompany.count({ where: { userId: bob.id, companyId: shared.id } })).toBe(1);
    expect(await prisma.jobMatch.count({ where: { userId: alice.id, jobId: job.id } })).toBe(0);
    expect(await prisma.jobMatch.count({ where: { userId: bob.id, jobId: job.id } })).toBe(1);
    expect(await prisma.auditLog.count({ where: { userId: alice.id, action: 'COMPANY_REMOVED' } })).toBe(1);

    await asUser(app, alice).delete(`/companies/${shared.id}`).expect(404); // no longer linked
    const left = CompanyListResponseSchema.parse((await asUser(app, bob).get('/companies').expect(200)).body);
    expect(left.items.map((i) => i.id)).toContain(shared.id);
  });

  it.each([
    ['not a domain', 'not a domain'],
    ['an IP address', '192.168.1.10'],
    ['a free-mail provider', 'gmail.com'],
    ['a job-board platform', 'https://boards.greenhouse.io/acme'],
    ['a bare TLD', 'com'],
  ])('rejects %s as an official domain', async (_label, officialDomain) => {
    await asUser(app, alice).post('/companies').send({ name: 'X', officialDomain, atsType: 'UNKNOWN' }).expect(400);
  });

  it('rejects invalid bodies and unsafe board slugs', async () => {
    const c = asUser(app, alice);
    await c.post('/companies').send({ officialDomain: COMPANY_DOMAIN(), atsType: 'UNKNOWN' }).expect(400);
    await c.post('/companies').send({ name: 'X', officialDomain: COMPANY_DOMAIN(), atsType: 'NOPE' }).expect(400);
    await c.post('/companies').send({ name: 'X', officialDomain: COMPANY_DOMAIN(), atsType: 'GREENHOUSE', atsBoardSlug: '../etc/passwd' }).expect(400);
    await c.post('/companies').send({ name: 'X', officialDomain: COMPANY_DOMAIN(), atsType: 'GREENHOUSE', atsBoardSlug: 'a b' }).expect(400);
  });

  it('POST /companies/:id/scrape returns 202, collapses duplicates and 404s for companies the user does not target', async () => {
    const c = await seedCompany(app, alice, { name: 'Scrapable' });
    const first = await asUser(app, alice).post(`/companies/${c.id}/scrape`).expect(202);
    expect(ScrapeTriggerResponseSchema.parse(first.body).status).toBe('queued');
    const second = await asUser(app, alice).post(`/companies/${c.id}/scrape`).expect(202);
    expect(second.body).toMatchObject({ status: 'already_queued', jobId: null });
    expect(queue.sent.filter((s) => s.queue === 'job-scrape' && (s.data as { companyId: string }).companyId === c.id)).toHaveLength(2);
    await asUser(app, bob).post(`/companies/${c.id}/scrape`).expect(404);
    await asUser(app, alice).post('/companies/does-not-exist/scrape').expect(404);
  });
});

describe('job-scrape: upsert, deactivation and failure handling', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let queue: FakeQueueService;
  let scraper: JobScrapeService;
  let greenhouse: FakeAtsFeedClient;
  let lever: FakeAtsFeedClient;
  let user: TestUser;

  beforeAll(async () => {
    queue = new FakeQueueService();
    greenhouse = new FakeAtsFeedClient('GREENHOUSE');
    lever = new FakeAtsFeedClient('LEVER');
    app = await createTestApp(new FakeLlmClient(), undefined, { queue: queue as unknown as QueueService, atsClients: [greenhouse, lever] });
    expect(app.get(ATS_FEED_CLIENTS)).toHaveLength(2);
    prisma = app.get(PrismaService);
    scraper = app.get(JobScrapeService);
    user = await createUser(app, 'scraper');
  });
  afterAll(async () => {
    await cleanupSince(prisma, startedAt);
    await app.close();
  });

  const jobsOf = (companyId: string) => prisma.job.findMany({ where: { companyId }, orderBy: { externalId: 'asc' } });

  it('creates jobs, then re-scraping the same feed is idempotent (0 duplicates, last_seen_at moves)', async () => {
    const company = await seedCompany(app, user, { slug: 'acme' });
    greenhouse.jobs = [feedJob('1', 'Backend Engineer'), feedJob('2', 'Frontend Engineer')];
    const first = await scraper.scrapeCompany(company.id);
    expect(first).toMatchObject({ status: 'completed', fetched: 2, created: 2, updated: 0, deactivated: 0, matchesQueued: 1 });
    const before = await jobsOf(company.id);
    expect(before).toHaveLength(2);
    expect(before.every((j) => j.isActive)).toBe(true);
    expect((await prisma.company.findUniqueOrThrow({ where: { id: company.id } })).lastScrapedAt).not.toBeNull();

    await new Promise((r) => setTimeout(r, 15));
    const sentBefore = queue.sent.length;
    const second = await scraper.scrapeCompany(company.id);
    expect(second).toMatchObject({ status: 'completed', created: 0, updated: 0, unchanged: 2, deactivated: 0, matchesQueued: 0 });
    const after = await jobsOf(company.id);
    expect(after).toHaveLength(2);
    expect(after.map((j) => j.id)).toEqual(before.map((j) => j.id));
    expect(after[0]!.lastSeenAt.getTime()).toBeGreaterThan(before[0]!.lastSeenAt.getTime());
    expect(after[0]!.firstSeenAt.getTime()).toBe(before[0]!.firstSeenAt.getTime());
    expect(queue.sent.length).toBe(sentBefore); // nothing changed, so no match jobs
  });

  it('updates changed fields, drops stale matches and queues one match job per targeting user', async () => {
    const company = await seedCompany(app, user, { slug: 'acme2' });
    greenhouse.jobs = [feedJob('1', 'Backend Engineer')];
    await scraper.scrapeCompany(company.id);
    const [job] = await jobsOf(company.id);
    await prisma.jobMatch.create({ data: { userId: user.id, jobId: job!.id, fitScore: 90, reason: 'old' } });

    greenhouse.jobs = [feedJob('1', 'Senior Backend Engineer', { location: 'Pune', description: 'new text' })];
    const out = await scraper.scrapeCompany(company.id);
    expect(out).toMatchObject({ status: 'completed', updated: 1, created: 0, matchesQueued: 1 });
    const row = await prisma.job.findUniqueOrThrow({ where: { id: job!.id } });
    expect(row).toMatchObject({ title: 'Senior Backend Engineer', location: 'Pune', description: 'new text', isActive: true });
    expect(await prisma.jobMatch.count({ where: { jobId: job!.id } })).toBe(0);
    expect(queue.sent.filter((s) => s.queue === 'match').at(-1)).toMatchObject({ data: { userId: user.id }, options: { singletonKey: `match:${user.id}` } });
  });

  it('deactivates jobs absent from a successful fetch and reactivates them when they return', async () => {
    const company = await seedCompany(app, user, { slug: 'acme3' });
    greenhouse.jobs = [feedJob('1', 'A role'), feedJob('2', 'B role')];
    await scraper.scrapeCompany(company.id);
    greenhouse.jobs = [feedJob('2', 'B role')];
    expect(await scraper.scrapeCompany(company.id)).toMatchObject({ status: 'completed', deactivated: 1 });
    expect((await jobsOf(company.id)).map((j) => [j.externalId, j.isActive])).toEqual([['1', false], ['2', true]]);

    greenhouse.jobs = [feedJob('1', 'A role'), feedJob('2', 'B role')];
    expect(await scraper.scrapeCompany(company.id)).toMatchObject({ status: 'completed', reactivated: 1, deactivated: 0 });
    expect((await jobsOf(company.id)).every((j) => j.isActive)).toBe(true);
  });

  it('an empty but successful feed deactivates everything', async () => {
    const company = await seedCompany(app, user, { slug: 'acme4' });
    greenhouse.jobs = [feedJob('1', 'A role')];
    await scraper.scrapeCompany(company.id);
    greenhouse.jobs = [];
    expect(await scraper.scrapeCompany(company.id)).toMatchObject({ status: 'completed', deactivated: 1 });
  });

  it('does NOT deactivate anything (or touch last_scraped_at) when the fetch fails', async () => {
    const company = await seedCompany(app, user, { slug: 'acme5' });
    greenhouse.jobs = [feedJob('1', 'A role'), feedJob('2', 'B role')];
    await scraper.scrapeCompany(company.id);
    const stamp = (await prisma.company.findUniqueOrThrow({ where: { id: company.id } })).lastScrapedAt;

    greenhouse.error = new Error('HTTP 503');
    try {
      expect(await scraper.scrapeCompany(company.id)).toEqual({ status: 'failed', error: 'HTTP 503' });
    } finally {
      greenhouse.error = null;
    }
    expect((await jobsOf(company.id)).every((j) => j.isActive)).toBe(true);
    expect((await prisma.company.findUniqueOrThrow({ where: { id: company.id } })).lastScrapedAt).toEqual(stamp);
  });

  it('scrapes Lever companies with the Lever client and collapses repeated ids in a feed', async () => {
    const company = await seedCompany(app, user, { atsType: 'LEVER', slug: 'leverco' });
    lever.jobs = [feedJob('a', 'Data Engineer'), feedJob('a', 'Data Engineer v2')];
    expect(await scraper.scrapeCompany(company.id)).toMatchObject({ status: 'completed', created: 1 });
    expect(lever.calls).toContain('leverco');
    expect((await jobsOf(company.id)).map((j) => j.title)).toEqual(['Data Engineer v2']);
  });

  it('skips unknown companies, unsupported ATS and missing slugs without fetching', async () => {
    const callsBefore = greenhouse.calls.length + lever.calls.length;
    const unknownAts = await seedCompany(app, user, { atsType: 'UNKNOWN', slug: null });
    const noSlug = await seedCompany(app, user, { atsType: 'GREENHOUSE', slug: null });
    expect(await scraper.scrapeCompany('missing')).toEqual({ status: 'skipped', reason: 'company-not-found' });
    expect(await scraper.scrapeCompany(unknownAts.id)).toEqual({ status: 'skipped', reason: 'unsupported-ats' });
    expect(await scraper.scrapeCompany(noSlug.id)).toEqual({ status: 'skipped', reason: 'no-board-slug' });
    expect(greenhouse.calls.length + lever.calls.length).toBe(callsBefore);
  });

  it('coalesces concurrent scrapes of one company into a single fetch', async () => {
    const company = await seedCompany(app, user, { slug: 'acme6' });
    greenhouse.jobs = [feedJob('1', 'A role')];
    greenhouse.delayMs = 50;
    const before = greenhouse.calls.length;
    try {
      await Promise.all([scraper.scrapeCompany(company.id), scraper.scrapeCompany(company.id), scraper.scrapeCompany(company.id)]);
    } finally {
      greenhouse.delayMs = 0;
    }
    expect(greenhouse.calls.length - before).toBe(1);
    expect(await jobsOf(company.id)).toHaveLength(1);
  });

  it('sweep queues one scrape per targeted, readable company only', async () => {
    const fresh = new FakeQueueService();
    const sweeper = new JobScrapeService(prisma, fresh as unknown as QueueService, [greenhouse, lever]);
    const count = await sweeper.sweep();
    const queued = fresh.sent.filter((s) => s.queue === 'job-scrape').map((s) => (s.data as { companyId: string }).companyId);
    expect(queued).toHaveLength(count);
    expect(count).toBeGreaterThan(0);
    const unknown = await prisma.company.findMany({ where: { id: { in: queued }, atsType: 'UNKNOWN' } });
    expect(unknown).toHaveLength(0);
  });
});

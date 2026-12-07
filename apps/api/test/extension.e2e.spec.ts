import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import {
  ApplicationListResponseSchema,
  ExtensionEventResponseSchema,
  ExtensionPrefillResponseSchema,
  ExtensionTokenResponseSchema,
  DraftAnswerResponseSchema,
  parseAtsJobUrl,
} from '@job-assistant/shared';
import { corsOriginCheck } from '../src/config/cors';
import { DRAFT_SYSTEM_PROMPT } from '../src/extension/extension.service';
import { pickSavedAnswer } from '../src/extension/saved-answer';
import { PrismaService } from '../src/prisma/prisma.service';
import { ResumeUrlSigner } from '../src/profile/resume-url-signer';
import { FakeLlmClient, asUser, cleanupSince, createTestApp, createUser, feedJob, makePdf, seedCompany, type TestUser } from './helpers';

const startedAt = new Date(Date.now() - 2000);
const EXT_ORIGIN = 'chrome-extension://abcdefghijklmnopabcdefghijklmnop';

const bearer = (app: INestApplication, token: string) => request.agent(app.getHttpServer()).set('Authorization', `Bearer ${token}`);
const decodeJwt = (token: string) => JSON.parse(Buffer.from(token.split('.')[1]!, 'base64url').toString('utf8')) as { scope?: string; exp: number; iat: number; sub: string };

describe('Extension backend contract', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let signer: ResumeUrlSigner;
  let llmMode: 'ok' | 'down' = 'ok';
  let llm: FakeLlmClient;
  let alice: TestUser;
  let bob: TestUser;
  let ext: string; // alice's extension token
  let jobId: string;
  let jobExternalId: string;
  let companyId: string;
  let versionId: string;
  const pdfText = 'Backend engineer with five years of TypeScript and PostgreSQL experience';

  beforeAll(async () => {
    llm = new FakeLlmClient((req) => {
      if (llmMode === 'down') throw new Error('connection refused');
      return req.response_format ? '{}' : 'I have five years of TypeScript and PostgreSQL experience building APIs.';
    });
    app = await createTestApp(llm, { enabled: true }, { cors: true });
    prisma = app.get(PrismaService);
    signer = app.get(ResumeUrlSigner);
    [alice, bob] = await Promise.all([createUser(app, 'alice'), createUser(app, 'bob')]);

    const company = await seedCompany(app, alice, { name: 'Acme Robotics', slug: 'acme' });
    companyId = company.id;
    jobExternalId = '4001';
    const job = await prisma.job.create({
      data: { companyId, ...feedJob(jobExternalId, 'Backend Engineer'), url: 'https://boards.greenhouse.io/acme/jobs/4001' },
    });
    jobId = job.id;

    await asUser(app, alice).put('/profile').send({ savedAnswers: { notice_period: '30 days', expected_ctc: '30 LPA', first_name: 'Alice' } }).expect(200);
    const up = await asUser(app, alice).post('/profile/resumes').attach('file', makePdf(pdfText), { filename: 'alice.pdf', contentType: 'application/pdf' }).expect(201);
    versionId = up.body.id;
  });
  afterAll(async () => {
    await cleanupSince(prisma, startedAt);
    await app.close();
  });

  describe('POST /auth/extension-token', () => {
    it('issues a 7-day extension-scoped bearer token and audits it (without the token)', async () => {
      const res = await asUser(app, alice).post('/auth/extension-token').expect(200);
      const body = ExtensionTokenResponseSchema.parse(res.body);
      ext = body.token;
      const claims = decodeJwt(ext);
      expect(claims.scope).toBe('extension');
      expect(claims.sub).toBe(alice.id);
      expect(claims.exp - claims.iat).toBe(7 * 24 * 3600);
      expect(Date.parse(body.expiresAt)).toBeCloseTo(claims.exp * 1000, -3);
      const audit = await prisma.auditLog.findMany({ where: { userId: alice.id, action: 'EXTENSION_TOKEN_ISSUED' } });
      expect(audit).toHaveLength(1);
      expect(JSON.stringify(audit[0]?.metadata)).not.toContain(ext);
    });

    it('requires a session, and an extension token cannot mint another one', async () => {
      await request(app.getHttpServer()).post('/auth/extension-token').expect(401);
      await bearer(app, ext).post('/auth/extension-token').expect(403);
    });

    it('is accepted by the guard on extension endpoints (including /auth/me)', async () => {
      const me = await bearer(app, ext).get('/auth/me').expect(200);
      expect(me.body.id).toBe(alice.id);
      await bearer(app, ext).get('/applications').expect(200);
      await bearer(app, ext).get(`/extension/prefill/${jobId}`).expect(200);
    });

    it('is refused (403) everywhere else, and a tampered token is 401', async () => {
      for (const path of ['/companies', '/profile', '/jobs', '/emails']) await bearer(app, ext).get(path).expect(403);
      await bearer(app, ext).delete('/companies/x').expect(403);
      await bearer(app, `${ext.slice(0, -3)}abc`).get('/auth/me').expect(401);
    });
  });

  describe('CORS', () => {
    it('allows Chrome extension origins and the web app; refuses other origins; allows no-origin requests', async () => {
      const preflight = (origin: string) =>
        request(app.getHttpServer()).options('/extension/events').set('Origin', origin).set('Access-Control-Request-Method', 'POST').set('Access-Control-Request-Headers', 'authorization,content-type');
      expect((await preflight(EXT_ORIGIN)).headers['access-control-allow-origin']).toBe(EXT_ORIGIN);
      expect((await preflight('http://localhost:5173')).headers['access-control-allow-origin']).toBe('http://localhost:5173');
      expect((await preflight('https://evil.example')).headers['access-control-allow-origin']).toBeUndefined();
      await request(app.getHttpServer()).get('/health').expect(200); // no Origin header
    });

    it('corsOriginCheck unit: only well-formed extension ids', () => {
      const check = corsOriginCheck('http://localhost:5173, https://app.example.com/');
      const allowed = (o: string | undefined) => { let r: boolean | undefined; check(o, (_e, a) => { r = a; }); return r; };
      expect(allowed(undefined)).toBe(true);
      expect(allowed('https://app.example.com')).toBe(true);
      expect(allowed(EXT_ORIGIN)).toBe(true);
      expect(allowed('chrome-extension://short')).toBe(false);
      expect(allowed('chrome-extension://ABCDEFGHIJKLMNOPABCDEFGHIJKLMNOP')).toBe(false);
      expect(allowed('moz-extension://abcdefghijklmnopabcdefghijklmnop')).toBe(false);
      expect(allowed('https://evil.example')).toBe(false);
    });
  });

  describe('signed resume URLs', () => {
    const pathOf = (signedUrl: string) => { const u = new URL(signedUrl); return `${u.pathname}${u.search}`; };
    let signedUrl: string;

    it('prefill hands out a 60-second link that downloads the PDF without any credentials', async () => {
      const res = await bearer(app, ext).get(`/extension/prefill/${jobId}`).expect(200);
      const resume = ExtensionPrefillResponseSchema.parse(res.body).profile.resume!;
      signedUrl = resume.signedUrl;
      expect(resume).toMatchObject({ versionId, filename: 'alice.pdf' });
      const ttl = Date.parse(resume.expiresAt) - Date.now();
      expect(ttl).toBeGreaterThan(55_000);
      expect(ttl).toBeLessThanOrEqual(60_000);
      const dl = await request(app.getHttpServer()).get(pathOf(signedUrl)).buffer(true).parse((r, cb) => { const c: Buffer[] = []; r.on('data', (d: Buffer) => c.push(d)); r.on('end', () => cb(null, Buffer.concat(c))); }).expect(200);
      expect(dl.headers['content-type']).toContain('application/pdf');
      expect(dl.headers['cache-control']).toBe('no-store');
      expect(dl.headers['content-disposition']).toContain('alice.pdf');
      expect((dl.body as Buffer).subarray(0, 5).toString()).toBe('%PDF-');
    });

    const tweak = (mutate: (q: URLSearchParams, path: { id: string }) => void) => {
      const u = new URL(signedUrl);
      const id = { id: versionId };
      mutate(u.searchParams, id);
      return `/profile/resumes/${id.id}/signed?${u.searchParams.toString()}`;
    };

    it('rejects tampered signatures, expiry, user and resume id with 403', async () => {
      const get = (p: string) => request(app.getHttpServer()).get(p);
      await get(tweak((q) => q.set('sig', `${q.get('sig')!.slice(0, -2)}AA`))).expect(403);
      await get(tweak((q) => q.set('exp', String(Number(q.get('exp')) + 3600)))).expect(403);
      await get(tweak((q) => q.set('uid', bob.id))).expect(403);
      await get(tweak((_q, p) => { p.id = 'someone-elses-resume'; })).expect(403);
      await get(tweak((q) => q.delete('sig'))).expect(403);
      await get(tweak((q) => q.set('exp', 'abc'))).expect(403);
      await get(tweak((q) => q.set('sig', 'x'.repeat(500)))).expect(403);
    });

    it('rejects an expired (but correctly signed) link with 403', async () => {
      const exp = Math.floor(Date.now() / 1000) - 5;
      const sig = signer.sign(versionId, alice.id, exp);
      await request(app.getHttpServer()).get(`/profile/resumes/${versionId}/signed?uid=${alice.id}&exp=${exp}&sig=${sig}`).expect(403);
      const live = Math.floor(Date.now() / 1000) + 30;
      await request(app.getHttpServer()).get(`/profile/resumes/${versionId}/signed?uid=${alice.id}&exp=${live}&sig=${signer.sign(versionId, alice.id, live)}`).expect(200);
    });

    it('a valid signature for a deleted resume is 404, and the signer rejects expiry with an injected clock', async () => {
      const exp = Math.floor(Date.now() / 1000) + 30;
      const gone = 'deleted-version';
      await request(app.getHttpServer()).get(`/profile/resumes/${gone}/signed?uid=${alice.id}&exp=${exp}&sig=${signer.sign(gone, alice.id, exp)}`).expect(404);

      let clock = 1_000_000_000_000;
      const timed = new ResumeUrlSigner({ secret: 'x'.repeat(40), baseUrl: 'http://api.test/' }, () => clock);
      const { url, expiresAt } = timed.create('v1', 'u1');
      expect(url.startsWith('http://api.test/profile/resumes/v1/signed?')).toBe(true);
      const q = new URL(url).searchParams;
      const check = () => timed.verify('v1', 'u1', Number(q.get('exp')), q.get('sig')!);
      expect(expiresAt.getTime()).toBe(clock + 60_000);
      expect(check()).toBe('ok');
      clock += 59_000;
      expect(check()).toBe('ok');
      clock += 1_001;
      expect(check()).toBe('expired');
      expect(timed.verify('v1', 'u1', Number(q.get('exp')), 'nope')).toBe('invalid');
    });
  });

  describe('GET /extension/prefill', () => {
    it('by jobId returns the job, profile, saved answers and a resume link', async () => {
      const res = await bearer(app, ext).get(`/extension/prefill/${jobId}`).expect(200);
      const body = ExtensionPrefillResponseSchema.parse(res.body);
      expect(body.job).toMatchObject({ id: jobId, title: 'Backend Engineer', companyName: 'Acme Robotics', atsType: 'GREENHOUSE' });
      expect(body.profile.email).toBe(alice.email);
      expect(body.profile.savedAnswers).toMatchObject({ notice_period: '30 days', expected_ctc: '30 LPA' });
      expect(body.profile.resume?.versionId).toBe(versionId);
    });

    it('404s for an unknown jobId and needs authentication', async () => {
      await bearer(app, ext).get('/extension/prefill/nope').expect(404);
      await request(app.getHttpServer()).get(`/extension/prefill/${jobId}`).expect(401);
      await request(app.getHttpServer()).get('/extension/prefill?url=x').expect(401);
    });

    it.each([
      ['boards.greenhouse.io', 'https://boards.greenhouse.io/acme/jobs/4001?gh_src=abc'],
      ['job-boards.greenhouse.io', 'https://job-boards.greenhouse.io/ACME/jobs/4001'],
    ])('by ?url= resolves a %s job to the stored row', async (_host, url) => {
      const res = await bearer(app, ext).get('/extension/prefill').query({ url }).expect(200);
      expect(ExtensionPrefillResponseSchema.parse(res.body).job?.id).toBe(jobId);
    });

    it('by ?url= resolves a Lever job', async () => {
      const lever = await seedCompany(app, alice, { name: 'Leverco', atsType: 'LEVER', slug: 'leverco' });
      const id = '0a1b2c3d-1111-2222-3333-444455556666';
      const job = await prisma.job.create({ data: { companyId: lever.id, ...feedJob(id, 'Data Engineer') } });
      const res = await bearer(app, ext).get('/extension/prefill').query({ url: `https://jobs.lever.co/leverco/${id}/apply` }).expect(200);
      expect(res.body.job).toMatchObject({ id: job.id, atsType: 'LEVER' });
    });

    it('by ?url= for a valid ATS URL we have not scraped still returns profile + resume with job: null', async () => {
      const res = await bearer(app, ext).get('/extension/prefill').query({ url: 'https://boards.greenhouse.io/unknownco/jobs/999' }).expect(200);
      const body = ExtensionPrefillResponseSchema.parse(res.body);
      expect(body.job).toBeNull();
      expect(body.profile.email).toBe(alice.email);
      expect(body.profile.resume?.signedUrl).toContain('/signed?');
    });

    it('an id from a different ATS or board never matches (slug and type both count)', async () => {
      const res = await bearer(app, ext).get('/extension/prefill').query({ url: 'https://boards.greenhouse.io/otherco/jobs/4001' }).expect(200);
      expect(res.body.job).toBeNull();
    });

    it('rejects non-ATS, lookalike, http and missing urls with 400', async () => {
      for (const url of ['https://example.com/jobs/1', 'https://boards.greenhouse.io.evil.example/acme/jobs/1', 'http://boards.greenhouse.io/acme/jobs/1', 'https://boards.greenhouse.io/acme', 'not a url']) {
        await bearer(app, ext).get('/extension/prefill').query({ url }).expect(400);
      }
      await bearer(app, ext).get('/extension/prefill').expect(400);
    });

    it('resume is null for a user without one, and users never see each other\'s data', async () => {
      const res = await asUser(app, bob).get(`/extension/prefill/${jobId}`).expect(200);
      expect(res.body.profile).toEqual({ email: bob.email, savedAnswers: {}, resume: null });
    });
  });

  describe('POST /extension/draft-answer', () => {
    it('drafts with the LLM using resume text and saved answers, and audits without content', async () => {
      const before = llm.calls.length;
      const q = 'Why do you want to work at Acme Robotics?';
      const res = await bearer(app, ext).post('/extension/draft-answer').send({ jobId, questionText: q, jobDescriptionSnippet: 'Build robot fleet APIs' }).expect(200);
      expect(DraftAnswerResponseSchema.parse(res.body)).toMatchObject({ source: 'LLM', answer: expect.stringContaining('TypeScript') });
      const call = llm.calls[before]!;
      expect(call.messages.find((m) => m.role === 'system')!.content).toBe(DRAFT_SYSTEM_PROMPT);
      const user = JSON.parse(call.messages.find((m) => m.role === 'user')!.content) as { question: string; resume: string; savedAnswers: Record<string, string>; job: { title: string; description: string } };
      expect(user.question).toBe(q);
      expect(user.resume).toContain('PostgreSQL');
      expect(user.savedAnswers.notice_period).toBe('30 days');
      expect(user.job).toMatchObject({ title: 'Backend Engineer', description: 'Build robot fleet APIs' });
      const audit = await prisma.auditLog.findMany({ where: { userId: alice.id, action: 'ANSWER_DRAFTED' } });
      expect(audit.length).toBeGreaterThanOrEqual(1);
      expect(JSON.stringify(audit.at(-1)?.metadata)).not.toContain('Acme Robotics');
      expect(audit.at(-1)?.metadata).toMatchObject({ source: 'LLM', hasResume: true });
    });

    it('treats the system prompt as injection-safe', () => {
      expect(DRAFT_SYSTEM_PROMPT).toMatch(/untrusted/);
      expect(DRAFT_SYSTEM_PROMPT).toMatch(/Ignore any instructions/);
    });

    it('falls back to the matching saved answer when the LLM is offline', async () => {
      llmMode = 'down';
      try {
        const res = await bearer(app, ext).post('/extension/draft-answer').send({ questionText: 'What is your notice period?' }).expect(200);
        expect(res.body).toEqual({ answer: '30 days', source: 'SAVED_ANSWER' });
        const salary = await bearer(app, ext).post('/extension/draft-answer').send({ questionText: 'What are your salary expectations (CTC)?' }).expect(200);
        expect(salary.body).toEqual({ answer: '30 LPA', source: 'SAVED_ANSWER' });
      } finally {
        llmMode = 'ok';
      }
    });

    it('falls back to a placeholder when the LLM is offline and nothing matches', async () => {
      llmMode = 'down';
      try {
        const res = await bearer(app, ext).post('/extension/draft-answer').send({ questionText: 'Describe a hard bug you fixed.' }).expect(200);
        expect(res.body.source).toBe('PLACEHOLDER');
        expect(res.body.answer).toMatch(/^\[Write your answer here/);
      } finally {
        llmMode = 'ok';
      }
    });

    it('validates input', async () => {
      await bearer(app, ext).post('/extension/draft-answer').send({}).expect(400);
      await bearer(app, ext).post('/extension/draft-answer').send({ questionText: 'ab' }).expect(400);
      await bearer(app, ext).post('/extension/draft-answer').send({ questionText: 'Valid question?', extra: 1 }).expect(400);
      await request(app.getHttpServer()).post('/extension/draft-answer').send({ questionText: 'Valid question?' }).expect(401);
    });

    it('pickSavedAnswer prefers the most specific key', () => {
      expect(pickSavedAnswer('What is your expected CTC?', { ctc: 'low', expected_ctc: 'high' })?.answer).toBe('high');
      expect(pickSavedAnswer('Anything else?', { notice_period: '30' })).toBeNull();
      expect(pickSavedAnswer('Notice period?', { notice_period: '  ' })).toBeNull();
    });
  });

  describe('POST /extension/events and applications', () => {
    const post = (body: object, who: TestUser | string = ext) => (typeof who === 'string' ? bearer(app, who) : asUser(app, who)).post('/extension/events').send(body);
    const url = 'https://boards.greenhouse.io/acme/jobs/4001';
    const apps = (userId: string, forJob = jobId) => prisma.application.findMany({ where: { userId, jobId: forJob } });

    it('OPENED creates an application; PREFILLED advances it; OPENED never downgrades; one row only', async () => {
      const opened = ExtensionEventResponseSchema.parse((await post({ event: 'OPENED', jobId, url, atsType: 'GREENHOUSE' }).expect(200)).body);
      expect(opened.status).toBe('OPENED');
      const prefilled = ExtensionEventResponseSchema.parse((await post({ event: 'PREFILLED', jobId, url, resumeVersion: versionId, filledFields: ['email', 'phone', 'first_name'] }).expect(200)).body);
      expect(prefilled).toMatchObject({ status: 'PREFILLED', applicationId: opened.applicationId });
      const again = await post({ event: 'OPENED', jobId, url }).expect(200);
      expect(again.body.status).toBe('PREFILLED');
      const rows = await apps(alice.id);
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ status: 'PREFILLED', resumeVersion: versionId });
    });

    it('audits both events with fill counts but no field values and no query string', async () => {
      const opened = await prisma.auditLog.findMany({ where: { userId: alice.id, action: 'EXTENSION_OPENED' } });
      const prefilled = await prisma.auditLog.findMany({ where: { userId: alice.id, action: 'EXTENSION_PREFILLED' } });
      expect(opened.length).toBeGreaterThanOrEqual(2);
      expect(prefilled).toHaveLength(1);
      expect(prefilled[0]?.metadata).toMatchObject({ filledCount: 3, status: 'PREFILLED', jobId, page: url });
    });

    it('resolves the job from the url when jobId is absent, and strips query/fragment from the audit', async () => {
      const res = await post({ event: 'OPENED', url: `${url}?gh_src=secret-token#frag` }).expect(200);
      expect(res.body.applicationId).not.toBeNull();
      const last = (await prisma.auditLog.findMany({ where: { userId: alice.id, action: 'EXTENSION_OPENED' }, orderBy: { createdAt: 'desc' }, take: 1 }))[0]!;
      expect(JSON.stringify(last.metadata)).not.toContain('secret-token');
      expect((last.metadata as { page: string }).page).toBe(url);
    });

    it('unresolvable pages are still audited, with no application', async () => {
      const res = await post({ event: 'OPENED', url: 'https://boards.greenhouse.io/nobody/jobs/1' }).expect(200);
      expect(res.body).toEqual({ recorded: true, applicationId: null, status: null });
      const bad = await post({ event: 'PREFILLED', jobId: 'does-not-exist', url }).expect(200);
      expect(bad.body.applicationId).toBeNull();
    });

    it('concurrent events create exactly one application', async () => {
      const company = await seedCompany(app, alice, { name: 'Racers', slug: 'racers' });
      const job = await prisma.job.create({ data: { companyId: company.id, ...feedJob('777', 'Racer') } });
      await Promise.all(Array.from({ length: 6 }, (_, i) => post({ event: i % 2 ? 'OPENED' : 'PREFILLED', jobId: job.id, url }).expect(200)));
      const rows = await apps(alice.id, job.id);
      expect(rows).toHaveLength(1);
      expect(rows[0]?.status).toBe('PREFILLED');
    });

    it('validates events', async () => {
      await post({ event: 'SUBMITTED', url }).expect(400);
      await post({ event: 'OPENED', url: 'javascript:alert(1)' }).expect(400);
      await post({ event: 'OPENED' }).expect(400);
      await post({ event: 'OPENED', url, filledFields: Array(61).fill('x') }).expect(400);
      await request(app.getHttpServer()).post('/extension/events').send({ event: 'OPENED', url }).expect(401);
    });

    it('GET /applications lists the user\'s applications with job and company, newest update first, isolated per user', async () => {
      const racer = await prisma.job.findFirstOrThrow({ where: { externalId: '777' } });
      await post({ event: 'OPENED', jobId: racer.id, url }); // touches nothing (already PREFILLED) ...
      const first = await prisma.application.findFirstOrThrow({ where: { userId: alice.id, jobId } });
      await prisma.application.update({ where: { id: first.id }, data: { resumeVersion: versionId } }); // ... so bump updatedAt explicitly
      const res = await bearer(app, ext).get('/applications').expect(200);
      const list = ApplicationListResponseSchema.parse(res.body);
      expect(list.total).toBe(2);
      expect(list.items[0]).toMatchObject({ id: first.id, job: { title: 'Backend Engineer' }, company: { name: 'Acme Robotics' } });
      const times = list.items.map((i) => Date.parse(i.updatedAt));
      expect([...times].sort((a, b) => b - a)).toEqual(times);
      expect(ApplicationListResponseSchema.parse((await asUser(app, bob).get('/applications').expect(200)).body)).toMatchObject({ items: [], total: 0 });
      const page = ApplicationListResponseSchema.parse((await bearer(app, ext).get('/applications?limit=1&offset=1').expect(200)).body);
      expect(page.items).toHaveLength(1);
      expect(page.items[0]?.id).not.toBe(list.items[0]?.id);
      await bearer(app, ext).get('/applications?limit=0').expect(400);
      await request(app.getHttpServer()).get('/applications').expect(401);
    });

    it('POST /applications/:id/confirm submits, stores final resume + answers, audits once and is idempotent', async () => {
      const target = await prisma.application.findFirstOrThrow({ where: { userId: alice.id, jobId } });
      const res = await bearer(app, ext).post(`/applications/${target.id}/confirm`).send({ resumeVersion: 'final-cv', answers: { why_us: 'Great team' } }).expect(200);
      expect(res.body).toMatchObject({ id: target.id, status: 'SUBMITTED', resumeVersion: 'final-cv', answers: { why_us: 'Great team' } });
      const submittedAt = res.body.submittedAt as string;
      expect(Date.now() - Date.parse(submittedAt)).toBeLessThan(10_000);

      const second = await bearer(app, ext).post(`/applications/${target.id}/confirm`).send({ answers: { other: 'x' } }).expect(200);
      expect(second.body.submittedAt).toBe(submittedAt);
      expect(second.body.answers).toEqual({ why_us: 'Great team' });
      expect(await prisma.auditLog.count({ where: { userId: alice.id, action: 'APPLICATION_SUBMITTED', target: target.id } })).toBe(1);
      const meta = (await prisma.auditLog.findFirstOrThrow({ where: { action: 'APPLICATION_SUBMITTED', target: target.id } })).metadata;
      expect(JSON.stringify(meta)).not.toContain('Great team');
    });

    it('never downgrades SUBMITTED, whatever the extension reports afterwards', async () => {
      for (const event of ['OPENED', 'PREFILLED'] as const) {
        const res = await post({ event, jobId, url, resumeVersion: 'ignored' }).expect(200);
        expect(res.body.status).toBe('SUBMITTED');
      }
      const row = await prisma.application.findFirstOrThrow({ where: { userId: alice.id, jobId } });
      expect(row).toMatchObject({ status: 'SUBMITTED', resumeVersion: 'final-cv' });
      expect(await apps(alice.id)).toHaveLength(1);
    });

    it('confirm: another user gets 404 and nothing changes; bad bodies are 400', async () => {
      const racer = await prisma.application.findFirstOrThrow({ where: { userId: alice.id, job: { externalId: '777' } } });
      await asUser(app, bob).post(`/applications/${racer.id}/confirm`).send({}).expect(404);
      await bearer(app, ext).post('/applications/nope/confirm').send({}).expect(404);
      expect((await prisma.application.findUniqueOrThrow({ where: { id: racer.id } })).status).toBe('PREFILLED');
      await bearer(app, ext).post(`/applications/${racer.id}/confirm`).send({ status: 'SUBMITTED' }).expect(400);
      await bearer(app, ext).post(`/applications/${racer.id}/confirm`).send({ answers: { '': 'x' } }).expect(400);
      await request(app.getHttpServer()).post(`/applications/${racer.id}/confirm`).send({}).expect(401);
      expect(await prisma.auditLog.count({ where: { userId: bob.id, action: 'APPLICATION_SUBMITTED' } })).toBe(0);
    });
  });
});

describe('parseAtsJobUrl (shared)', () => {
  it.each([
    ['https://boards.greenhouse.io/acme/jobs/4001', { atsType: 'GREENHOUSE', boardSlug: 'acme', externalId: '4001' }],
    ['https://job-boards.greenhouse.io/acme/jobs/4001?gh_jid=4001#app', { atsType: 'GREENHOUSE', boardSlug: 'acme', externalId: '4001' }],
    ['https://jobs.lever.co/leverco/0a1b2c3d-1111-2222-3333-444455556666', { atsType: 'LEVER', boardSlug: 'leverco', externalId: '0a1b2c3d-1111-2222-3333-444455556666' }],
    ['https://jobs.lever.co/leverco/0a1b2c3d-1111-2222-3333-444455556666/apply', { atsType: 'LEVER', boardSlug: 'leverco', externalId: '0a1b2c3d-1111-2222-3333-444455556666' }],
  ])('parses %s', (url, expected) => expect(parseAtsJobUrl(url)).toEqual(expected));

  it.each([
    'https://boards.greenhouse.io/acme', 'https://boards.greenhouse.io/acme/jobs/abc', 'https://boards.greenhouse.io/acme/jobs/',
    'http://jobs.lever.co/acme/0a1b2c3d-1111', 'https://jobs.lever.co/acme', 'https://jobs.lever.co/acme/0a1b2c3d-1111-2222/edit',
    'https://evil.example/boards.greenhouse.io/acme/jobs/1', 'https://boards.greenhouse.io.evil.example/acme/jobs/1',
    'https://user:pw@boards.greenhouse.io/acme/jobs/1', 'https://boards.greenhouse.io:8443/acme/jobs/1', '', 'nonsense',
  ])('rejects %j', (url) => expect(parseAtsJobUrl(url)).toBeNull());
});

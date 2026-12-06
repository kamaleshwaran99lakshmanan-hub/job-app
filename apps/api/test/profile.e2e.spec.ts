import { mkdtempSync } from 'node:fs';
import { access, readdir, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { INestApplication } from '@nestjs/common';
import { DeleteResumeResponseSchema, MAX_RESUME_VERSIONS, ProfileResponseSchema, ResumeVersionSchema } from '@job-assistant/shared';
import { LocalDiskResumeStorage } from '../src/profile/local-disk-resume.storage';
import { PrismaService } from '../src/prisma/prisma.service';
import type { QueueService } from '../src/queue/queue.service';
import { FakeLlmClient, FakeQueueService, asUser, cleanupSince, createTestApp, createUser, makePdf, type TestUser } from './helpers';

const startedAt = new Date(Date.now() - 2000);
const exists = (p: string) => access(p).then(() => true, () => false);

describe('Profile & resume storage', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let queue: FakeQueueService;
  let alice: TestUser;
  let bob: TestUser;
  const dir = mkdtempSync(path.join(os.tmpdir(), 'ja-profile-spec-'));

  beforeAll(async () => {
    queue = new FakeQueueService();
    app = await createTestApp(new FakeLlmClient(), undefined, {
      queue: queue as unknown as QueueService,
      resumeStorage: new LocalDiskResumeStorage(dir),
    });
    prisma = app.get(PrismaService);
    [alice, bob] = await Promise.all([createUser(app, 'alice'), createUser(app, 'bob')]);
  });
  afterAll(async () => {
    await cleanupSince(prisma, startedAt);
    await app.close();
    await rm(dir, { recursive: true, force: true });
  });

  const upload = (user: TestUser, data: Buffer, filename = 'cv.pdf', contentType = 'application/pdf', label?: string) => {
    const req = asUser(app, user).post('/profile/resumes').attach('file', data, { filename, contentType });
    return label ? req.field('label', label) : req;
  };

  it('requires authentication', async () => {
    const { default: request } = await import('supertest');
    await request(app.getHttpServer()).get('/profile').expect(401);
    await request(app.getHttpServer()).post('/profile/resumes').expect(401);
  });

  it('GET /profile creates an empty profile on first use', async () => {
    const res = await asUser(app, alice).get('/profile').expect(200);
    expect(ProfileResponseSchema.parse(res.body)).toEqual({ resumeVersions: [], savedAnswers: {}, targetRoles: [], locations: [] });
  });

  it('PUT /profile stores roles, locations and saved answers, and queues a forced re-match', async () => {
    const sent = queue.sent.length;
    const res = await asUser(app, alice)
      .put('/profile')
      .send({ targetRoles: ['Backend Engineer', 'backend engineer', ' Data Engineer '], locations: ['Bengaluru', 'Remote'], savedAnswers: { notice_period: '30 days' } })
      .expect(200);
    const profile = ProfileResponseSchema.parse(res.body);
    expect(profile.targetRoles).toEqual(['Backend Engineer', 'Data Engineer']); // deduped + trimmed
    expect(profile.locations).toEqual(['Bengaluru', 'Remote']);
    expect(profile.savedAnswers).toEqual({ notice_period: '30 days' });
    expect(queue.sent.slice(sent).some((s) => s.queue === 'match' && (s.data as { force?: boolean }).force === true)).toBe(true);
    expect(ProfileResponseSchema.parse((await asUser(app, alice).get('/profile').expect(200)).body)).toEqual(profile);
  });

  it('PUT /profile is a partial update and rejects bad input', async () => {
    const res = await asUser(app, alice).put('/profile').send({ locations: ['Pune'] }).expect(200);
    expect(res.body.targetRoles).toEqual(['Backend Engineer', 'Data Engineer']);
    expect(res.body.locations).toEqual(['Pune']);
    await asUser(app, alice).put('/profile').send({ targetRoles: 'nope' }).expect(400);
    await asUser(app, alice).put('/profile').send({ unknownField: 1 }).expect(400);
    await asUser(app, alice).put('/profile').send({ savedAnswers: { q: 'x'.repeat(4001) } }).expect(400);
  });

  let versionId: string;
  let storageKey: string;

  it('uploads a PDF: stores the binary, records metadata with a text preview and audits it', async () => {
    const res = await upload(alice, makePdf('Senior Backend Engineer with TypeScript and PostgreSQL'), 'Alice CV.pdf', 'application/pdf', 'Backend CV').expect(201);
    const version = ResumeVersionSchema.parse(res.body);
    versionId = version.id;
    storageKey = version.storageKey;
    expect(version).toMatchObject({ label: 'Backend CV', filename: 'Alice CV.pdf' });
    expect(version.textPreview).toContain('Backend Engineer');
    expect(version.storageKey).toBe(`${alice.id}/${version.id}.pdf`);
    expect(await exists(path.join(dir, storageKey))).toBe(true);

    const profile = ProfileResponseSchema.parse((await asUser(app, alice).get('/profile').expect(200)).body);
    expect(profile.resumeVersions.map((v) => v.id)).toEqual([versionId]);
    const audit = await prisma.auditLog.findMany({ where: { userId: alice.id, action: 'RESUME_UPLOADED' } });
    expect(audit).toHaveLength(1);
    expect(JSON.stringify(audit[0]?.metadata)).not.toContain('Alice CV');
    expect(JSON.stringify(audit[0]?.metadata)).not.toContain('Backend Engineer');
  });

  it('never exposes the long extracted text through the API', async () => {
    const res = await asUser(app, alice).get('/profile').expect(200);
    expect(JSON.stringify(res.body)).not.toContain('extractedText');
    const row = await prisma.profile.findUniqueOrThrow({ where: { userId: alice.id } });
    expect(JSON.stringify(row.resumeVersions)).toContain('extractedText'); // kept server-side for matching
  });

  it('rejects a non-PDF by magic bytes even when named .pdf with an application/pdf type', async () => {
    const before = await readdir(path.join(dir, alice.id));
    await upload(alice, Buffer.from('MZ\x90\x00this is an executable, not a pdf'), 'cv.pdf', 'application/pdf').expect(400);
    await upload(alice, Buffer.from('<html>%PDF-</html>'), 'cv.pdf', 'application/pdf').expect(400);
    expect(await readdir(path.join(dir, alice.id))).toEqual(before);
    expect(await prisma.auditLog.count({ where: { userId: alice.id, action: 'RESUME_UPLOADED' } })).toBe(1);
  });

  it('accepts a PDF that is mislabelled by name or type (content decides)', async () => {
    const res = await upload(alice, makePdf('Data Engineer'), 'resume.txt', 'text/plain').expect(201);
    await asUser(app, alice).delete(`/profile/resumes/${res.body.id}`).expect(200);
  });

  it('rejects files over 5 MB with 413 and requests without a file with 400', async () => {
    await upload(alice, Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.alloc(5 * 1024 * 1024)])).expect(413);
    await asUser(app, alice).post('/profile/resumes').field('label', 'x').expect(400);
  });

  it('keeps the upload when the PDF has no readable text (empty preview)', async () => {
    const res = await upload(alice, Buffer.from('%PDF-1.4\nnot really a document\n%%EOF'), 'scan.pdf').expect(201);
    expect(res.body.textPreview).toBe('');
    await asUser(app, alice).delete(`/profile/resumes/${res.body.id}`).expect(200);
  });

  it('caps the number of stored resumes at 5 (409)', async () => {
    const ids: string[] = [];
    for (let i = ids.length + 1; i < MAX_RESUME_VERSIONS; i++) ids.push((await upload(alice, makePdf(`cv ${i}`), `cv${i}.pdf`).expect(201)).body.id);
    await upload(alice, makePdf('one too many'), 'x.pdf').expect(409);
    expect(await readdir(path.join(dir, alice.id))).toHaveLength(MAX_RESUME_VERSIONS);
    for (const id of ids) await asUser(app, alice).delete(`/profile/resumes/${id}`).expect(200);
  });

  it('does not let another user delete or see the resume', async () => {
    await asUser(app, bob).delete(`/profile/resumes/${versionId}`).expect(404);
    expect((await asUser(app, bob).get('/profile').expect(200)).body.resumeVersions).toEqual([]);
    expect(await exists(path.join(dir, storageKey))).toBe(true);
  });

  it('delete removes the stored file and the metadata, audits it, and 404s on repeat', async () => {
    const res = await asUser(app, alice).delete(`/profile/resumes/${versionId}`).expect(200);
    expect(DeleteResumeResponseSchema.parse(res.body)).toEqual({ deleted: true, versionId });
    expect(await exists(path.join(dir, storageKey))).toBe(false);
    expect((await asUser(app, alice).get('/profile').expect(200)).body.resumeVersions).toEqual([]);
    expect(await prisma.auditLog.count({ where: { userId: alice.id, action: 'RESUME_DELETED' } })).toBeGreaterThanOrEqual(1);
    await asUser(app, alice).delete(`/profile/resumes/${versionId}`).expect(404);
  });

  it('strips path components from the original filename', async () => {
    const res = await upload(alice, makePdf('x'), '../../etc/passwd.pdf').expect(201);
    expect(res.body.filename).toBe('passwd.pdf');
    expect(res.body.storageKey).toBe(`${alice.id}/${res.body.id}.pdf`);
  });
});

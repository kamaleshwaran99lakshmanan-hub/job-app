import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { INestApplication } from '@nestjs/common';
import { EmailListResponseSchema, TriggerSyncResponseSchema } from '@job-assistant/shared';
import request from 'supertest';
import { PrismaService } from '../src/prisma/prisma.service';
import { FakeLlmClient, FakeQueueService, asUser, cleanupSince, connectGmail, createTestApp, createUser, type TestUser } from './helpers';

const startedAt = new Date(Date.now() - 2000);

const FIELDS = {
  senderEmail: 'a@b.example', senderDomain: 'b.example', replyToEmail: null, replyToDomain: null,
  subject: 's', urls: [], urlDomains: [], claimedCompany: null,
};

describe('GET /emails and POST /emails/sync', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let queue: FakeQueueService;
  let alice: TestUser;
  let bob: TestUser;

  async function seed(user: TestUser, over: { source?: 'GMAIL' | 'EML' | 'PASTE'; band?: 'LOW' | 'REVIEW' | 'HIGH'; score?: number; subject: string; receivedAt: Date; extra?: Record<string, unknown> }) {
    return prisma.email.create({
      data: {
        userId: user.id,
        source: over.source ?? 'PASTE',
        gmailMessageId: over.source === 'GMAIL' ? randomUUID() : null,
        contentHash: randomUUID().replace(/-/g, ''),
        sender: 'recruiter@b.example',
        subject: over.subject,
        parsedFields: { ...FIELDS, subject: over.subject, ...over.extra },
        receivedAt: over.receivedAt,
        riskReport: { create: { score: over.score ?? 10, band: over.band ?? 'LOW', signals: [], summary: 'x' } },
      },
    });
  }

  beforeAll(async () => {
    queue = new FakeQueueService();
    app = await createTestApp(new FakeLlmClient(), undefined, { queue: queue as never });
    prisma = app.get(PrismaService);
    [alice, bob] = await Promise.all([createUser(app, 'alice'), createUser(app, 'bob')]);
  });
  afterAll(async () => {
    await cleanupSince(prisma, startedAt);
    await app.close();
  });

  describe('GET /emails', () => {
    beforeAll(async () => {
      const day = 86_400_000;
      const now = Date.now();
      await seed(alice, { subject: 'oldest', source: 'PASTE', band: 'LOW', score: 5, receivedAt: new Date(now - 4 * day) });
      await seed(alice, { subject: 'middle', source: 'EML', band: 'REVIEW', score: 45, receivedAt: new Date(now - 2 * day) });
      await seed(alice, {
        subject: 'newest', source: 'GMAIL', band: 'HIGH', score: 90, receivedAt: new Date(now - day),
        extra: { claimedCompany: 'Globex', roleTitle: 'Backend Engineer', compensation: 'Rs 20 LPA' },
      });
      await seed(alice, { subject: 'gmail low', source: 'GMAIL', band: 'LOW', score: 3, receivedAt: new Date(now - 3 * day) });
      await seed(bob, { subject: 'bob secret', source: 'GMAIL', band: 'HIGH', score: 99, receivedAt: new Date(now) });
    });

    it('requires authentication', async () => {
      await request(app.getHttpServer()).get('/emails').expect(401);
    });

    it('lists only the caller\'s emails, newest receivedAt first, and validates the response shape', async () => {
      const res = await asUser(app, alice).get('/emails').expect(200);
      const body = EmailListResponseSchema.parse(res.body);
      expect(body.items.map((i) => i.subject)).toEqual(['newest', 'middle', 'gmail low', 'oldest']);
      expect(body).toMatchObject({ total: 4, limit: 20, offset: 0 });
      expect(JSON.stringify(body)).not.toContain('bob secret');
      expect(body.items[0]).toMatchObject({ band: 'HIGH', score: 90, source: 'GMAIL', claimedCompany: 'Globex', roleTitle: 'Backend Engineer', compensation: 'Rs 20 LPA' });
      expect(body.items[3]).toMatchObject({ claimedCompany: null, roleTitle: null, compensation: null });
    });

    it('isolates users: Bob sees only his own', async () => {
      const res = await asUser(app, bob).get('/emails').expect(200);
      expect(res.body.items.map((i: { subject: string }) => i.subject)).toEqual(['bob secret']);
      expect(res.body.total).toBe(1);
    });

    it('returns an empty page for a user with no emails', async () => {
      const fresh = await createUser(app, 'fresh');
      const res = await asUser(app, fresh).get('/emails').expect(200);
      expect(res.body).toEqual({ items: [], total: 0, limit: 20, offset: 0 });
    });

    it('filters by band', async () => {
      const res = await asUser(app, alice).get('/emails?band=LOW').expect(200);
      expect(res.body.items.map((i: { subject: string }) => i.subject)).toEqual(['gmail low', 'oldest']);
      expect(res.body.total).toBe(2);
    });

    it('filters by source', async () => {
      const res = await asUser(app, alice).get('/emails?source=GMAIL').expect(200);
      expect(res.body.items.map((i: { subject: string }) => i.subject)).toEqual(['newest', 'gmail low']);
    });

    it('combines band and source filters', async () => {
      const res = await asUser(app, alice).get('/emails?band=LOW&source=GMAIL').expect(200);
      expect(res.body.items.map((i: { subject: string }) => i.subject)).toEqual(['gmail low']);
      const none = await asUser(app, alice).get('/emails?band=HIGH&source=EML').expect(200);
      expect(none.body).toMatchObject({ items: [], total: 0 });
    });

    it('paginates with limit and offset, reporting the unfiltered-by-page total', async () => {
      const page1 = await asUser(app, alice).get('/emails?limit=2&offset=0').expect(200);
      const page2 = await asUser(app, alice).get('/emails?limit=2&offset=2').expect(200);
      expect(page1.body.items.map((i: { subject: string }) => i.subject)).toEqual(['newest', 'middle']);
      expect(page2.body.items.map((i: { subject: string }) => i.subject)).toEqual(['gmail low', 'oldest']);
      expect(page1.body).toMatchObject({ total: 4, limit: 2, offset: 0 });
      expect(page2.body).toMatchObject({ total: 4, limit: 2, offset: 2 });
      const past = await asUser(app, alice).get('/emails?limit=2&offset=10').expect(200);
      expect(past.body).toMatchObject({ items: [], total: 4, offset: 10 });
    });

    it('treats empty filter values as absent', async () => {
      const res = await asUser(app, alice).get('/emails?band=&source=&limit=&offset=').expect(200);
      expect(res.body.total).toBe(4);
      expect(res.body.limit).toBe(20);
    });

    it.each(['limit=0', 'limit=101', 'limit=abc', 'offset=-1', 'band=SCARY', 'source=FAX'])('rejects invalid query %s with 400', async (qs) => {
      await asUser(app, alice).get(`/emails?${qs}`).expect(400);
    });

    it('accepts the maximum limit of 100', async () => {
      const res = await asUser(app, alice).get('/emails?limit=100').expect(200);
      expect(res.body.limit).toBe(100);
    });

    it('does not shadow GET /emails/:id/report', async () => {
      await asUser(app, alice).get('/emails/nope/report').expect(404);
    });
  });

  describe('POST /emails/sync', () => {
    it('requires authentication', async () => {
      await request(app.getHttpServer()).post('/emails/sync').expect(401);
    });

    it('returns 400 when Gmail is not connected', async () => {
      const u = await createUser(app, 'disconnected');
      const res = await asUser(app, u).post('/emails/sync').expect(400);
      expect(res.body.message).toMatch(/not connected/i);
      expect(queue.sent.filter((s) => (s.data as { userId: string }).userId === u.id)).toHaveLength(0);
    });

    it('returns 403 when Gmail is connected but consent is missing', async () => {
      const u = await createUser(app, 'noconsent');
      await connectGmail(app, u, { consent: false });
      const res = await asUser(app, u).post('/emails/sync').expect(403);
      expect(res.body.message).toMatch(/consent/i);
      expect(queue.sent.filter((s) => (s.data as { userId: string }).userId === u.id)).toHaveLength(0);
    });

    it('returns 202 and enqueues one email-sync job with a per-user singletonKey', async () => {
      const u = await createUser(app, 'ready');
      await connectGmail(app, u);
      const res = await asUser(app, u).post('/emails/sync').expect(202);
      expect(TriggerSyncResponseSchema.parse(res.body)).toMatchObject({ status: 'queued', jobId: expect.any(String) });
      const mine = queue.sent.filter((s) => (s.data as { userId: string }).userId === u.id);
      expect(mine).toHaveLength(1);
      expect(mine[0]).toMatchObject({ queue: 'email-sync', options: { singletonKey: `email-sync:${u.id}` } });
    });

    it('answers 202 already_queued when a sync for the user is already waiting', async () => {
      const u = await createUser(app, 'twice');
      await connectGmail(app, u);
      await asUser(app, u).post('/emails/sync').expect(202);
      const again = await asUser(app, u).post('/emails/sync').expect(202);
      expect(TriggerSyncResponseSchema.parse(again.body)).toEqual({ status: 'already_queued', jobId: null });
    });

    it('never lets one user enqueue a sync for another, even when a userId is supplied', async () => {
      const victim = await createUser(app, 'victim');
      await connectGmail(app, victim);
      const attacker = await createUser(app, 'attacker');
      await connectGmail(app, attacker);
      await asUser(app, attacker).post('/emails/sync').send({ userId: victim.id }).expect(202);
      const enqueuedFor = queue.sent.map((s) => (s.data as { userId: string }).userId);
      expect(enqueuedFor).toContain(attacker.id);
      expect(enqueuedFor).not.toContain(victim.id);
    });
  });
});

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { INestApplication } from '@nestjs/common';
import { DeleteEmailResponseSchema, RiskReportResponseSchema } from '@job-assistant/shared';
import request from 'supertest';
import { PrismaService } from '../src/prisma/prisma.service';
import {
  EMPTY_EXTRACTION, FakeLlmClient, asUser, cleanupSince, createTestApp, createUser, oldRdapResponse, type TestUser,
} from './helpers';

const startedAt = new Date(Date.now() - 2000);

describe('P6 ownership, deletion and extracted metadata', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let alice: TestUser;
  let bob: TestUser;
  const LINK = `https://careers.globex.example/jobs/${randomUUID().slice(0, 8)}`;
  const content = `Hi, I'm recruiting for Globex. Role: Backend Engineer, pay Rs 20 LPA. Apply: ${LINK} Ref ${randomUUID()}`;

  beforeAll(async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => oldRdapResponse());
    app = await createTestApp(
      new FakeLlmClient((req) =>
        req.response_format
          ? JSON.stringify({
              ...EMPTY_EXTRACTION,
              companyName: 'Globex',
              roleTitle: 'Backend Engineer',
              compensation: 'Rs 20 LPA',
              extractedLinks: [LINK, 'https://invented-by-the-model.example/x', 'javascript:alert(1)'],
            })
          : 'Summary.',
      ),
    );
    prisma = app.get(PrismaService);
    [alice, bob] = await Promise.all([createUser(app, 'alice'), createUser(app, 'bob')]);
  });
  afterAll(async () => {
    vi.restoreAllMocks();
    await cleanupSince(prisma, startedAt);
    await app.close();
  });

  let emailId: string;

  it('persists LLM roleTitle, compensation and verified extractedLinks in parsed_fields', async () => {
    const res = await asUser(app, alice).post('/emails/check').send({ content, sender: 'Dana <dana@globex.example>' }).expect(201);
    const report = RiskReportResponseSchema.parse(res.body);
    emailId = report.emailId;
    expect(report.parsedFields).toMatchObject({
      claimedCompany: 'Globex',
      roleTitle: 'Backend Engineer',
      compensation: 'Rs 20 LPA',
      extractedLinks: [LINK], // hallucinated and non-http links are dropped
    });
    const row = await prisma.email.findUniqueOrThrow({ where: { id: emailId } });
    expect(row.parsedFields).toMatchObject({ roleTitle: 'Backend Engineer', compensation: 'Rs 20 LPA', extractedLinks: [LINK] });
    expect(JSON.stringify(row.parsedFields)).not.toContain('Ref ');

    const again = await asUser(app, alice).get(`/emails/${emailId}/report`).expect(200);
    expect(again.body).toEqual(report);
  });

  it('old reports without the new fields still validate', async () => {
    const legacy = await prisma.email.create({
      data: {
        userId: alice.id, source: 'PASTE', contentHash: 'a'.repeat(64), sender: 'x@y.z', subject: 's', receivedAt: new Date(),
        parsedFields: { senderEmail: 'x@y.z', senderDomain: 'y.z', replyToEmail: null, replyToDomain: null, subject: 's', urls: [], urlDomains: [], claimedCompany: null },
        riskReport: { create: { score: 0, band: 'LOW', signals: [], summary: 's' } },
      },
    });
    const res = await asUser(app, alice).get(`/emails/${legacy.id}/report`).expect(200);
    expect(RiskReportResponseSchema.parse(res.body).parsedFields.roleTitle).toBeUndefined();
  });

  it("another user gets 404 on GET and DELETE of someone else's report, and nothing is removed", async () => {
    await asUser(app, bob).get(`/emails/${emailId}/report`).expect(404);
    await asUser(app, bob).delete(`/emails/${emailId}`).expect(404);
    expect(await prisma.email.count({ where: { id: emailId } })).toBe(1);
    expect(await prisma.auditLog.count({ where: { action: 'EMAIL_DELETED', target: emailId } })).toBe(0);
  });

  it("deduplication is per user: Bob checking the same text gets his own report", async () => {
    const res = await asUser(app, bob).post('/emails/check').send({ content, sender: 'Dana <dana@globex.example>' }).expect(201);
    expect(res.body.deduplicated).toBe(false);
    expect(res.body.emailId).not.toBe(emailId);
    await asUser(app, alice).get(`/emails/${res.body.emailId}/report`).expect(404);
  });

  it('owner DELETE cascades to risk_reports, audits EMAIL_DELETED without content, and then 404s', async () => {
    expect(await prisma.riskReport.count({ where: { emailId } })).toBe(1);
    const res = await asUser(app, alice).delete(`/emails/${emailId}`).expect(200);
    expect(DeleteEmailResponseSchema.parse(res.body)).toEqual({ deleted: true, emailId });

    expect(await prisma.email.count({ where: { id: emailId } })).toBe(0);
    expect(await prisma.riskReport.count({ where: { emailId } })).toBe(0);
    const audit = await prisma.auditLog.findFirstOrThrow({ where: { action: 'EMAIL_DELETED', target: emailId } });
    expect(audit.userId).toBe(alice.id);
    expect(audit.metadata).toEqual({});
    expect(JSON.stringify(audit)).not.toContain('Globex');

    await asUser(app, alice).get(`/emails/${emailId}/report`).expect(404);
    await asUser(app, alice).delete(`/emails/${emailId}`).expect(404);
    expect(await prisma.auditLog.count({ where: { action: 'EMAIL_DELETED', target: emailId } })).toBe(1);
  });

  it('unknown ids are 404 for DELETE as well', async () => {
    await asUser(app, alice).delete('/emails/does-not-exist').expect(404);
  });

  it('CORS allows credentials for the configured origin', async () => {
    // Nest CORS is configured in main.ts; assert the contract through a standalone app with the same options.
    const cors = await createTestApp(new FakeLlmClient(), undefined, { cors: true });
    const res = await request(cors.getHttpServer()).options('/health').set('Origin', 'http://localhost:5173').set('Access-Control-Request-Method', 'GET');
    expect(res.headers['access-control-allow-credentials']).toBe('true');
    expect(res.headers['access-control-allow-origin']).toBe('http://localhost:5173');
    await cors.close();
  });
});

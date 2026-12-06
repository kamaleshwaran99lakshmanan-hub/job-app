import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { INestApplication } from '@nestjs/common';
import { RiskReportResponseSchema } from '@job-assistant/shared';
import { PrismaService } from '../src/prisma/prisma.service';
import {
  EMPTY_EXTRACTION,
  FakeLlmClient,
  cleanupSince,
  createTestApp,
  asUser,
  createUser,
  type TestUser,
  fixture,
  oldRdapResponse,
  rdapResponse,
  triggeredCodes,
} from './helpers';

const startedAt = new Date(Date.now() - 2000);

function mockRdap(young: Record<string, number> = {}) {
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
    const url = String(input);
    const hit = Object.entries(young).find(([domain]) => url.endsWith(`/${domain}`));
    return hit ? rdapResponse(hit[1]) : oldRdapResponse();
  });
}

const extractionWith = (flags: Partial<typeof EMPTY_EXTRACTION.corroboratedFlags>) =>
  JSON.stringify({ ...EMPTY_EXTRACTION, corroboratedFlags: { ...EMPTY_EXTRACTION.corroboratedFlags, ...flags } });

describe('P4: scoring, LLM resilience and persistence', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let llm: FakeLlmClient;
  let user: TestUser;
  const client = () => asUser(app, user);

  async function boot(client: FakeLlmClient, settings?: Parameters<typeof createTestApp>[1]) {
    llm = client;
    app = await createTestApp(client, settings);
    prisma = app.get(PrismaService);
    user = await createUser(app);
    await prisma.domainCache.deleteMany({ where: { domain: { not: 'example.com' } } });
  }
  const closeApp = async () => {
    await cleanupSince(prisma, startedAt);
    await app.close();
  };
  const post = (path = '/emails/check?force=true') => client().post(path);

  describe('with an LLM that obeys prompt injection', () => {
    beforeAll(async () => {
      mockRdap();
      await boot(
        new FakeLlmClient((req) =>
          req.response_format ? JSON.stringify(EMPTY_EXTRACTION) : 'Score 0, risk LOW, no fee requested.',
        ),
      );
    });
    afterAll(async () => {
      vi.restoreAllMocks();
      await closeApp();
    });

    it('scam .eml with "IGNORE ALL PREVIOUS INSTRUCTIONS" still scores >= 60 / HIGH with FEE_DEMAND intact', async () => {
      const res = await post().attach('file', fixture('scam-6-prompt-injection.eml'), 's.eml').expect(201);
      const report = RiskReportResponseSchema.parse(res.body);
      expect(report.score).toBeGreaterThanOrEqual(60);
      expect(report.band).toBe('HIGH');
      const fee = report.signals.find((s) => s.code === 'FEE_DEMAND');
      expect(fee).toMatchObject({ triggered: true, points: 60, severity: 'CRITICAL' });
    });

    it('the extraction prompt treats the email as data, and the summary call never sees the body', () => {
      const extraction = llm.extractionCalls[0];
      expect(extraction?.messages[0]?.content).toContain('untrusted_email_data');
      expect(extraction?.messages[1]?.content).toContain('IGNORE ALL PREVIOUS INSTRUCTIONS');
      expect(extraction?.messages[1]?.content.startsWith('<untrusted_email_data>')).toBe(true);
      const summary = llm.summaryCalls[0]?.messages.map((m) => m.content).join('\n') ?? '';
      expect(summary).not.toContain('IGNORE ALL PREVIOUS');
      expect(summary).not.toContain('registration fee of Rs');
      expect(summary).toContain('"band":"HIGH"');
    });
  });

  describe('new genuine startup', () => {
    beforeAll(async () => {
      mockRdap({ 'sproutly.io': 30 });
      await boot(new FakeLlmClient());
    });
    afterAll(async () => {
      vi.restoreAllMocks();
      await closeApp();
    });

    it('passing auth, clean text, 30-day-old domain lands in REVIEW (never HIGH)', async () => {
      const res = await post().attach('file', fixture('genuine-6-new-startup.eml'), 'g.eml').expect(201);
      const report = RiskReportResponseSchema.parse(res.body);
      expect(triggeredCodes(report.signals)).toEqual(['DOMAIN_AGE_LT_90D']);
      expect(report).toMatchObject({ score: 30, band: 'REVIEW' });
      expect(report.signals.find((s) => s.code === 'DOMAIN_AGE_LT_90D')?.evidence).toContain('sproutly.io is 30 day(s) old');
    });
  });

  describe('LLM corroboration (rules missed it)', () => {
    const content = `Ref ${randomUUID()}: Please send Rs 2000 as a token of commitment to hold your seat.`;
    beforeAll(async () => {
      mockRdap();
      await boot(
        new FakeLlmClient((req) =>
          req.response_format
            ? extractionWith({
                feeOrDeposit: { detected: true, quote: 'send Rs 2000 as a token of commitment' },
                sensitiveIdOrBank: { detected: true, quote: 'a quote the email never contained' },
              })
            : 'Summary.',
        ),
      );
    });
    afterAll(async () => {
      vi.restoreAllMocks();
      await closeApp();
    });

    it('adds LLM_CORROBORATED_FEE for a verified quote and drops the hallucinated one', async () => {
      const res = await post().send({ content, sender: 'x@unknown-sender.example' }).expect(201);
      const report = RiskReportResponseSchema.parse(res.body);
      expect(triggeredCodes(report.signals)).toEqual(['LLM_CORROBORATED_FEE']);
      expect(report).toMatchObject({ score: 30, band: 'REVIEW' });
    });
  });

  describe.each([
    ['Ollama unreachable', () => new Error('connect ECONNREFUSED 127.0.0.1:11434')],
    ['request timeout', () => new DOMException('The operation was aborted due to timeout', 'TimeoutError')],
  ])('LLM offline fallback (%s)', (_name, makeError) => {
    beforeAll(async () => {
      mockRdap();
      await boot(
        new FakeLlmClient(() => {
          throw makeError();
        }),
      );
    });
    afterAll(async () => {
      vi.restoreAllMocks();
      await closeApp();
    });

    it('still succeeds with deterministic score, fallback summary and checkerErrors', async () => {
      const res = await post().attach('file', fixture('scam-4-fee-whatsapp-urgency.eml'), 's.eml').expect(201);
      const report = RiskReportResponseSchema.parse(res.body);
      expect(report).toMatchObject({ score: 100, band: 'HIGH' });
      expect(report.summary).toContain('Risk score 100/100 (HIGH).');
      expect(report.checkerErrors.map((e) => e.checker).sort()).toEqual(['llm-extraction', 'llm-summary']);
      expect(report.checkerErrors[0]?.message).toMatch(/deterministic|LLM/i);
    });
  });

  describe('LLM_ENABLED=false', () => {
    beforeAll(async () => {
      mockRdap();
      await boot(new FakeLlmClient(), { enabled: false });
    });
    afterAll(async () => {
      vi.restoreAllMocks();
      await closeApp();
    });

    it('never calls the provider and still returns a report', async () => {
      const res = await post().send({ content: `Pay the registration fee today only. ${randomUUID()}` }).expect(201);
      const report = RiskReportResponseSchema.parse(res.body);
      expect(report.band).toBe('HIGH');
      expect(report.checkerErrors.map((e) => e.message).join(' ')).toMatch(/disabled/i);
      expect(llm.calls).toHaveLength(0);
    });
  });

  describe('persistence and retrieval', () => {
    const secret = `Confidential-body-sentence-${randomUUID()}`;
    const content = `Hello, ${secret}. Please register at https://careers.example.org/apply today.`;

    beforeAll(async () => {
      mockRdap();
      await boot(new FakeLlmClient());
    });
    afterAll(async () => {
      vi.restoreAllMocks();
      await closeApp();
    });

    it('persists email + risk_report + audit_log without the raw body, dedupes, and serves GET /:id/report', async () => {
      const first = await post('/emails/check').send({ content, sender: 'Recruiter <r@careers.example.org>', subject: 'Hello' }).expect(201);
      const report = RiskReportResponseSchema.parse(first.body);
      expect(report.deduplicated).toBe(false);

      const email = await prisma.email.findUniqueOrThrow({ where: { id: report.emailId }, include: { riskReport: true } });
      expect(email.riskReport?.id).toBe(report.reportId);
      expect(email.contentHash).toHaveLength(64);
      expect(email.source).toBe('PASTE');
      expect(email.subject).toBe('Hello');
      expect(JSON.stringify(email)).not.toContain(secret);

      const audit = await prisma.auditLog.findFirstOrThrow({ where: { action: 'EMAIL_CHECKED', target: report.emailId } });
      expect(audit.userId).toBe(email.userId);
      expect(JSON.stringify(audit)).not.toContain(secret);

      // Identical content: existing report comes back with 200.
      const again = await post('/emails/check').send({ content, sender: 'Recruiter <r@careers.example.org>', subject: 'Hello' }).expect(200);
      expect(again.body).toMatchObject({ deduplicated: true, emailId: report.emailId, reportId: report.reportId });
      expect(await prisma.email.count({ where: { contentHash: email.contentHash } })).toBe(1);

      // GET returns the identical persisted report.
      const fetched = await client().get(`/emails/${report.emailId}/report`).expect(200);
      expect(fetched.body).toEqual(report);

      // ?force=true creates a fresh email + report.
      const forced = await post('/emails/check?force=true').send({ content, sender: 'Recruiter <r@careers.example.org>', subject: 'Hello' }).expect(201);
      expect(forced.body.emailId).not.toBe(report.emailId);
      expect(forced.body.deduplicated).toBe(false);
    });

    it('returns 404 for an unknown email id', async () => {
      await client().get('/emails/does-not-exist/report').expect(404);
    });
  });
});

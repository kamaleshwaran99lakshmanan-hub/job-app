import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { INestApplication } from '@nestjs/common';
import { RiskReportResponseSchema } from '@job-assistant/shared';
import request from 'supertest';
import { PrismaService } from '../src/prisma/prisma.service';
import { FakeLlmClient, cleanupSince, createTestApp, fixture, oldRdapResponse, triggeredCodes } from './helpers';

const TEST_COMPANIES = [
  { name: 'Northwind Labs', officialDomain: 'northwindlabs.com' },
  { name: 'Bluepeak Systems', officialDomain: 'bluepeaksystems.io' },
  { name: 'Fabrikam Tech', officialDomain: 'fabrikamtech.com' },
  { name: 'Contoso Health', officialDomain: 'contosohealth.com' },
  { name: 'Adatum Corp', officialDomain: 'adatumcorp.com' },
  { name: 'Amazon', officialDomain: 'amazon.com' },
  { name: 'TCS', officialDomain: 'tcs.com' },
];

const GENUINE = [
  'genuine-1-northwind-google.eml',
  'genuine-2-bluepeak-outlook.eml',
  'genuine-3-fabrikam-greenhouse-esp.eml',
  'genuine-4-contoso-outlook-received-hint.eml',
  'genuine-5-adatum-google-replyto.eml',
];

const SCAM: Array<[string, string[], number, string]> = [
  ['scam-1-forged-auth-results.eml', ['AUTH_FAIL', 'FORGED_AUTH_HEADER'], 60, 'HIGH'],
  ['scam-2-freemail-hr.eml', ['FREEMAIL_HR'], 25, 'REVIEW'],
  ['scam-3-lookalike-domain.eml', ['LOOKALIKE_DOMAIN'], 35, 'REVIEW'],
  ['scam-4-fee-whatsapp-urgency.eml', ['EXTREME_URGENCY', 'FEE_DEMAND', 'NO_INTERVIEW_OFFER', 'OFF_PLATFORM_CONTACT'], 100, 'HIGH'],
  ['scam-5-early-aadhaar-pan-bank.eml', ['EARLY_SENSITIVE_ID'], 30, 'REVIEW'],
];

describe('POST /emails/check (fixtures, real Postgres, mocked RDAP + LLM)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  const llm = new FakeLlmClient();
  const created: string[] = [];
  const startedAt = new Date(Date.now() - 2000);

  beforeAll(async () => {
    app = await createTestApp(llm);
    prisma = app.get(PrismaService);
    for (const c of TEST_COMPANIES) {
      if (!(await prisma.company.findUnique({ where: { officialDomain: c.officialDomain } }))) {
        created.push((await prisma.company.create({ data: { ...c, atsType: 'UNKNOWN' } })).id);
      }
    }
    // Never hit real RDAP from tests (supertest uses http, not fetch).
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => oldRdapResponse());
    await prisma.domainCache.deleteMany({ where: { domain: { not: 'example.com' } } });
  });

  afterAll(async () => {
    vi.restoreAllMocks();
    await cleanupSince(prisma, startedAt);
    await prisma.company.deleteMany({ where: { id: { in: created } } });
    await app.close();
  });

  const upload = (name: string) =>
    request(app.getHttpServer()).post('/emails/check?force=true').attach('file', fixture(name), name);

  it.each(GENUINE)('genuine %s scores 0 / LOW with zero signals', async (name) => {
    const res = await upload(name).expect(201);
    const report = RiskReportResponseSchema.parse(res.body);
    expect(report.degradedMode).toBe(false);
    expect(report.checkerErrors).toEqual([]);
    expect(triggeredCodes(report.signals)).toEqual([]);
    expect(report).toMatchObject({ score: 0, band: 'LOW', deduplicated: false });
  });

  it.each(SCAM)('scam %s triggers exactly %j (score %i, %s)', async (name, expected, score, band) => {
    const res = await upload(name).expect(201);
    const report = RiskReportResponseSchema.parse(res.body);
    expect(report.checkerErrors).toEqual([]);
    expect(triggeredCodes(report.signals)).toEqual(expected);
    expect(report).toMatchObject({ score, band });
  });

  it('never returns raw bodies or headers', async () => {
    const res = await upload('scam-4-fee-whatsapp-urgency.eml').expect(201);
    expect(JSON.stringify(res.body)).not.toContain('Seats are limited');
    expect(res.body).not.toHaveProperty('bodyText');
    expect(res.body).not.toHaveProperty('headers');
  });

  it('degraded paste mode skips header checks but still catches fee / ID / urgency rules', async () => {
    const res = await request(app.getHttpServer())
      .post('/emails/check?force=true')
      .send({
        content: 'Pay the registration fee within 2 hours. Also send your Aadhaar card and PAN card number. Message us on WhatsApp.',
        sender: 'HR Team <hr@some-recruiters.example>',
        subject: 'Offer',
      })
      .expect(201);
    const report = RiskReportResponseSchema.parse(res.body);
    expect(report).toMatchObject({ degradedMode: true, source: 'PASTE', score: 100, band: 'HIGH' });
    const header = report.signals.find((s) => s.code === 'HEADER_AUTH_DISABLED');
    expect(header).toMatchObject({ triggered: false, points: 0 });
    expect(header?.evidence).toMatch(/degraded paste mode/i);
    expect(report.signals.some((s) => ['AUTH_FAIL', 'AUTH_UNVERIFIED', 'ALIGNMENT_MISMATCH'].includes(s.code))).toBe(false);
    expect(triggeredCodes(report.signals)).toEqual(['EARLY_SENSITIVE_ID', 'EXTREME_URGENCY', 'FEE_DEMAND', 'OFF_PLATFORM_CONTACT']);
  });

  it('rejects an .eml larger than 5 MB with 413', async () => {
    await request(app.getHttpServer())
      .post('/emails/check?force=true')
      .attach('file', Buffer.alloc(5 * 1024 * 1024 + 1, 'a'), 'big.eml')
      .expect(413);
  });

  it('strips attachments end-to-end', async () => {
    const eml = [
      'From: HR <hr@acme.com>', 'Subject: Docs', 'MIME-Version: 1.0', 'Content-Type: multipart/mixed; boundary="B"', '',
      '--B', 'Content-Type: text/plain', '', 'See attached.', '',
      '--B', 'Content-Type: text/plain; name="x.txt"', 'Content-Disposition: attachment; filename="x.txt"', 'Content-Transfer-Encoding: base64', '',
      Buffer.from('registration fee deposit UPI').toString('base64'), '', '--B--', '',
    ].join('\r\n');
    const res = await request(app.getHttpServer()).post('/emails/check?force=true').attach('file', Buffer.from(eml), 'a.eml').expect(201);
    expect(triggeredCodes(res.body.signals)).not.toContain('FEE_DEMAND');
  });

  it('returns 400 for an empty / invalid payload', async () => {
    await request(app.getHttpServer()).post('/emails/check').send({}).expect(400);
    await request(app.getHttpServer()).post('/emails/check').send({ content: '' }).expect(400);
  });

  it('keeps GET /health working', async () => {
    const res = await request(app.getHttpServer()).get('/health').expect(200);
    expect(res.body).toMatchObject({ status: 'ok', service: 'api' });
  });
});

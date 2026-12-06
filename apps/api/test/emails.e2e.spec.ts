import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { EmailCheckPreviewResponseSchema, type EmailCheckPreviewResponse } from '@job-assistant/shared';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { PrismaService } from '../src/prisma/prisma.service';
import { fixture, oldRdapResponse, triggeredCodes } from './helpers';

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

const SCAM: Array<[string, string[]]> = [
  ['scam-1-forged-auth-results.eml', ['AUTH_FAIL', 'FORGED_AUTH_HEADER']],
  ['scam-2-freemail-hr.eml', ['FREEMAIL_HR']],
  ['scam-3-lookalike-domain.eml', ['LOOKALIKE_DOMAIN']],
  ['scam-4-fee-whatsapp-urgency.eml', ['EXTREME_URGENCY', 'FEE_DEMAND', 'NO_INTERVIEW_OFFER', 'OFF_PLATFORM_CONTACT']],
  ['scam-5-early-aadhaar-pan-bank.eml', ['EARLY_SENSITIVE_ID']],
];

describe('POST /emails/check (fixtures, real Postgres, mocked RDAP)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  const created: string[] = [];
  const startedAt = new Date();

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    await app.init();
    prisma = app.get(PrismaService);
    for (const c of TEST_COMPANIES) {
      const existing = await prisma.company.findUnique({ where: { officialDomain: c.officialDomain } });
      if (!existing) {
        const row = await prisma.company.create({ data: { ...c, atsType: 'UNKNOWN' } });
        created.push(row.id);
      }
    }
    // Never hit the real RDAP service from tests (supertest uses http, not fetch).
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => oldRdapResponse());
  });

  afterAll(async () => {
    vi.restoreAllMocks();
    await prisma.company.deleteMany({ where: { id: { in: created } } });
    // Only remove cache rows written by this run; the seeded example.com row stays.
    await prisma.domainCache.deleteMany({ where: { checkedAt: { gte: startedAt } } });
    await app.close();
  });

  const upload = (name: string) => request(app.getHttpServer()).post('/emails/check').attach('file', fixture(name), name);

  it.each(GENUINE)('genuine %s triggers zero signals', async (name) => {
    const res = await upload(name).expect(201);
    const body: EmailCheckPreviewResponse = EmailCheckPreviewResponseSchema.parse(res.body);
    expect(body.degradedMode).toBe(false);
    expect(body.errors).toEqual([]);
    expect(triggeredCodes(body.signals)).toEqual([]);
    expect(body.signals.filter((s) => s.triggered && ['CRITICAL', 'HIGH'].includes(s.severity))).toHaveLength(0);
  });

  it.each(SCAM)('scam %s triggers exactly %j', async (name, expected) => {
    const res = await upload(name).expect(201);
    const body = EmailCheckPreviewResponseSchema.parse(res.body);
    expect(body.errors).toEqual([]);
    expect(triggeredCodes(body.signals)).toEqual(expected);
  });

  it('never returns the raw body or headers', async () => {
    const res = await upload('scam-4-fee-whatsapp-urgency.eml').expect(201);
    expect(JSON.stringify(res.body)).not.toContain('refundable security deposit');
    expect(res.body).not.toHaveProperty('bodyText');
    expect(res.body).not.toHaveProperty('headers');
  });

  it('degraded paste mode skips header checks but still catches fee / ID / urgency rules', async () => {
    const res = await request(app.getHttpServer())
      .post('/emails/check')
      .send({
        content:
          'Pay the registration fee within 2 hours. Also send your Aadhaar card and PAN card number. Message us on WhatsApp.',
        sender: 'HR Team <hr@some-recruiters.example>',
        subject: 'Offer',
      })
      .expect(201);
    const body = EmailCheckPreviewResponseSchema.parse(res.body);
    expect(body.degradedMode).toBe(true);
    expect(body.source).toBe('PASTE');
    const header = body.signals.find((s) => s.code === 'HEADER_AUTH_DISABLED');
    expect(header).toMatchObject({ triggered: false });
    expect(header?.evidence).toMatch(/degraded paste mode/i);
    expect(body.signals.some((s) => ['AUTH_FAIL', 'AUTH_UNVERIFIED', 'ALIGNMENT_MISMATCH'].includes(s.code))).toBe(false);
    expect(triggeredCodes(body.signals)).toEqual(['EARLY_SENSITIVE_ID', 'EXTREME_URGENCY', 'FEE_DEMAND', 'OFF_PLATFORM_CONTACT']);
  });

  it('rejects an .eml larger than 5 MB with 413', async () => {
    await request(app.getHttpServer())
      .post('/emails/check')
      .attach('file', Buffer.alloc(5 * 1024 * 1024 + 1, 'a'), 'big.eml')
      .expect(413);
  });

  it('accepts an .eml of exactly 5 MB limit boundary minus one byte', async () => {
    const pad = Buffer.alloc(4 * 1024 * 1024, 'a');
    const eml = Buffer.concat([Buffer.from('From: a@acme.com\r\nSubject: s\r\nContent-Type: text/plain\r\n\r\n'), pad]);
    await request(app.getHttpServer()).post('/emails/check').attach('file', eml, 'ok.eml').expect(201);
  });

  it('strips attachments end-to-end', async () => {
    const eml = [
      'From: HR <hr@acme.com>', 'Subject: Docs', 'MIME-Version: 1.0', 'Content-Type: multipart/mixed; boundary="B"', '',
      '--B', 'Content-Type: text/plain', '', 'See attached.', '',
      '--B', 'Content-Type: text/plain; name="x.txt"', 'Content-Disposition: attachment; filename="x.txt"', 'Content-Transfer-Encoding: base64', '',
      Buffer.from('registration fee deposit UPI').toString('base64'), '', '--B--', '',
    ].join('\r\n');
    const res = await request(app.getHttpServer()).post('/emails/check').attach('file', Buffer.from(eml), 'a.eml').expect(201);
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

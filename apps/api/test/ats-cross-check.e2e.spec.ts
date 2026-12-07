import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { INestApplication } from '@nestjs/common';
import { OFFICIAL_ATS_MATCH, RiskReportResponseSchema, type DeterministicSignal } from '@job-assistant/shared';
import { ATS_CROSS_CHECK_TIMEOUT_MS, ATS_FRESH_MS, titleMatches } from '../src/jobs/ats-cross-check.service';
import { RiskScoringService } from '../src/emails/risk-scoring.service';
import { makeSignal } from '../src/emails/signal.util';
import { PrismaService } from '../src/prisma/prisma.service';
import {
  COMPANY_DOMAIN, EMPTY_EXTRACTION, FakeAtsFeedClient, FakeLlmClient, asUser, cleanupSince, createTestApp, createUser, feedJob, oldRdapResponse, rawEmail, seedCompany,
  type TestUser,
} from './helpers';

const startedAt = new Date(Date.now() - 2000);
const URGENCY = 'This is extremely urgent: respond within 2 hours or the offer will be withdrawn immediately. ';
const OFF_PLATFORM = 'Please contact our HR manager on WhatsApp +91 98765 43210 for the next steps. ';
const FEE = 'You must pay a refundable registration fee of Rs 2500 to confirm your joining. ';

describe('Module A: inline ATS cross-check', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let greenhouse: FakeAtsFeedClient;
  let user: TestUser;
  let extractedRole: string | null = null;

  beforeAll(async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => oldRdapResponse());
    greenhouse = new FakeAtsFeedClient('GREENHOUSE');
    app = await createTestApp(
      new FakeLlmClient((req) => (req.response_format ? JSON.stringify({ ...EMPTY_EXTRACTION, roleTitle: extractedRole }) : 'Summary.')),
      { enabled: true },
      { atsClients: [greenhouse, new FakeAtsFeedClient('LEVER')] },
    );
    prisma = app.get(PrismaService);
    user = await createUser(app, 'ats');
  });
  afterAll(async () => {
    vi.restoreAllMocks();
    await cleanupSince(prisma, startedAt);
    await app.close();
  });
  beforeEach(() => {
    greenhouse.jobs = [];
    greenhouse.error = null;
    greenhouse.delayMs = 0;
    greenhouse.calls.length = 0;
    extractedRole = null;
  });
  afterEach(() => {
    greenhouse.delayMs = 0;
  });

  const auth = (domain: string) => `mx.google.com; dkim=pass header.i=@${domain} header.d=${domain}; spf=pass smtp.mailfrom=${domain}; dmarc=pass header.from=${domain}`;

  async function check(opts: { domain: string; subject?: string; body?: string; authResults?: string | null; sender?: string }): Promise<{ score: number; band: string; signals: DeterministicSignal[] }> {
    const raw = rawEmail({
      from: `Priya Nair <${opts.sender ?? `priya@${opts.domain}`}>`,
      subject: opts.subject ?? 'Interview invitation for Backend Engineer',
      body: opts.body ?? `Hello, we would like to interview you. Reference ${Math.random()}.`,
      authResults: opts.authResults === undefined ? auth(opts.domain) : opts.authResults,
    });
    const res = await asUser(app, user).post('/emails/check?force=true').attach('file', raw, 'mail.eml').expect(201);
    const report = RiskReportResponseSchema.parse(res.body);
    return { score: report.score, band: report.band, signals: report.signals };
  }
  const ats = (signals: DeterministicSignal[]) => signals.find((s) => s.code === OFFICIAL_ATS_MATCH);

  async function trackedCompany(over: Parameters<typeof seedCompany>[2] = {}) {
    return seedCompany(app, user, { slug: 'acme', lastScrapedAt: null, ...over, domain: over.domain ?? COMPANY_DOMAIN('trust') });
  }

  it('awards OFFICIAL_ATS_MATCH (-20) when the sender is the verified official domain and the role is open', async () => {
    const company = await trackedCompany();
    greenhouse.jobs = [feedJob('1', 'Backend Engineer'), feedJob('2', 'Product Designer')];
    const base = await check({ domain: 'unrelated-sender.example', body: URGENCY + OFF_PLATFORM }); // no company match: baseline
    expect(ats(base.signals)).toBeUndefined();
    const baseline = base.score;
    expect(baseline).toBeGreaterThanOrEqual(20);

    const withTrust = await check({ domain: company.officialDomain, body: URGENCY + OFF_PLATFORM });
    const signal = ats(withTrust.signals)!;
    expect(signal).toMatchObject({ triggered: true, points: -20, weight: -20 });
    expect(signal.evidence).toContain('Backend Engineer');
    expect(withTrust.score).toBe(Math.max(0, baseline - 20));
    expect(withTrust.score).toBeLessThan(baseline);
  });

  it('refreshes a stale board inline (once), then uses the saved copy while it is fresh', async () => {
    const company = await trackedCompany({ lastScrapedAt: new Date(Date.now() - ATS_FRESH_MS - 60_000) });
    greenhouse.jobs = [feedJob('1', 'Backend Engineer')];
    const first = await check({ domain: company.officialDomain });
    expect(ats(first.signals)?.triggered).toBe(true);
    expect(greenhouse.calls).toEqual(['acme']);
    expect(await prisma.job.count({ where: { companyId: company.id, isActive: true } })).toBe(1);

    await check({ domain: company.officialDomain });
    expect(greenhouse.calls).toHaveLength(1); // scraped < 60 min ago: no new fetch
  });

  it('does not fetch at all when the board was scraped within the hour', async () => {
    const company = await trackedCompany({ lastScrapedAt: new Date() });
    await prisma.job.create({ data: { companyId: company.id, externalId: 'x', title: 'Backend Engineer', location: '', url: 'https://x.example/x', description: '' } });
    const out = await check({ domain: company.officialDomain });
    expect(greenhouse.calls).toHaveLength(0);
    expect(ats(out.signals)?.triggered).toBe(true);
  });

  it('uses the LLM-extracted role title when the subject does not name the role', async () => {
    const company = await trackedCompany();
    greenhouse.jobs = [feedJob('1', 'Senior Data Engineer')];
    extractedRole = 'Senior Data Engineer';
    const out = await check({ domain: company.officialDomain, subject: 'Next steps with us' });
    expect(ats(out.signals)?.triggered).toBe(true);
  });

  it('gives no award for a role that is not on the board (just an explanatory note)', async () => {
    const company = await trackedCompany();
    greenhouse.jobs = [feedJob('1', 'Product Designer')];
    const out = await check({ domain: company.officialDomain, subject: 'Offer for Quantum Plumber' });
    expect(ats(out.signals)).toMatchObject({ triggered: false, points: 0 });
    expect(ats(out.signals)?.evidence).toMatch(/No open role/);
  });

  it('gives nothing when the sender domain is not a company the user targets', async () => {
    greenhouse.jobs = [feedJob('1', 'Backend Engineer')];
    const stranger = COMPANY_DOMAIN('stranger');
    await prisma.company.create({ data: { name: 'Stranger', officialDomain: stranger, atsType: 'GREENHOUSE', atsBoardSlug: 'stranger' } }); // exists globally, not targeted
    const out = await check({ domain: stranger });
    expect(ats(out.signals)).toBeUndefined();
    expect(greenhouse.calls).toHaveLength(0);
  });

  it('gives nothing for companies without a Greenhouse/Lever slug', async () => {
    const company = await trackedCompany({ atsType: 'UNKNOWN', slug: null });
    expect(ats((await check({ domain: company.officialDomain })).signals)).toBeUndefined();
  });

  it('gives no trust to a failed-auth sender, even from the official domain (and ignores the points)', async () => {
    const company = await trackedCompany();
    greenhouse.jobs = [feedJob('1', 'Backend Engineer')];
    const failed = await check({
      domain: company.officialDomain,
      authResults: `mx.google.com; dkim=fail header.i=@${company.officialDomain}; spf=fail smtp.mailfrom=${company.officialDomain}; dmarc=fail header.from=${company.officialDomain}`,
    });
    const s = ats(failed.signals);
    expect(s?.points ?? 0).toBe(0);
    expect(s?.triggered ?? false).toBe(false);
    expect(failed.signals.some((x) => x.code === 'AUTH_FAIL' && x.triggered)).toBe(true);
  });

  it('gives no trust to an unauthenticated email (no Authentication-Results)', async () => {
    const company = await trackedCompany();
    greenhouse.jobs = [feedJob('1', 'Backend Engineer')];
    const out = await check({ domain: company.officialDomain, authResults: null });
    expect(ats(out.signals)?.points ?? 0).toBe(0);
  });

  it('gives no trust to pasted text, which has no verifiable sender', async () => {
    const company = await trackedCompany();
    greenhouse.jobs = [feedJob('1', 'Backend Engineer')];
    const res = await asUser(app, user)
      .post('/emails/check?force=true')
      .send({ content: `Interview invitation for Backend Engineer ${Math.random()}`, sender: `Priya <priya@${company.officialDomain}>` })
      .expect(201);
    const report = RiskReportResponseSchema.parse(res.body);
    expect(ats(report.signals)).toBeUndefined();
    expect(greenhouse.calls).toHaveLength(0);
  });

  it('a hanging feed hits the 3 s budget: the check still returns, with a note and no award', { timeout: 20_000 }, async () => {
    const company = await trackedCompany();
    greenhouse.jobs = [feedJob('1', 'Backend Engineer')];
    greenhouse.delayMs = ATS_CROSS_CHECK_TIMEOUT_MS + 1500;
    const t0 = Date.now();
    const out = await check({ domain: company.officialDomain, body: URGENCY });
    const elapsed = Date.now() - t0;
    expect(elapsed).toBeGreaterThanOrEqual(ATS_CROSS_CHECK_TIMEOUT_MS - 100);
    expect(elapsed).toBeLessThan(ATS_CROSS_CHECK_TIMEOUT_MS + 1400);
    expect(ats(out.signals)).toMatchObject({ triggered: false, points: 0 });
    expect(ats(out.signals)?.evidence).toMatch(/did not finish within 3s/);
    expect(out.score).toBeGreaterThan(0);
    await new Promise((r) => setTimeout(r, ATS_CROSS_CHECK_TIMEOUT_MS)); // let the abandoned fetch settle before teardown
  });

  it('a failing feed falls back to the saved copy of the board', async () => {
    const company = await trackedCompany({ lastScrapedAt: new Date(Date.now() - 2 * ATS_FRESH_MS) });
    await prisma.job.create({ data: { companyId: company.id, externalId: 'old', title: 'Backend Engineer', location: '', url: 'https://x.example/old', description: '' } });
    greenhouse.error = new Error('HTTP 500');
    const out = await check({ domain: company.officialDomain });
    expect(ats(out.signals)?.triggered).toBe(true);
    expect(ats(out.signals)?.evidence).toMatch(/Live feed refresh failed/);
    expect(await prisma.job.count({ where: { companyId: company.id, isActive: true } })).toBe(1); // not deactivated
  });

  it('HARD INVARIANT: an email with a fee demand stays HIGH even with a verified official role match', async () => {
    const company = await trackedCompany();
    greenhouse.jobs = [feedJob('1', 'Backend Engineer')];
    const out = await check({ domain: company.officialDomain, body: FEE });
    expect(out.signals.find((s) => s.code === 'FEE_DEMAND')?.triggered).toBe(true);
    expect(ats(out.signals)).toMatchObject({ triggered: true, points: -20 });
    expect(out.score).toBeGreaterThanOrEqual(60);
    expect(out.band).toBe('HIGH');
    expect(ats(out.signals)?.evidence).toMatch(/HIGH band/);
  });
});

describe('RiskScoringService with OFFICIAL_ATS_MATCH (pure)', () => {
  const scoring = new RiskScoringService();
  const sig = (code: string, triggered = true) => makeSignal({ code, label: code, severity: 'LOW', triggered, evidence: null });
  const run = (codes: string[]) => scoring.score({ signals: codes.map((c) => sig(c)), degradedMode: false, extraction: null });

  it('subtracts 20 points and clamps at 0', () => {
    expect(run(['EXTREME_URGENCY', 'OFF_PLATFORM_CONTACT', OFFICIAL_ATS_MATCH]).score).toBe(5);
    expect(run([OFFICIAL_ATS_MATCH]).score).toBe(0);
    expect(run([OFFICIAL_ATS_MATCH, 'EXTREME_URGENCY']).score).toBe(0);
  });

  it('an untriggered note carries no points', () => {
    expect(scoring.score({ signals: [sig('EXTREME_URGENCY'), sig(OFFICIAL_ATS_MATCH, false)], degradedMode: false, extraction: null }).score).toBe(10);
  });

  it('never lowers a fee demand below 60, whatever else is present', () => {
    for (const trust of [[OFFICIAL_ATS_MATCH], [OFFICIAL_ATS_MATCH, OFFICIAL_ATS_MATCH]]) {
      const r = run(['FEE_DEMAND', ...trust]);
      expect(r.score).toBeGreaterThanOrEqual(60);
      expect(r.band).toBe('HIGH');
    }
    expect(run(['FEE_DEMAND', 'LLM_CORROBORATED_FEE', OFFICIAL_ATS_MATCH]).band).toBe('HIGH');
  });

  it.each(['AUTH_FAIL', 'FORGED_AUTH_HEADER', 'AUTH_UNVERIFIED', 'ALIGNMENT_MISMATCH', 'LOOKALIKE_DOMAIN'])('ignores the trust bonus when %s is triggered', (doubt) => {
    const withTrust = run(['EXTREME_URGENCY', doubt, OFFICIAL_ATS_MATCH]);
    const without = run(['EXTREME_URGENCY', doubt]);
    expect(withTrust.score).toBe(without.score);
    const s = withTrust.signals.find((x) => x.code === OFFICIAL_ATS_MATCH)!;
    expect(s).toMatchObject({ triggered: false, points: 0 });
    expect(s.evidence).toContain(doubt);
  });
});

describe('titleMatches', () => {
  it('matches extracted roles by token overlap and falls back to the subject', () => {
    expect(titleMatches('Senior Backend Engineer', 'Backend Engineer', '')).toBe(true);
    expect(titleMatches('Senior Backend Engineer', 'Frontend Engineer', 'Hello')).toBe(false);
    expect(titleMatches('Backend Engineer', null, 'Interview invitation for Backend Engineer')).toBe(true);
    expect(titleMatches('Engineer', null, 'Interview for Engineer role')).toBe(false); // one generic word is not enough
    expect(titleMatches('', 'Backend Engineer', 'Backend Engineer')).toBe(false);
  });
});

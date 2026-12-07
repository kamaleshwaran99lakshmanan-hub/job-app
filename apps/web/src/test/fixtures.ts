import type { AuthMeResponse, EmailListItem, EmailListResponse, RiskReportResponse } from '@job-assistant/shared';

type Sig = RiskReportResponse['signals'][number];
const sig = (code: string, label: string, severity: Sig['severity'], weight: number, triggered: boolean, evidence: string | null = null): Sig => ({
  code, label, severity, weight, triggered, points: triggered ? weight : 0, evidence,
});

export const SCAM_URL_1 = 'https://xn--mazon-3ve.com/careers/apply?id=1';
export const SCAM_URL_2 = 'https://amazon-careers-india.com/apply';

/** A HIGH scam .eml report. Signals are deliberately NOT in points order. */
export function highReport(overrides: Partial<RiskReportResponse> = {}): RiskReportResponse {
  return {
    emailId: 'email_high_1',
    reportId: 'report_high_1',
    source: 'EML',
    degradedMode: false,
    deduplicated: false,
    score: 100,
    band: 'HIGH',
    recommendedAction: 'Do not reply, click links, open attachments or pay anything. Main concerns: Fee demand.',
    summary: 'This email asks for a security deposit and pushes WhatsApp contact. Treat it as a scam.',
    parsedFields: {
      senderEmail: 'hr@talentfirst-recruit.in',
      senderDomain: 'talentfirst-recruit.in',
      replyToEmail: null,
      replyToDomain: null,
      subject: 'Congratulations - work from home offer',
      urls: [SCAM_URL_1, SCAM_URL_2],
      urlDomains: ['xn--mazon-3ve.com', 'amazon-careers-india.com'],
      claimedCompany: 'Talent First',
    },
    signals: [
      sig('EXTREME_URGENCY', 'Extreme urgency', 'MEDIUM', 10, true, 'Matched: "within 2 hours"'),
      sig('AUTH_FAIL', 'SPF/DKIM/DMARC failure', 'HIGH', 25, false, 'google reported spf=pass'),
      sig('FEE_DEMAND', 'Fee / deposit demand', 'CRITICAL', 60, true, 'Matched: "security deposit"'),
      sig('OFF_PLATFORM_CONTACT', 'WhatsApp / Telegram contact push', 'MEDIUM', 15, true, 'Matched: "WhatsApp"'),
    ],
    checkerErrors: [],
    createdAt: '2026-12-06T10:00:00.000Z',
    ...overrides,
  };
}

export function pasteReport(overrides: Partial<RiskReportResponse> = {}): RiskReportResponse {
  return highReport({
    emailId: 'email_paste_1',
    reportId: 'report_paste_1',
    source: 'PASTE',
    degradedMode: true,
    score: 65,
    summary: 'Risk score 65/100 (HIGH).',
    parsedFields: { senderEmail: 'hr@gmail.com', senderDomain: 'gmail.com', replyToEmail: null, replyToDomain: null, subject: '', urls: [], urlDomains: [], claimedCompany: null },
    signals: [
      sig('HEADER_AUTH_DISABLED', 'Header authentication', 'LOW', 0, false, 'Degraded paste mode: header checks were skipped.'),
      sig('EARLY_SENSITIVE_ID', 'Early sensitive ID request', 'HIGH', 30, true, 'Matched: "share your Aadhaar"'),
    ],
    checkerErrors: [
      { checker: 'llm-extraction', message: 'Deterministic-only scoring used: LLM unreachable: connect ECONNREFUSED' },
    ],
    ...overrides,
  });
}

export function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

export const HEALTH = { status: 'ok', service: 'api', timestamp: '2026-12-06T10:00:00.000Z' };

export function me(overrides: Partial<AuthMeResponse> = {}): AuthMeResponse {
  return {
    id: 'user_1',
    email: 'asha@example.com',
    gmailConnected: true,
    consentAcceptedAt: '2026-12-01T09:00:00.000Z',
    consentVersion: 'v1.0',
    ...overrides,
  };
}

export function listItem(overrides: Partial<EmailListItem> = {}): EmailListItem {
  return {
    emailId: 'email_1',
    reportId: 'report_1',
    source: 'GMAIL',
    sender: 'priya@acme.example',
    subject: 'Interview invitation',
    receivedAt: '2026-12-05T10:00:00.000Z',
    score: 12,
    band: 'LOW',
    claimedCompany: null,
    roleTitle: null,
    compensation: null,
    ...overrides,
  };
}

export function list(items: EmailListItem[], extra: Partial<EmailListResponse> = {}): EmailListResponse {
  return { items, total: items.length, limit: 20, offset: 0, ...extra };
}

// ---------- Module B ----------
import type { ApplicationItem, CompanyItem, JobItem, ProfileResponse } from '@job-assistant/shared';

export const company = (o: Partial<CompanyItem> = {}): CompanyItem => ({
  id: 'c1', name: 'Acme', officialDomain: 'acme.com', atsType: 'GREENHOUSE', atsBoardSlug: 'acme', careersUrl: null,
  activeJobCount: 3, lastScrapedAt: null, ...o,
} as CompanyItem);

export const job = (o: Partial<JobItem> = {}): JobItem => ({
  id: 'j1', companyId: 'c1', companyName: 'Acme', title: 'Backend Engineer', location: 'Remote', url: 'https://boards.greenhouse.io/acme/jobs/1',
  isActive: true, firstSeenAt: '2026-12-01T00:00:00.000Z', lastSeenAt: '2026-12-06T00:00:00.000Z', fitScore: 82,
  matchReason: 'Strong TypeScript and Node match.', resumeVersionId: null, applicationStatus: 'UNAPPLIED', ...o,
});

export const profile = (o: Partial<ProfileResponse> = {}): ProfileResponse => ({
  resumeVersions: [], savedAnswers: {}, targetRoles: [], locations: [], ...o,
});

export const application = (o: Partial<ApplicationItem> = {}): ApplicationItem => ({
  id: 'a1', status: 'PREFILLED', resumeVersion: 'rv1', answers: { full_name: 'Asha K' }, submittedAt: null,
  createdAt: '2026-12-05T10:00:00.000Z', updatedAt: '2026-12-06T10:00:00.000Z',
  job: { id: 'j1', title: 'Backend Engineer', location: 'Remote', url: 'https://boards.greenhouse.io/acme/jobs/1', isActive: true },
  company: { id: 'c1', name: 'Acme' }, ...o,
});

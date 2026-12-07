import { mkdtempSync, readFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type { DeterministicSignal } from '@job-assistant/shared';
import { AppModule } from '../src/app.module';
import { corsOriginCheck } from '../src/config/cors';
import { LLM_CLIENT, LLM_SETTINGS, type ChatCompletionClient, type ChatRequest, type LlmSettings } from '../src/llm/llm.types';
import { AUTH_SETTINGS, type AuthSettings } from '../src/auth/auth.types';
import { GoogleOAuthClient, type GoogleIdentity } from '../src/auth/google-oauth.client';
import { SessionService } from '../src/auth/session.service';
import { PrismaService } from '../src/prisma/prisma.service';
import { TokenCryptoService } from '../src/crypto/token-crypto.service';
import {
  GmailApiClient,
  GmailHistoryExpiredError,
  GmailMessageNotFoundError,
  GmailTokenRevokedError,
  type GmailHistoryResult,
  type GmailProfile,
} from '../src/gmail/gmail-api.client';
import { ATS_FEED_CLIENTS, type AtsFeedClient, type AtsProvider, type FeedJob } from '../src/jobs/ats-feed.client';
import { LocalDiskResumeStorage } from '../src/profile/local-disk-resume.storage';
import { RESUME_STORAGE, type ResumeStorage } from '../src/profile/resume-storage';
import { QueueService } from '../src/queue/queue.service';
import { QUEUE_SETTINGS, type QueueSendOptions, type QueueSettings } from '../src/queue/queue.types';
import request from 'supertest';
import { randomUUID } from 'node:crypto';

export const FIXTURE_DIR = path.resolve(__dirname, 'fixtures/emails');

export function fixture(name: string): Buffer {
  return readFileSync(path.join(FIXTURE_DIR, name));
}

export function triggeredCodes(signals: DeterministicSignal[]): string[] {
  return signals.filter((s) => s.triggered).map((s) => s.code).sort();
}

export function rdapResponse(daysAgo: number): Response {
  return new Response(
    JSON.stringify({ events: [{ eventAction: 'registration', eventDate: new Date(Date.now() - daysAgo * 86_400_000).toISOString() }] }),
    { status: 200, headers: { 'content-type': 'application/rdap+json' } },
  );
}

export function oldRdapResponse(): Response {
  return new Response(
    JSON.stringify({ events: [{ eventAction: 'registration', eventDate: '2015-03-01T00:00:00Z' }] }),
    { status: 200, headers: { 'content-type': 'application/rdap+json' } },
  );
}

/** Minimal in-memory stand-in for the `domainCache` / `company` Prisma delegates. */
export function fakePrisma(companies: Array<{ name: string; officialDomain: string }> = []) {
  const rows = new Map<string, Record<string, unknown>>();
  const prisma = {
    rows,
    company: { findMany: async () => companies },
    domainCache: {
      findUnique: async ({ where }: { where: { domain: string } }) => rows.get(where.domain) ?? null,
      upsert: async ({ where, create, update }: { where: { domain: string }; create: Record<string, unknown>; update: Record<string, unknown> }) => {
        const existing = rows.get(where.domain);
        rows.set(where.domain, existing ? { ...existing, ...update } : create);
      },
    },
  };
  return prisma;
}

export const EMPTY_EXTRACTION = {
  companyName: null,
  roleTitle: null,
  compensation: null,
  extractedLinks: [] as string[],
  corroboratedFlags: {
    feeOrDeposit: { detected: false, quote: null as string | null },
    sensitiveIdOrBank: { detected: false, quote: null as string | null },
    offPlatformOnly: { detected: false, quote: null as string | null },
    noInterviewOffer: { detected: false, quote: null as string | null },
    extremeUrgency: { detected: false, quote: null as string | null },
  },
};

export type FakeBehavior = (request: ChatRequest) => string | Promise<string>;

/** Scriptable stand-in for an OpenAI-compatible server. Records every request; never touches the network. */
export class FakeLlmClient implements ChatCompletionClient {
  readonly calls: ChatRequest[] = [];

  constructor(
    private readonly behavior: FakeBehavior = (req) =>
      req.response_format ? JSON.stringify(EMPTY_EXTRACTION) : 'Fake LLM summary of the evidence.',
  ) {}

  async complete(request: ChatRequest): Promise<string> {
    this.calls.push(request);
    return this.behavior(request);
  }

  get extractionCalls(): ChatRequest[] {
    return this.calls.filter((c) => c.response_format);
  }

  get summaryCalls(): ChatRequest[] {
    return this.calls.filter((c) => !c.response_format);
  }
}

export interface TestAppOptions {
  auth?: Partial<AuthSettings>;
  google?: GoogleOAuthClient;
  cors?: boolean;
  gmail?: GmailApiClient;
  /** Replaces the whole queue (no pg-boss is started). */
  queue?: QueueService;
  /** Overrides the real queue's settings, e.g. { workersEnabled: true }. */
  queueSettings?: Partial<QueueSettings>;
  /** ATS feed clients. Defaults to empty fakes, so no test app can ever reach the network. */
  atsClients?: AtsFeedClient[];
  /** Defaults to a throw-away temp directory that is removed when the app closes. */
  resumeStorage?: ResumeStorage;
}

export async function createTestApp(
  client: ChatCompletionClient,
  settings?: Partial<LlmSettings>,
  options: TestAppOptions = {},
): Promise<INestApplication> {
  const builder = Test.createTestingModule({ imports: [AppModule] }).overrideProvider(LLM_CLIENT).useValue(client);
  if (options.google) builder.overrideProvider(GoogleOAuthClient).useValue(options.google);
  builder.overrideProvider(ATS_FEED_CLIENTS).useValue(options.atsClients ?? [new FakeAtsFeedClient('GREENHOUSE'), new FakeAtsFeedClient('LEVER')]);
  const resumeDir = options.resumeStorage ? null : mkdtempSync(path.join(os.tmpdir(), 'ja-resumes-'));
  builder.overrideProvider(RESUME_STORAGE).useValue(options.resumeStorage ?? new LocalDiskResumeStorage(resumeDir as string));
  if (options.gmail) builder.overrideProvider(GmailApiClient).useValue(options.gmail);
  if (options.queue) builder.overrideProvider(QueueService).useValue(options.queue);
  if (options.queueSettings) {
    builder.overrideProvider(QUEUE_SETTINGS).useFactory({
      factory: () => ({
        connectionString: process.env.DATABASE_URL as string,
        schema: process.env.QUEUE_SCHEMA as string,
        workersEnabled: false,
        ...options.queueSettings,
      }),
    });
  }
  if (options.auth) {
    builder.overrideProvider(AUTH_SETTINGS).useFactory({
      factory: () => ({
        jwtSecret: process.env.JWT_SECRET as string,
        jwtExpiresIn: '7d',
        appWebUrl: 'http://localhost:5173',
        allowDevLogin: false,
        production: false,
        ...options.auth,
      }),
    });
  }
  if (settings) {
    builder.overrideProvider(LLM_SETTINGS).useValue({ enabled: true, model: 'test-model', timeoutMs: 15_000, ...settings });
  }
  const moduleRef = await builder.compile();
  const app = moduleRef.createNestApplication();
  if (options.cors) app.enableCors({ origin: corsOriginCheck('http://localhost:5173'), credentials: true });
  await app.init();
  if (resumeDir) {
    const close = app.close.bind(app);
    app.close = async () => {
      await close();
      await rm(resumeDir, { recursive: true, force: true });
    };
  }
  return app;
}

export const TEST_EMAIL_DOMAIN = '@p6test.local';

export interface TestUser {
  id: string;
  email: string;
  token: string;
}

/** Creates a user and a signed session JWT (no Google involved). */
export async function createUser(app: INestApplication, label = 'user'): Promise<TestUser> {
  const prisma = app.get(PrismaService);
  const email = `${label}-${randomUUID().slice(0, 8)}${TEST_EMAIL_DOMAIN}`;
  const user = await prisma.user.create({ data: { email }, select: { id: true, email: true } });
  const { token } = await app.get(SessionService).issue(user);
  return { ...user, token };
}

/** supertest client that sends the user's JWT as a Bearer token on every request. */
export function asUser(app: INestApplication, user: TestUser) {
  return request.agent(app.getHttpServer()).set('Authorization', `Bearer ${user.token}`);
}

export class FakeGoogleClient extends GoogleOAuthClient {
  codes: string[] = [];
  identity: GoogleIdentity = { email: 'someone@gmail.test', refreshToken: 'refresh-token-plaintext' };
  failWith: Error | null = null;

  constructor(configured = true) {
    super({
      clientId: configured ? 'test-client-id' : undefined,
      clientSecret: configured ? 'test-client-secret' : undefined,
      redirectUri: 'http://localhost:3001/auth/google/callback',
    });
  }

  override async exchangeCode(code: string): Promise<GoogleIdentity> {
    this.codes.push(code);
    if (this.failWith) throw this.failWith;
    return this.identity;
  }
}

const AUDIT_ACTIONS = [
  'EMAIL_CHECKED',
  'EMAIL_DELETED',
  'OAUTH_CONNECTED',
  'CONSENT_ACCEPTED',
  'GMAIL_SYNC_COMPLETED',
  'GMAIL_TOKEN_REVOKED',
  'COMPANY_ADDED',
  'COMPANY_REMOVED',
  'RESUME_UPLOADED',
  'RESUME_DELETED',
  'EXTENSION_TOKEN_ISSUED',
  'ANSWER_DRAFTED',
  'EXTENSION_OPENED',
  'EXTENSION_PREFILLED',
  'APPLICATION_SUBMITTED',
];

/** Official domains of companies created by tests all end like this. */
export const TEST_COMPANY_SUFFIX = '-p9test.com';

/** Removes only rows written by a test run: test users (cascade to emails/reports), audit rows and cached RDAP lookups. */
export async function cleanupSince(prisma: PrismaService, startedAt: Date): Promise<void> {
  await prisma.email.deleteMany({ where: { createdAt: { gte: startedAt } } });
  await prisma.user.deleteMany({ where: { email: { endsWith: TEST_EMAIL_DOMAIN } } });
  await prisma.company.deleteMany({ where: { officialDomain: { endsWith: TEST_COMPANY_SUFFIX } } });
  await prisma.user.deleteMany({ where: { email: { endsWith: '@gmail.test' } } });
  await prisma.auditLog.deleteMany({ where: { action: { in: AUDIT_ACTIONS }, createdAt: { gte: startedAt } } });
  await prisma.domainCache.deleteMany({ where: { domain: { not: 'example.com' } } });
}

// ---------- Gmail sync helpers ----------

export interface RawEmailOptions {
  from: string;
  subject: string;
  body: string;
  replyTo?: string;
  messageId?: string;
  /** Authentication-Results line stamped by the receiving server. Defaults to a passing mx.google.com verdict. */
  authResults?: string | null;
  extraHeaders?: Record<string, string>;
  date?: Date;
}

/** Builds a minimal RFC 2822 message the way Gmail's `format=raw` would deliver it. */
export function rawEmail(opts: RawEmailOptions): Buffer {
  const authResults =
    opts.authResults === undefined
      ? 'mx.google.com; dkim=pass header.i=@example.com; spf=pass smtp.mailfrom=example.com; dmarc=pass header.from=example.com'
      : opts.authResults;
  const lines = [
    ...(authResults ? [`Authentication-Results: ${authResults}`] : []),
    `From: ${opts.from}`,
    'To: me@gmail.test',
    `Subject: ${opts.subject}`,
    `Date: ${(opts.date ?? new Date()).toUTCString()}`,
    `Message-ID: <${opts.messageId ?? randomUUID()}@example.com>`,
    ...(opts.replyTo ? [`Reply-To: ${opts.replyTo}`] : []),
    ...Object.entries(opts.extraHeaders ?? {}).map(([k, v]) => `${k}: ${v}`),
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset=utf-8',
    '',
    opts.body,
  ];
  return Buffer.from(lines.join('\r\n'), 'utf8');
}

export const JOB_EMAIL = (tag: string = randomUUID()) =>
  rawEmail({
    from: 'Priya Nair <priya@acme-robotics.example>',
    subject: `Interview invitation for Backend Engineer ${tag}`,
    body: `Hello, I am a recruiter at Acme Robotics. We would like to schedule an interview for the Backend Engineer role. Reference ${tag}.`,
  });

export const PROMO_EMAIL = (tag: string = randomUUID()) =>
  rawEmail({
    from: 'Deals <offers@shopmart.example>',
    subject: `Flash sale: 50% off everything ${tag}`,
    body: 'Limited time offer. Use coupon SAVE50 at checkout. Unsubscribe any time.',
    extraHeaders: { 'List-Unsubscribe': '<mailto:unsub@shopmart.example>' },
  });

/** Scriptable Gmail API. Records every call; never touches the network. */
export class FakeGmailClient extends GmailApiClient {
  messages = new Map<string, Buffer>();
  profile: GmailProfile = { emailAddress: 'me@gmail.test', historyId: '1000' };
  /** Result of listHistory, or an error to throw. */
  history: GmailHistoryResult | Error = { messageIds: [], historyId: '1000' };
  recent: string[] = [];
  refreshError: Error | null = null;
  failingMessages = new Map<string, Error>();

  readonly refreshCalls: string[] = [];
  readonly historyCalls: string[] = [];
  readonly recentCalls: Array<{ query: string | undefined; maxResults: number | undefined }> = [];
  readonly rawCalls: string[] = [];
  profileCalls = 0;

  async refreshAccessToken(refreshToken: string): Promise<string> {
    this.refreshCalls.push(refreshToken);
    if (this.refreshError) throw this.refreshError;
    return 'fake-access-token';
  }

  async getProfile(): Promise<GmailProfile> {
    this.profileCalls++;
    return this.profile;
  }

  async listHistory(_accessToken: string, startHistoryId: string): Promise<GmailHistoryResult> {
    this.historyCalls.push(startHistoryId);
    if (this.history instanceof Error) throw this.history;
    return this.history;
  }

  async listRecentMessages(_accessToken: string, query?: string, maxResults?: number): Promise<string[]> {
    this.recentCalls.push({ query, maxResults });
    return this.recent;
  }

  async getRawMessage(_accessToken: string, messageId: string): Promise<Buffer> {
    this.rawCalls.push(messageId);
    const failure = this.failingMessages.get(messageId);
    if (failure) throw failure;
    const raw = this.messages.get(messageId);
    if (!raw) throw new GmailMessageNotFoundError();
    return raw;
  }

  add(id: string, raw: Buffer): string {
    this.messages.set(id, raw);
    return id;
  }
}

export { GmailHistoryExpiredError, GmailTokenRevokedError };

/** Stand-in for QueueService that records sends and never starts pg-boss. */
export class FakeQueueService {
  workersEnabled = false;
  readonly sent: Array<{ queue: string; data: object; options: QueueSendOptions }> = [];
  /** Keys currently "waiting": a repeat send with the same singletonKey returns null like pg-boss's short policy. */
  private readonly waiting = new Set<string>();

  async declare(): Promise<void> {}
  async onModuleInit(): Promise<void> {}
  async onModuleDestroy(): Promise<void> {}
  async work(): Promise<void> {}
  async schedule(): Promise<void> {}

  async send(queue: string, data: object, options: QueueSendOptions = {}): Promise<string | null> {
    this.sent.push({ queue, data, options });
    if (options.singletonKey) {
      if (this.waiting.has(options.singletonKey)) return null;
      this.waiting.add(options.singletonKey);
    }
    return `job-${this.sent.length}`;
  }
}

/** Gives a user an encrypted refresh token and (optionally) consent, like a finished OAuth + consent flow. */
export async function connectGmail(
  app: INestApplication,
  user: { id: string },
  opts: { consent?: boolean; refreshToken?: string; historyId?: string | null } = {},
): Promise<string> {
  const refreshToken = opts.refreshToken ?? `1//refresh-${randomUUID()}`;
  const enc = await app.get(TokenCryptoService).encrypt(refreshToken);
  await app.get(PrismaService).user.update({
    where: { id: user.id },
    data: {
      tokenCiphertext: enc.ciphertext,
      tokenIv: enc.iv,
      tokenTag: enc.tag,
      tokenKeyVersion: enc.keyVersion,
      gmailHistoryId: opts.historyId ?? null,
      ...(opts.consent === false ? {} : { consentAcceptedAt: new Date(), consentVersion: 'v1.0' }),
    },
  });
  return refreshToken;
}

// ---------- Module B helpers ----------

/** Scriptable ATS feed. Records every fetch; never touches the network. */
export class FakeAtsFeedClient implements AtsFeedClient {
  jobs: FeedJob[] = [];
  error: Error | null = null;
  /** Resolves after this long (set above the 3 s cross-check budget to test timeouts). */
  delayMs = 0;
  readonly calls: string[] = [];

  constructor(readonly provider: AtsProvider) {}

  async fetchJobs(boardSlug: string): Promise<FeedJob[]> {
    this.calls.push(boardSlug);
    if (this.delayMs > 0) await new Promise((r) => setTimeout(r, this.delayMs));
    if (this.error) throw this.error;
    return this.jobs.map((j) => ({ ...j }));
  }
}

export function feedJob(externalId: string, title: string, over: Partial<FeedJob> = {}): FeedJob {
  return {
    externalId,
    title,
    location: 'Bengaluru, India',
    url: `https://boards.example.com/jobs/${externalId}`,
    description: `We are hiring a ${title}. You will build and ship software.`,
    ...over,
  };
}

/** A real, parseable one-page PDF containing `text` (hand-built, so no PDF library is needed in tests). */
export function makePdf(text: string): Buffer {
  const stream = `BT /F1 12 Tf 72 700 Td (${text.replace(/[()\\]/g, '')}) Tj ET`;
  const objects = [
    '<</Type/Catalog/Pages 2 0 R>>',
    '<</Type/Pages/Kids[3 0 R]/Count 1>>',
    '<</Type/Page/Parent 2 0 R/MediaBox[0 0 612 792]/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>>>',
    `<</Length ${stream.length}>>\nstream\n${stream}\nendstream`,
    '<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>',
  ];
  let body = '%PDF-1.4\n';
  const offsets: number[] = [];
  objects.forEach((obj, i) => {
    offsets.push(body.length);
    body += `${i + 1} 0 obj\n${obj}\nendobj\n`;
  });
  const xref = body.length;
  body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const o of offsets) body += `${String(o).padStart(10, '0')} 00000 n \n`;
  body += `trailer\n<</Size ${objects.length + 1}/Root 1 0 R>>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(body, 'latin1');
}

export const COMPANY_DOMAIN = (label = 'acme') => `${label}-${randomUUID().slice(0, 6)}${TEST_COMPANY_SUFFIX}`;

/** Creates a company (global) and links it to the user directly in the database. */
export async function seedCompany(
  app: INestApplication,
  user: { id: string },
  over: { name?: string; atsType?: 'GREENHOUSE' | 'LEVER' | 'UNKNOWN'; slug?: string | null; domain?: string; lastScrapedAt?: Date | null } = {},
) {
  const prisma = app.get(PrismaService);
  const company = await prisma.company.create({
    data: {
      name: over.name ?? 'Acme Robotics',
      officialDomain: over.domain ?? COMPANY_DOMAIN(),
      atsType: over.atsType ?? 'GREENHOUSE',
      atsBoardSlug: over.slug === undefined ? 'acme' : over.slug,
      lastScrapedAt: over.lastScrapedAt ?? null,
    },
  });
  await prisma.userTargetCompany.create({ data: { userId: user.id, companyId: company.id } });
  return company;
}

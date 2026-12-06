import { readFileSync } from 'node:fs';
import path from 'node:path';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type { DeterministicSignal } from '@job-assistant/shared';
import { AppModule } from '../src/app.module';
import { LLM_CLIENT, LLM_SETTINGS, type ChatCompletionClient, type ChatRequest, type LlmSettings } from '../src/llm/llm.types';
import { AUTH_SETTINGS, type AuthSettings } from '../src/auth/auth.types';
import { GoogleOAuthClient, type GoogleIdentity } from '../src/auth/google-oauth.client';
import { SessionService } from '../src/auth/session.service';
import { PrismaService } from '../src/prisma/prisma.service';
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
}

export async function createTestApp(
  client: ChatCompletionClient,
  settings?: Partial<LlmSettings>,
  options: TestAppOptions = {},
): Promise<INestApplication> {
  const builder = Test.createTestingModule({ imports: [AppModule] }).overrideProvider(LLM_CLIENT).useValue(client);
  if (options.google) builder.overrideProvider(GoogleOAuthClient).useValue(options.google);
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
  if (options.cors) app.enableCors({ origin: 'http://localhost:5173', credentials: true });
  await app.init();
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

const AUDIT_ACTIONS = ['EMAIL_CHECKED', 'EMAIL_DELETED', 'OAUTH_CONNECTED', 'CONSENT_ACCEPTED'];

/** Removes only rows written by a test run: test users (cascade to emails/reports), audit rows and cached RDAP lookups. */
export async function cleanupSince(prisma: PrismaService, startedAt: Date): Promise<void> {
  await prisma.email.deleteMany({ where: { createdAt: { gte: startedAt } } });
  await prisma.user.deleteMany({ where: { email: { endsWith: TEST_EMAIL_DOMAIN } } });
  await prisma.user.deleteMany({ where: { email: { endsWith: '@gmail.test' } } });
  await prisma.auditLog.deleteMany({ where: { action: { in: AUDIT_ACTIONS }, createdAt: { gte: startedAt } } });
  await prisma.domainCache.deleteMany({ where: { domain: { not: 'example.com' } } });
}

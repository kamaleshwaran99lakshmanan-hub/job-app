import { readFileSync } from 'node:fs';
import path from 'node:path';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type { DeterministicSignal } from '@job-assistant/shared';
import { AppModule } from '../src/app.module';
import { LLM_CLIENT, LLM_SETTINGS, type ChatCompletionClient, type ChatRequest, type LlmSettings } from '../src/llm/llm.types';
import type { PrismaService } from '../src/prisma/prisma.service';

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

export async function createTestApp(
  client: ChatCompletionClient,
  settings?: Partial<LlmSettings>,
): Promise<INestApplication> {
  const builder = Test.createTestingModule({ imports: [AppModule] }).overrideProvider(LLM_CLIENT).useValue(client);
  if (settings) {
    builder.overrideProvider(LLM_SETTINGS).useValue({ enabled: true, model: 'test-model', timeoutMs: 15_000, ...settings });
  }
  const moduleRef = await builder.compile();
  const app = moduleRef.createNestApplication();
  await app.init();
  return app;
}

/** Removes only rows written by a test run (emails cascade to risk_reports) and the cached RDAP rows. */
export async function cleanupSince(prisma: PrismaService, startedAt: Date): Promise<void> {
  await prisma.email.deleteMany({ where: { createdAt: { gte: startedAt } } });
  await prisma.auditLog.deleteMany({ where: { action: 'EMAIL_CHECKED', createdAt: { gte: startedAt } } });
  await prisma.domainCache.deleteMany({ where: { domain: { not: 'example.com' } } });
}

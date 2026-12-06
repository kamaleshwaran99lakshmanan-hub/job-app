import { readFileSync } from 'node:fs';
import path from 'node:path';
import type { DeterministicSignal } from '@job-assistant/shared';

export const FIXTURE_DIR = path.resolve(__dirname, 'fixtures/emails');

export function fixture(name: string): Buffer {
  return readFileSync(path.join(FIXTURE_DIR, name));
}

export function triggeredCodes(signals: DeterministicSignal[]): string[] {
  return signals.filter((s) => s.triggered).map((s) => s.code).sort();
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

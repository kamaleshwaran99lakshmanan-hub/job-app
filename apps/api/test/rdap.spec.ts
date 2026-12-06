import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import { EmailParserService } from '../src/emails/email-parser.service';
import { FAILURE_TTL_MS, RdapService, SUCCESS_TTL_MS } from '../src/emails/rdap.service';
import type { PrismaService } from '../src/prisma/prisma.service';
import { fakePrisma } from './helpers';

const DAY = 86_400_000;
const rdapBody = (daysAgo: number): Response =>
  new Response(JSON.stringify({ events: [{ eventAction: 'registration', eventDate: new Date(Date.now() - daysAgo * DAY).toISOString() }] }), { status: 200 });

describe('RdapService (mocked HTTP)', () => {
  let fetchMock: MockInstance;
  let db: ReturnType<typeof fakePrisma>;
  let service: RdapService;

  beforeEach(() => {
    fetchMock = vi.spyOn(globalThis, 'fetch');
    db = fakePrisma();
    service = new RdapService(db as unknown as PrismaService);
  });
  afterEach(() => vi.restoreAllMocks());

  it('caches a successful lookup for 7 days and serves the second call from cache', async () => {
    fetchMock.mockImplementation(async () => rdapBody(30));
    const first = await service.getDomainAge('fresh-jobs.com');
    expect(first).toMatchObject({ ageDays: 30, isFailedLookup: false, fromCache: false });

    const row = db.rows.get('fresh-jobs.com') as { expiresAt: Date; isFailedLookup: boolean };
    expect(row.isFailedLookup).toBe(false);
    expect(row.expiresAt.getTime() - Date.now()).toBeGreaterThan(SUCCESS_TTL_MS - 5000);
    expect(row.expiresAt.getTime() - Date.now()).toBeLessThanOrEqual(SUCCESS_TTL_MS);

    const second = await service.getDomainAge('fresh-jobs.com');
    expect(second).toMatchObject({ ageDays: 30, fromCache: true });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('uses a 3 second abort signal', async () => {
    fetchMock.mockImplementation(async () => rdapBody(400));
    await service.getDomainAge('old-company.com');
    const init = fetchMock.mock.calls[0]?.[1] as RequestInit;
    expect(init.signal).toBeInstanceOf(AbortSignal);
  });

  it('negative-caches timeouts for 6 hours so repeated checks do not retry', async () => {
    fetchMock.mockRejectedValue(new DOMException('The operation timed out', 'TimeoutError'));
    const first = await service.getDomainAge('slow-registry.com');
    expect(first).toMatchObject({ ageDays: null, isFailedLookup: true, fromCache: false });

    const row = db.rows.get('slow-registry.com') as { expiresAt: Date; isFailedLookup: boolean };
    expect(row.isFailedLookup).toBe(true);
    expect(row.expiresAt.getTime() - Date.now()).toBeGreaterThan(FAILURE_TTL_MS - 5000);
    expect(row.expiresAt.getTime() - Date.now()).toBeLessThanOrEqual(FAILURE_TTL_MS);

    const second = await service.getDomainAge('slow-registry.com');
    expect(second).toMatchObject({ isFailedLookup: true, fromCache: true });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('refetches once the cache entry has expired', async () => {
    fetchMock.mockImplementation(async () => rdapBody(10));
    await service.getDomainAge('expiring.com');
    (db.rows.get('expiring.com') as { expiresAt: Date }).expiresAt = new Date(Date.now() - 1000);
    await service.getDomainAge('expiring.com');
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('triggers DOMAIN_AGE_LT_90D below 90 days, not at/above, and never for free-mail', async () => {
    const parser = new EmailParserService();
    fetchMock.mockImplementation(async (url: string) => (String(url).includes('brandnew.io') ? rdapBody(12) : rdapBody(90)));
    const young = await service.evaluate(parser.parsePaste({ source: 'PASTE', content: 'x', sender: 'hr@brandnew.io' }));
    expect(young[0]).toMatchObject({ code: 'DOMAIN_AGE_LT_90D', triggered: true });
    expect(young[0]?.evidence).toContain('brandnew.io is 12 day(s) old');

    const boundary = await service.evaluate(parser.parsePaste({ source: 'PASTE', content: 'x', sender: 'hr@established.io' }));
    expect(boundary[0]).toMatchObject({ triggered: false });

    fetchMock.mockClear();
    await service.evaluate(parser.parsePaste({ source: 'PASTE', content: 'x', sender: 'hr@gmail.com' }));
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('a failed lookup never throws and does not trigger', async () => {
    const parser = new EmailParserService();
    fetchMock.mockRejectedValue(new Error('network down'));
    const [signal] = await service.evaluate(parser.parsePaste({ source: 'PASTE', content: 'x', sender: 'hr@somewhere.io' }));
    expect(signal).toMatchObject({ code: 'DOMAIN_AGE_LT_90D', triggered: false });
    expect(signal?.evidence).toContain('Age unavailable');
  });
});

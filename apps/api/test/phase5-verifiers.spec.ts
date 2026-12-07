import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import { CompanyRegistryService, REGISTRY_CACHE_TTL_MS, normalizeCompanyName, parseRegistryBody } from '../src/emails/company-registry.service';
import type { ParsedEmail } from '../src/emails/email.types';
import { CheckerUnavailableError } from '../src/emails/external-check.util';
import { LinkReputationService, MAX_LINKS } from '../src/emails/link-reputation.service';
import { RiskScoringService } from '../src/emails/risk-scoring.service';
import { makeSignal } from '../src/emails/signal.util';
import type { PrismaService } from '../src/prisma/prisma.service';
import { fakePrisma } from './helpers';

const email = (urls: string[] = [], from = 'hr@acme-hiring.example'): ParsedEmail => ({
  source: 'PASTE', degradedMode: false, contentHash: 'h', headers: [], from: { name: null, address: from }, replyTo: null, returnPath: null,
  subject: 's', date: null, bodyText: 'b', urls, attachmentsStripped: 0,
});
const json = (body: unknown, status = 200): Response => new Response(JSON.stringify(body), { status });
const scorer = new RiskScoringService();
const score = (signals: ReturnType<typeof makeSignal>[]) => scorer.score({ signals, degradedMode: false, extraction: null });

let fetchMock: MockInstance;
beforeEach(() => {
  fetchMock = vi.spyOn(globalThis, 'fetch');
});
afterEach(() => vi.restoreAllMocks());

describe('LinkReputationService', () => {
  const make = (settings: ConstructorParameters<typeof LinkReputationService>[1], db = fakePrisma()) => ({ db, svc: new LinkReputationService(db as unknown as PrismaService, settings) });

  it('is disabled without API keys: no signal, no network', async () => {
    const { svc } = make({});
    expect(svc.enabled).toBe(false);
    expect(await svc.evaluate(email(['https://evil.example/x']))).toEqual([]);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('raises MALICIOUS_LINK (HIGH, +45) for a Safe Browsing match and lifts the score', async () => {
    fetchMock.mockImplementation(async () => json({ matches: [{ threatType: 'SOCIAL_ENGINEERING', threat: { url: 'https://evil.example/apply' } }] }));
    const { svc } = make({ safeBrowsingApiKey: 'k' });
    const signals = await svc.evaluate(email(['https://evil.example/apply', 'https://ok.example/']));
    expect(signals).toHaveLength(1);
    expect(signals[0]).toMatchObject({ code: 'MALICIOUS_LINK', severity: 'HIGH', triggered: true, points: 45 });
    expect(signals[0]?.evidence).toContain('evil.example/apply');
    expect(score(signals).score).toBe(45);
    expect(score([]).score).toBe(0);
  });

  it('does not flag clean links, and never leaks the API key into the evidence or errors', async () => {
    fetchMock.mockImplementation(async () => json({}));
    const { svc } = make({ safeBrowsingApiKey: 'secret-key' });
    const [signal] = await svc.evaluate(email(['https://fine.example/']));
    expect(signal).toMatchObject({ triggered: false, points: 0 });
    fetchMock.mockImplementation(async () => json({}, 403));
    const { svc: svc2 } = make({ safeBrowsingApiKey: 'secret-key' });
    const err = await svc2.evaluate(email(['https://x.example/'])).catch((e: Error) => e);
    expect(err).toBeInstanceOf(CheckerUnavailableError);
    expect((err as Error).message).not.toContain('secret-key');
  });

  it('flags via VirusTotal and treats 404 as no verdict', async () => {
    fetchMock.mockImplementation(async (url) =>
      String(url).endsWith(Buffer.from('https://bad.example/').toString('base64url'))
        ? json({ data: { attributes: { last_analysis_stats: { malicious: 3, suspicious: 0 } } } })
        : json({}, 404),
    );
    const { svc } = make({ virusTotalApiKey: 'vt' });
    const [signal] = await svc.evaluate(email(['https://bad.example/', 'https://unknown.example/']));
    expect(signal?.triggered).toBe(true);
    expect(signal?.evidence).toContain('VirusTotal');
    expect(signal?.evidence).not.toContain('unknown.example');
  });

  it('checks at most 10 unique http(s) URLs', async () => {
    fetchMock.mockImplementation(async () => json({}));
    const { svc } = make({ safeBrowsingApiKey: 'k' });
    const urls = [...Array.from({ length: 25 }, (_, i) => `https://u${i % 15}.example/`), 'mailto:x@y.z'];
    await svc.evaluate(email(urls));
    const body = JSON.parse(String((fetchMock.mock.calls[0]?.[1] as RequestInit).body));
    expect(body.threatInfo.threatEntries).toHaveLength(MAX_LINKS);
    expect(new Set(body.threatInfo.threatEntries.map((e: { url: string }) => e.url)).size).toBe(MAX_LINKS);
  });

  it('serves repeat checks from the PostgreSQL cache', async () => {
    fetchMock.mockImplementation(async () => json({ matches: [{ threatType: 'MALWARE', threat: { url: 'https://evil.example/' } }] }));
    const { svc, db } = make({ safeBrowsingApiKey: 'k' });
    await svc.evaluate(email(['https://evil.example/']));
    const [signal] = await svc.evaluate(email(['https://evil.example/']));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(signal?.triggered).toBe(true);
    expect([...db.rows.keys()].some((k) => k.startsWith('linkrep:'))).toBe(true);
  });

  it('degrades gracefully on timeout: rejects as unavailable within budget, nothing hangs', async () => {
    fetchMock.mockImplementation((_u, init) => new Promise((_res, rej) => (init?.signal as AbortSignal).addEventListener('abort', () => rej(new DOMException('aborted', 'AbortError')))));
    const { svc } = make({ safeBrowsingApiKey: 'k', timeoutMs: 40 });
    const started = Date.now();
    await expect(svc.evaluate(email(['https://slow.example/']))).rejects.toThrow(/timed out after 40 ms/);
    expect(Date.now() - started).toBeLessThan(1000);
  });

  it('does not cache a clean verdict when one provider is down', async () => {
    fetchMock.mockImplementation(async (url) => (String(url).includes('safebrowsing') ? json({}) : json({}, 500)));
    const { svc, db } = make({ safeBrowsingApiKey: 'k', virusTotalApiKey: 'v' });
    const [signal] = await svc.evaluate(email(['https://a.example/']));
    expect(signal?.triggered).toBe(false);
    expect(db.rows.size).toBe(0);
  });
});

describe('CompanyRegistryService', () => {
  const settings = { apiUrl: 'https://registry.example/search', apiKey: 'rk', provider: 'surepass' as const };
  const make = (s: ConstructorParameters<typeof CompanyRegistryService>[1] = settings, companies: Array<{ name: string; officialDomain: string }> = []) => {
    const db = fakePrisma(companies);
    return { db, svc: new CompanyRegistryService(db as unknown as PrismaService, s) };
  };

  it('is disabled cleanly when REGISTRY_API_URL/KEY are unset', async () => {
    const { svc } = make({});
    expect(svc.enabled).toBe(false);
    expect(await svc.evaluate(email(), 'Acme Pvt Ltd')).toEqual([]);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('emits COMPANY_REGISTRY_VERIFIED (-10) and caches the answer for 30 days (cache hit on 2nd call)', async () => {
    fetchMock.mockImplementation(async () => json({ data: [{ company_name: 'ACME PRIVATE LIMITED', cin: 'U12345MH2010PTC123456' }] }));
    const { svc, db } = make();
    const first = await svc.evaluate(email(), 'Acme Pvt. Ltd.');
    expect(first[0]).toMatchObject({ code: 'COMPANY_REGISTRY_VERIFIED', triggered: true, points: -10 });
    expect(first[0]?.evidence).toContain('U12345MH2010PTC123456');
    const second = await svc.evaluate(email(), 'ACME');
    expect(second[0]?.triggered).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const row = db.rows.get('registry:acme') as { expiresAt: Date; flags: { found: boolean } };
    expect(row.flags.found).toBe(true);
    expect(row.expiresAt.getTime() - Date.now()).toBeGreaterThan(REGISTRY_CACHE_TTL_MS - 5000);
  });

  it('emits COMPANY_REGISTRY_NOT_FOUND (+15) only when the company is not in verified companies', async () => {
    fetchMock.mockImplementation(async () => json({ found: false }));
    const unknown = await make().svc.evaluate(email(), 'Ghost Hiring Co');
    expect(unknown[0]).toMatchObject({ code: 'COMPANY_REGISTRY_NOT_FOUND', triggered: true, points: 15 });

    const byName = await make(settings, [{ name: 'Ghost Hiring Co', officialDomain: 'ghost.example' }]).svc.evaluate(email(), 'Ghost Hiring Co');
    expect(byName[0]).toMatchObject({ triggered: false, points: 0 });
    const byDomain = await make(settings, [{ name: 'Other', officialDomain: 'acme-hiring.example' }]).svc.evaluate(email(), 'Ghost Hiring Co');
    expect(byDomain[0]?.triggered).toBe(false);
  });

  it('degrades gracefully when the registry fails or times out', async () => {
    fetchMock.mockImplementation(async () => json({}, 500));
    await expect(make().svc.evaluate(email(), 'Acme')).rejects.toBeInstanceOf(CheckerUnavailableError);
    fetchMock.mockImplementation((_u, init) => new Promise((_r, rej) => (init?.signal as AbortSignal).addEventListener('abort', () => rej(new Error('abort')))));
    await expect(make({ ...settings, timeoutMs: 30 }).svc.evaluate(email(), 'Acme')).rejects.toThrow(/timed out/);
  });

  it('never downgrades a FEE_DEMAND below HIGH, and is ignored when a link is malicious', () => {
    const fee = makeSignal({ code: 'FEE_DEMAND', label: 'fee', severity: 'CRITICAL', triggered: true });
    const verified = makeSignal({ code: 'COMPANY_REGISTRY_VERIFIED', label: 'v', severity: 'LOW', triggered: true });
    const withFee = score([fee, verified]);
    expect(withFee.score).toBe(60);
    expect(withFee.band).toBe('HIGH');

    const bad = makeSignal({ code: 'MALICIOUS_LINK', label: 'm', severity: 'HIGH', triggered: true });
    const gated = score([bad, verified]);
    expect(gated.score).toBe(45);
    expect(gated.signals.find((s) => s.code === 'COMPANY_REGISTRY_VERIFIED')).toMatchObject({ triggered: false, points: 0 });
  });

  it('parses common registry response shapes', () => {
    expect(parseRegistryBody({ found: true, data: { name: 'X' } }).found).toBe(true);
    expect(parseRegistryBody({ results: [] }).found).toBe(false);
    expect(parseRegistryBody({ data: { gstin: '29ABCDE1234F1Z5', legal_name: 'X LTD' } })).toMatchObject({ found: true, registrationId: '29ABCDE1234F1Z5' });
    expect(parseRegistryBody(null).found).toBe(false);
    expect(normalizeCompanyName('Acme Pvt. Ltd.')).toBe('acme');
  });
});

import { createHash } from 'node:crypto';
import { Inject, Injectable, Logger } from '@nestjs/common';
import type { DeterministicSignal } from '@job-assistant/shared';
import { PrismaService } from '../prisma/prisma.service';
import type { ParsedEmail } from './email.types';
import { EXTERNAL_CHECK_TIMEOUT_MS, withDeadline } from './external-check.util';
import { makeSignal } from './signal.util';

export const MAX_LINKS = 10;
/** Reputation changes quickly, so a verdict is only trusted for a few hours. */
export const LINK_CACHE_TTL_MS = 6 * 60 * 60 * 1000;
export const SAFE_BROWSING_ENDPOINT = 'https://safebrowsing.googleapis.com/v4/threatMatches:find';
export const VIRUSTOTAL_ENDPOINT = 'https://www.virustotal.com/api/v3/urls/';

export interface LinkReputationSettings {
  safeBrowsingApiKey?: string;
  virusTotalApiKey?: string;
  timeoutMs?: number;
}
export const LINK_REPUTATION_SETTINGS = Symbol('LINK_REPUTATION_SETTINGS');

interface Verdict {
  flagged: boolean;
  source: string | null;
  threat: string | null;
}

const cacheKey = (url: string): string => `linkrep:${createHash('sha256').update(url).digest('hex').slice(0, 40)}`;
const vtId = (url: string): string => Buffer.from(url).toString('base64url');

/** Unique http(s) URLs, in order, capped. */
export function pickUrls(urls: string[]): string[] {
  const out: string[] = [];
  for (const u of urls) {
    if (!/^https?:\/\//i.test(u) || out.includes(u)) continue;
    out.push(u);
    if (out.length === MAX_LINKS) break;
  }
  return out;
}

@Injectable()
export class LinkReputationService {
  private readonly logger = new Logger(LinkReputationService.name);

  constructor(
    private readonly prisma: PrismaService,
    @Inject(LINK_REPUTATION_SETTINGS) private readonly settings: LinkReputationSettings,
  ) {}

  get enabled(): boolean {
    return Boolean(this.settings.safeBrowsingApiKey || this.settings.virusTotalApiKey);
  }

  /**
   * Disabled (no keys) -> []. Timeout or provider failure -> rejects with CheckerUnavailableError so the
   * report records the checker as degraded; the email check itself still succeeds.
   */
  async evaluate(email: ParsedEmail): Promise<DeterministicSignal[]> {
    if (!this.enabled) return [];
    const urls = pickUrls(email.urls);
    if (urls.length === 0) return [];

    const verdicts = await withDeadline('Link reputation', this.settings.timeoutMs ?? EXTERNAL_CHECK_TIMEOUT_MS, (signal) => this.verdicts(urls, signal));
    const flagged = urls.filter((u) => verdicts.get(u)?.flagged);
    return [
      makeSignal({
        code: 'MALICIOUS_LINK',
        label: 'Link flagged as malicious or phishing',
        severity: 'HIGH',
        triggered: flagged.length > 0,
        evidence: flagged.length
          ? flagged.map((u) => `${u.slice(0, 120)} (${verdicts.get(u)?.source}: ${verdicts.get(u)?.threat ?? 'flagged'})`).join('; ')
          : null,
      }),
    ];
  }

  private async verdicts(urls: string[], signal: AbortSignal): Promise<Map<string, Verdict>> {
    const result = new Map<string, Verdict>();
    const missing: string[] = [];
    const now = Date.now();
    await Promise.all(
      urls.map(async (u) => {
        const hit = await this.readCache(u, now);
        if (hit) result.set(u, hit);
        else missing.push(u);
      }),
    );
    if (missing.length === 0) return result;

    const fresh = new Map<string, Verdict>(missing.map((u) => [u, { flagged: false, source: null, threat: null }]));
    const providers: Array<Promise<void>> = [];
    if (this.settings.safeBrowsingApiKey) providers.push(this.safeBrowsing(missing, fresh, signal));
    if (this.settings.virusTotalApiKey) providers.push(...missing.map((u) => this.virusTotal(u, fresh, signal)));
    const outcomes = await Promise.allSettled(providers);
    const failures = outcomes.filter((o): o is PromiseRejectedResult => o.status === 'rejected');
    // Every provider failed: report degradation instead of an unverified "clean".
    if (failures.length === outcomes.length) throw failures[0]?.reason instanceof Error ? failures[0].reason : new Error('all providers failed');
    for (const f of failures) this.logger.warn(`Link reputation provider failed: ${f.reason instanceof Error ? f.reason.message : String(f.reason)}`);

    await Promise.all(
      [...fresh].map(async ([u, v]) => {
        result.set(u, v);
        // A partial outage must not cache a clean verdict it could not actually establish.
        if (failures.length === 0 || v.flagged) await this.writeCache(u, v, now);
      }),
    );
    return result;
  }

  private async safeBrowsing(urls: string[], out: Map<string, Verdict>, signal: AbortSignal): Promise<void> {
    const res = await fetch(`${SAFE_BROWSING_ENDPOINT}?key=${encodeURIComponent(this.settings.safeBrowsingApiKey ?? '')}`, {
      method: 'POST',
      signal,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        client: { clientId: 'job-assistant', clientVersion: '1.0.0' },
        threatInfo: {
          threatTypes: ['MALWARE', 'SOCIAL_ENGINEERING', 'UNWANTED_SOFTWARE', 'POTENTIALLY_HARMFUL_APPLICATION'],
          platformTypes: ['ANY_PLATFORM'],
          threatEntryTypes: ['URL'],
          threatEntries: urls.map((url) => ({ url })),
        },
      }),
    });
    // Never include the request URL in errors: it carries the API key.
    if (!res.ok) throw new Error(`Safe Browsing HTTP ${res.status}`);
    const body = (await res.json()) as { matches?: Array<{ threatType?: string; threat?: { url?: string } }> };
    for (const m of body.matches ?? []) {
      const url = m.threat?.url;
      if (url && out.has(url)) out.set(url, { flagged: true, source: 'Google Safe Browsing', threat: m.threatType ?? null });
    }
  }

  private async virusTotal(url: string, out: Map<string, Verdict>, signal: AbortSignal): Promise<void> {
    const res = await fetch(`${VIRUSTOTAL_ENDPOINT}${vtId(url)}`, { signal, headers: { 'x-apikey': this.settings.virusTotalApiKey ?? '' } });
    if (res.status === 404) return; // never seen by VirusTotal: no verdict, not a failure
    if (!res.ok) throw new Error(`VirusTotal HTTP ${res.status}`);
    const body = (await res.json()) as { data?: { attributes?: { last_analysis_stats?: { malicious?: number; suspicious?: number } } } };
    const stats = body.data?.attributes?.last_analysis_stats;
    const bad = (stats?.malicious ?? 0) + (stats?.suspicious ?? 0);
    const prev = out.get(url);
    if (bad > 0 && !prev?.flagged) out.set(url, { flagged: true, source: 'VirusTotal', threat: `${bad} engine(s) flagged it` });
  }

  private async readCache(url: string, now: number): Promise<Verdict | null> {
    try {
      const row = await this.prisma.domainCache.findUnique({ where: { domain: cacheKey(url) } });
      if (!row || row.expiresAt.getTime() <= now) return null;
      const flags = row.flags as Partial<Verdict> | null;
      return { flagged: flags?.flagged === true, source: flags?.source ?? null, threat: flags?.threat ?? null };
    } catch (err) {
      this.logger.warn(`link cache read failed: ${String(err)}`);
      return null;
    }
  }

  private async writeCache(url: string, v: Verdict, now: number): Promise<void> {
    const data = { ageDays: null, isFailedLookup: false, flags: { ...v }, checkedAt: new Date(now), expiresAt: new Date(now + LINK_CACHE_TTL_MS) };
    try {
      await this.prisma.domainCache.upsert({ where: { domain: cacheKey(url) }, update: data, create: { domain: cacheKey(url), ...data } });
    } catch (err) {
      this.logger.warn(`link cache write failed: ${String(err)}`);
    }
  }
}

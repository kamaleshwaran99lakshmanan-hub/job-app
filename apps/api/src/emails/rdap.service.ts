import { Injectable, Logger } from '@nestjs/common';
import type { DeterministicSignal } from '@job-assistant/shared';
import { PrismaService } from '../prisma/prisma.service';
import type { ParsedEmail } from './email.types';
import { domainOfAddress, isFreeMailDomain, registrableDomain } from './domain.util';
import { makeSignal } from './signal.util';

export const RDAP_ENDPOINT = 'https://rdap.org/domain/';
export const RDAP_TIMEOUT_MS = 3000;
export const SUCCESS_TTL_MS = 7 * 24 * 60 * 60 * 1000;
export const FAILURE_TTL_MS = 6 * 60 * 60 * 1000;
export const NEW_DOMAIN_DAYS = 90;
const MAX_DOMAINS = 5;

export interface DomainAgeResult {
  domain: string;
  ageDays: number | null;
  isFailedLookup: boolean;
  fromCache: boolean;
}

@Injectable()
export class RdapService {
  private readonly logger = new Logger(RdapService.name);

  constructor(private readonly prisma: PrismaService) {}

  async getDomainAge(domain: string): Promise<DomainAgeResult> {
    const key = domain.toLowerCase();
    try {
      const cached = await this.prisma.domainCache.findUnique({ where: { domain: key } });
      if (cached && cached.expiresAt.getTime() > Date.now()) {
        return { domain: key, ageDays: cached.ageDays, isFailedLookup: cached.isFailedLookup, fromCache: true };
      }
    } catch (err) {
      this.logger.warn(`domain_cache read failed for ${key}: ${String(err)}`);
    }

    let ageDays: number | null = null;
    let failed = false;
    try {
      ageDays = await this.fetchAgeDays(key);
    } catch (err) {
      failed = true;
      this.logger.warn(`RDAP lookup failed for ${key}: ${err instanceof Error ? err.message : String(err)}`);
    }

    const ttl = failed ? FAILURE_TTL_MS : SUCCESS_TTL_MS;
    const now = Date.now();
    try {
      await this.prisma.domainCache.upsert({
        where: { domain: key },
        update: { ageDays, isFailedLookup: failed, flags: [], checkedAt: new Date(now), expiresAt: new Date(now + ttl) },
        create: { domain: key, ageDays, isFailedLookup: failed, flags: [], checkedAt: new Date(now), expiresAt: new Date(now + ttl) },
      });
    } catch (err) {
      this.logger.warn(`domain_cache write failed for ${key}: ${String(err)}`);
    }
    return { domain: key, ageDays, isFailedLookup: failed, fromCache: false };
  }

  private async fetchAgeDays(domain: string): Promise<number> {
    const res = await fetch(`${RDAP_ENDPOINT}${encodeURIComponent(domain)}`, {
      signal: AbortSignal.timeout(RDAP_TIMEOUT_MS),
      headers: { accept: 'application/rdap+json, application/json' },
      redirect: 'follow',
    });
    if (!res.ok) throw new Error(`RDAP HTTP ${res.status}`);
    const body = (await res.json()) as { events?: Array<{ eventAction?: string; eventDate?: string }> };
    const reg = body.events?.find((e) => e.eventAction === 'registration')?.eventDate;
    const ts = reg ? Date.parse(reg) : NaN;
    if (Number.isNaN(ts)) throw new Error('RDAP response has no registration date');
    return Math.max(0, Math.floor((Date.now() - ts) / 86_400_000));
  }

  async evaluate(email: ParsedEmail): Promise<DeterministicSignal[]> {
    const links = email.urls.map((u) => {
      try {
        return registrableDomain(new URL(u).hostname);
      } catch {
        return null;
      }
    });
    const domains = [
      ...new Set(
        [domainOfAddress(email.from.address), domainOfAddress(email.replyTo?.address), ...links].filter(
          (d): d is string => !!d && !isFreeMailDomain(d) && d.includes('.'),
        ),
      ),
    ].slice(0, MAX_DOMAINS);

    const results = await Promise.all(domains.map((d) => this.getDomainAge(d)));
    const young = results.filter((r) => r.ageDays !== null && r.ageDays < NEW_DOMAIN_DAYS);
    const unknown = results.filter((r) => r.ageDays === null);
    return [
      makeSignal({
        code: 'NEW_DOMAIN',
        label: `Domain registered less than ${NEW_DOMAIN_DAYS} days ago`,
        severity: 'HIGH',
        weight: 25,
        triggered: young.length > 0,
        evidence: young.length
          ? young.map((r) => `${r.domain} is ${r.ageDays} day(s) old`).join('; ')
          : unknown.length
            ? `Age unavailable (RDAP lookup failed or negatively cached) for: ${unknown.map((r) => r.domain).join(', ')}`
            : null,
      }),
    ];
  }
}

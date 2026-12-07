import { Inject, Injectable, Logger } from '@nestjs/common';
import type { DeterministicSignal } from '@job-assistant/shared';
import { PrismaService } from '../prisma/prisma.service';
import { domainOfAddress, registrableDomain } from './domain.util';
import type { ParsedEmail } from './email.types';
import { EXTERNAL_CHECK_TIMEOUT_MS, withDeadline } from './external-check.util';
import { makeSignal } from './signal.util';

export const REGISTRY_CACHE_TTL_MS = 30 * 24 * 60 * 60 * 1000;

export interface RegistryMatch {
  found: boolean;
  legalName?: string;
  /** MCA Corporate Identification Number or GSTIN, when the provider returns one. */
  registrationId?: string;
}

/** Pluggable registry backend (MCA / GST lookup). Implementations must honour the abort signal. */
export interface RegistryProvider {
  readonly name: string;
  lookup(companyName: string, signal: AbortSignal): Promise<RegistryMatch>;
}

export interface RegistrySettings {
  apiUrl?: string;
  apiKey?: string;
  provider?: 'surepass' | 'signzy' | 'generic';
  timeoutMs?: number;
}
export const REGISTRY_SETTINGS = Symbol('REGISTRY_SETTINGS');

/**
 * HTTP adapter for Surepass / Signzy style company-search APIs. Request: POST {REGISTRY_API_URL} with
 * `{ "company_name": "..." }` and a bearer key. The response is read tolerantly: `found` / `data` / `results` /
 * `result` arrays or objects. Confirm the exact paths and payload against your vendor's contract before
 * production use; only this class needs to change.
 */
export class HttpRegistryProvider implements RegistryProvider {
  constructor(
    readonly name: string,
    private readonly url: string,
    private readonly apiKey: string,
  ) {}

  async lookup(companyName: string, signal: AbortSignal): Promise<RegistryMatch> {
    const res = await fetch(this.url, {
      method: 'POST',
      signal,
      headers: { 'content-type': 'application/json', authorization: `Bearer ${this.apiKey}` },
      body: JSON.stringify({ company_name: companyName, name: companyName }),
    });
    if (res.status === 404) return { found: false };
    if (!res.ok) throw new Error(`${this.name} registry HTTP ${res.status}`);
    return parseRegistryBody(await res.json());
  }
}

export function parseRegistryBody(body: unknown): RegistryMatch {
  const root = (body ?? {}) as Record<string, unknown>;
  const list = [root.data, root.results, root.result].find((v) => Array.isArray(v)) as unknown[] | undefined;
  const first = (list?.[0] ?? (typeof root.data === 'object' ? root.data : undefined)) as Record<string, unknown> | undefined;
  const found = typeof root.found === 'boolean' ? root.found : list ? list.length > 0 : Boolean(first && Object.keys(first).length > 0);
  if (!found) return { found: false };
  const str = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() ? v.trim().slice(0, 200) : undefined);
  const name = str(first?.company_name) ?? str(first?.legal_name) ?? str(first?.name);
  const id = str(first?.cin) ?? str(first?.gstin) ?? str(first?.registration_number);
  return { found: true, ...(name ? { legalName: name } : {}), ...(id ? { registrationId: id } : {}) };
}

/** Lower-case, strip legal suffixes and punctuation so "Acme Pvt. Ltd." and "ACME" share one cache entry. */
export function normalizeCompanyName(name: string): string {
  return name
    .toLowerCase()
    .replace(/\b(private|pvt|limited|ltd|llp|inc|corp|corporation|company|co)\b\.?/g, ' ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .slice(0, 100);
}

@Injectable()
export class CompanyRegistryService {
  private readonly logger = new Logger(CompanyRegistryService.name);
  private provider: RegistryProvider | null;

  constructor(
    private readonly prisma: PrismaService,
    @Inject(REGISTRY_SETTINGS) private readonly settings: RegistrySettings,
  ) {
    this.provider = settings.apiUrl && settings.apiKey ? new HttpRegistryProvider(settings.provider ?? 'generic', settings.apiUrl, settings.apiKey) : null;
  }

  get enabled(): boolean {
    return this.provider !== null;
  }

  /** Test seam / alternative vendors. */
  useProvider(provider: RegistryProvider | null): void {
    this.provider = provider;
  }

  async evaluate(email: ParsedEmail, companyName: string | null): Promise<DeterministicSignal[]> {
    if (!this.provider) return [];
    const name = companyName?.trim();
    if (!name || normalizeCompanyName(name).length < 2) return [];

    const match = await withDeadline('Company registry', this.settings.timeoutMs ?? EXTERNAL_CHECK_TIMEOUT_MS, (signal) => this.lookup(name, signal));
    if (match.found) {
      return [
        makeSignal({
          code: 'COMPANY_REGISTRY_VERIFIED',
          label: 'Company found in the official registry',
          severity: 'LOW',
          triggered: true,
          evidence: `"${name}" is registered${match.legalName ? ` as ${match.legalName}` : ''}${match.registrationId ? ` (${match.registrationId})` : ''}. This confirms the company exists, not that this sender is the company.`,
        }),
      ];
    }
    const known = await this.isVerifiedCompany(name, email);
    return [
      makeSignal({
        code: 'COMPANY_REGISTRY_NOT_FOUND',
        label: 'Company not found in the official registry',
        severity: 'MEDIUM',
        triggered: !known,
        evidence: known ? `"${name}" is not in the registry but is one of your verified target companies.` : `No registry record was found for "${name}".`,
      }),
    ];
  }

  /** In the user-visible verified list (`companies`): by name or by the sender's registrable domain. */
  private async isVerifiedCompany(name: string, email: ParsedEmail): Promise<boolean> {
    const wanted = normalizeCompanyName(name);
    const sender = registrableDomain(domainOfAddress(email.from.address) ?? '');
    const companies = await this.prisma.company.findMany({ select: { name: true, officialDomain: true } });
    return companies.some((c) => normalizeCompanyName(c.name) === wanted || (sender !== null && registrableDomain(c.officialDomain) === sender));
  }

  private async lookup(name: string, signal: AbortSignal): Promise<RegistryMatch> {
    const key = `registry:${normalizeCompanyName(name)}`;
    const now = Date.now();
    try {
      const row = await this.prisma.domainCache.findUnique({ where: { domain: key } });
      if (row && row.expiresAt.getTime() > now && !row.isFailedLookup) {
        const f = row.flags as Partial<RegistryMatch> | null;
        return { found: f?.found === true, ...(f?.legalName ? { legalName: f.legalName } : {}), ...(f?.registrationId ? { registrationId: f.registrationId } : {}) };
      }
    } catch (err) {
      this.logger.warn(`registry cache read failed: ${String(err)}`);
    }
    const match = await (this.provider as RegistryProvider).lookup(name, signal);
    const data = { ageDays: null, isFailedLookup: false, flags: { ...match }, checkedAt: new Date(now), expiresAt: new Date(now + REGISTRY_CACHE_TTL_MS) };
    try {
      await this.prisma.domainCache.upsert({ where: { domain: key }, update: data, create: { domain: key, ...data } });
    } catch (err) {
      this.logger.warn(`registry cache write failed: ${String(err)}`);
    }
    return match;
  }
}

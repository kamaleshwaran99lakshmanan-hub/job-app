import { Injectable } from '@nestjs/common';
import type { DeterministicSignal } from '@job-assistant/shared';
import { PrismaService } from '../prisma/prisma.service';
import type { ParsedEmail } from './email.types';
import {
  domainLabel,
  domainOfAddress,
  hasNonAscii,
  isFreeMailDomain,
  levenshtein,
  normalizeForCompare,
  publicSuffix,
  registrableDomain,
  toUnicodeLower,
} from './domain.util';
import { makeSignal } from './signal.util';

export interface OfficialCompany {
  name: string;
  officialDomain: string;
}

/** Well-known ATS / infrastructure / provider domains never treated as lookalikes. */
const KNOWN_SAFE_DOMAINS: ReadonlySet<string> = new Set([
  'greenhouse.io', 'lever.co', 'ashbyhq.com', 'myworkdayjobs.com', 'workday.com', 'smartrecruiters.com',
  'linkedin.com', 'google.com', 'microsoft.com', 'zoom.us', 'calendly.com', 'amazonaws.com',
  'office.com', 'live.com', 'outlook.com', 'gmail.com', 'github.com',
]);

const SUSPICIOUS_TLDS: ReadonlySet<string> = new Set([
  'xyz', 'top', 'click', 'work', 'online', 'site', 'info', 'biz', 'icu', 'buzz', 'live', 'cc', 'ru',
]);

const HR_CUE = /\b(hr|human resources|recruit(?:er|ers|ment|ing)?|talent(?: acquisition)?|hiring|careers?|placement)\b/i;

export interface LookalikeFinding {
  candidate: string;
  official: string;
  reason: 'homoglyph' | 'brand-token' | 'brand-substring' | 'edit-distance' | 'same-brand-suspicious-tld';
  detail: string;
}

export function findLookalikes(
  candidates: string[],
  companies: OfficialCompany[],
): LookalikeFinding[] {
  const officials = companies
    .map((c) => ({ ...c, registrable: registrableDomain(c.officialDomain) ?? c.officialDomain.toLowerCase() }))
    .map((c) => ({ ...c, label: normalizeForCompare(domainLabel(c.registrable)) }));
  const findings: LookalikeFinding[] = [];

  for (const raw of new Set(candidates)) {
    const candidate = toUnicodeLower(raw);
    const ascii = raw.toLowerCase();
    if (KNOWN_SAFE_DOMAINS.has(ascii)) continue;
    const unicodeLabel = domainLabel(candidate);
    const label = normalizeForCompare(unicodeLabel);
    for (const off of officials) {
      if (ascii === off.registrable) continue;
      if (label === off.label) {
        if (hasNonAscii(unicodeLabel) || /xn--/.test(ascii) || normalizeForCompare(unicodeLabel) !== unicodeLabel) {
          findings.push({ candidate: raw, official: off.registrable, reason: 'homoglyph', detail: `${raw} (${candidate}) renders like ${off.registrable} using lookalike characters` });
        } else if (SUSPICIOUS_TLDS.has(publicSuffix(ascii))) {
          findings.push({ candidate: raw, official: off.registrable, reason: 'same-brand-suspicious-tld', detail: `${raw} reuses the ${off.registrable} brand on a suspicious TLD` });
        }
        continue;
      }
      const tokens = label.split(/[-_.]/).filter(Boolean);
      if (off.label.length >= 3 && tokens.includes(off.label)) {
        findings.push({ candidate: raw, official: off.registrable, reason: 'brand-token', detail: `${raw} embeds the brand "${off.label}" but is not ${off.registrable}` });
      } else if (off.label.length >= 5 && label.includes(off.label)) {
        findings.push({ candidate: raw, official: off.registrable, reason: 'brand-substring', detail: `${raw} contains the brand "${off.label}" but is not ${off.registrable}` });
      } else if (label.length > 6 && off.label.length > 6) {
        const d = levenshtein(label, off.label);
        if (d >= 1 && d <= 2) {
          findings.push({ candidate: raw, official: off.registrable, reason: 'edit-distance', detail: `${raw} is ${d} edit(s) away from ${off.registrable}` });
        }
      }
    }
  }
  return findings;
}

@Injectable()
export class DomainService {
  constructor(private readonly prisma: PrismaService) {}

  async evaluate(email: ParsedEmail): Promise<DeterministicSignal[]> {
    const senderDomain = domainOfAddress(email.from.address);
    const replyToDomain = domainOfAddress(email.replyTo?.address);
    const linkDomains = email.urls
      .map((u) => {
        try {
          return registrableDomain(new URL(u).hostname);
        } catch {
          return null;
        }
      })
      .filter((d): d is string => !!d);

    const signals: DeterministicSignal[] = [this.freeMailSignal(email, senderDomain)];

    const companies = await this.prisma.company.findMany({
      select: { name: true, officialDomain: true },
    });
    const candidates = [senderDomain, replyToDomain, ...linkDomains].filter((d): d is string => !!d);
    const findings = findLookalikes(candidates, companies);
    signals.push(
      makeSignal({
        code: 'LOOKALIKE_DOMAIN',
        label: 'Lookalike / brand-stuffed domain',
        severity: 'HIGH',
        weight: 35,
        triggered: findings.length > 0,
        evidence: findings.length ? findings.map((f) => f.detail).join('; ') : null,
      }),
    );
    return signals;
  }

  private freeMailSignal(email: ParsedEmail, senderDomain: string | null): DeterministicSignal {
    const free = isFreeMailDomain(senderDomain);
    const cueText = `${email.from.name ?? ''} ${email.subject} ${email.bodyText.slice(0, 1500)}`;
    const claimsHr = HR_CUE.test(cueText);
    const triggered = free && claimsHr;
    return makeSignal({
      code: 'FREEMAIL_HR',
      label: 'Recruiter/HR identity sent from a free-mail domain',
      severity: 'HIGH',
      weight: 30,
      triggered,
      evidence: triggered
        ? `Sender uses free-mail domain ${senderDomain} while presenting as HR/recruiter${email.from.name ? ` ("${email.from.name}")` : ''}`
        : null,
    });
  }
}

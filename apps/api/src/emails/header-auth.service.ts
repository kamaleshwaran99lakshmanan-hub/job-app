import { Injectable } from '@nestjs/common';
import type { DeterministicSignal } from '@job-assistant/shared';
import type { ParsedEmail } from './email.types';
import { domainOfAddress, registrableDomain } from './domain.util';
import { makeSignal } from './signal.util';

export type AuthVerdict = 'pass' | 'fail' | 'none';

export interface AuthResults {
  authservId: string | null;
  spf: string | null;
  dkim: string | null;
  dmarc: string | null;
}

/** authserv-ids stamped by major providers' receiving MTAs. */
const TRUSTED_AUTHSERV: Array<{ provider: string; test: RegExp }> = [
  { provider: 'google', test: /(^|\.)google\.com$/ },
  { provider: 'microsoft', test: /(^|\.)(protection\.outlook\.com|outlook\.com|microsoft\.com|hotmail\.com)$/ },
  { provider: 'yahoo', test: /(^|\.)(yahoo\.com|yahoodns\.net|ymail\.com)$/ },
  { provider: 'zoho', test: /(^|\.)(zoho\.com|zoho\.in|zohomail\.com|zohomail\.in)$/ },
  { provider: 'proton', test: /(^|\.)(protonmail\.ch|proton\.me|protonmail\.com)$/ },
  { provider: 'fastmail', test: /(^|\.)(messagingengine\.com|fastmail\.com)$/ },
];

const FAIL_RESULTS = new Set(['fail', 'softfail', 'permerror', 'temperror']);

const MICROSOFT_RECEIVED = /protection\.outlook\.com|\.outlook\.com|mx\.microsoft\.com/i;

export function parseAuthenticationResults(value: string): AuthResults {
  const head = /^\s*([^;\s]+)(?:\s+\d+)?\s*;/.exec(value);
  const candidate = head?.[1]?.toLowerCase() ?? null;
  // A leading "method=result" token means the header has no authserv-id (Exchange style).
  const authservId = candidate && !candidate.includes('=') ? candidate : null;
  const method = (name: string): string | null =>
    new RegExp(`(?:^|[;\\s])${name}\\s*=\\s*([a-z]+)`, 'i').exec(value)?.[1]?.toLowerCase() ?? null;
  return { authservId, spf: method('spf'), dkim: method('dkim'), dmarc: method('dmarc') };
}

function providerFor(authservId: string | null): string | null {
  if (!authservId) return null;
  return TRUSTED_AUTHSERV.find((p) => p.test.test(authservId))?.provider ?? null;
}

interface TrustResolution {
  trusted: AuthResults | null;
  provider: string | null;
  /** Additional Authentication-Results headers that were deliberately ignored. */
  ignored: number;
  conflicting: boolean;
  note: string | null;
}

@Injectable()
export class HeaderAuthService {
  evaluate(email: ParsedEmail): DeterministicSignal[] {
    if (email.degradedMode || email.source === 'PASTE') {
      return [
        makeSignal({
          code: 'HEADER_AUTH_DISABLED',
          label: 'Header authentication (SPF/DKIM/DMARC, alignment)',
          severity: 'LOW',
          weight: 0,
          triggered: false,
          evidence:
            'Degraded paste mode: pasted text carries no verifiable headers, so SPF/DKIM/DMARC and From/Return-Path/Reply-To alignment checks were skipped.',
        }),
      ];
    }

    const resolution = this.resolveTrusted(email);
    return [
      this.authFailSignal(resolution),
      this.forgedSignal(resolution),
      this.unverifiedSignal(email, resolution),
      this.alignmentSignal(email, resolution),
    ];
  }

  /**
   * Only the topmost Authentication-Results header is eligible: the receiving MTA prepends
   * its own, so anything lower was supplied upstream and can be forged by the sender.
   */
  resolveTrusted(email: ParsedEmail): TrustResolution {
    const headers = email.headers
      .filter((h) => h.name === 'authentication-results')
      .map((h) => ({ raw: h.value, parsed: parseAuthenticationResults(h.value) }));
    const top = headers[0];
    if (!top) {
      return { trusted: null, provider: null, ignored: 0, conflicting: false, note: 'no Authentication-Results header present' };
    }

    let provider = providerFor(top.parsed.authservId);
    if (email.source === 'GMAIL') {
      provider = top.parsed.authservId === 'mx.google.com' ? 'google' : null;
    } else if (!provider && !top.parsed.authservId) {
      // Exchange-style header without authserv-id: only trusted if the topmost hop is Microsoft's.
      const firstReceived = email.headers.find((h) => h.name === 'received')?.value ?? '';
      if (MICROSOFT_RECEIVED.test(firstReceived)) provider = 'microsoft';
    }

    if (!provider) {
      return {
        trusted: null,
        provider: null,
        ignored: headers.length - 1,
        conflicting: false,
        note: `topmost Authentication-Results is from "${top.parsed.authservId ?? 'unknown'}", not a trusted major-provider MTA`,
      };
    }

    const rest = headers.slice(1);
    const sameId = rest.filter((h) => h.parsed.authservId === top.parsed.authservId);
    const verdict = (r: AuthResults): string => `${r.spf}/${r.dkim}/${r.dmarc}`;
    const conflicting = sameId.some((h) => verdict(h.parsed) !== verdict(top.parsed));
    return { trusted: top.parsed, provider, ignored: rest.length, conflicting, note: null };
  }

  private authFailSignal(r: TrustResolution): DeterministicSignal {
    const label = 'SPF/DKIM/DMARC failure (trusted receiver)';
    if (!r.trusted) {
      return makeSignal({ code: 'AUTH_FAIL', label, severity: 'HIGH', weight: 30, triggered: false, evidence: 'No trusted Authentication-Results available to evaluate.' });
    }
    const t = r.trusted;
    const failed = (['spf', 'dkim', 'dmarc'] as const).filter((k) => FAIL_RESULTS.has(t[k] ?? ''));
    return makeSignal({
      code: 'AUTH_FAIL',
      label,
      severity: 'HIGH',
      weight: 30,
      triggered: failed.length > 0,
      evidence: failed.length
        ? `${r.provider} reported ${failed.map((k) => `${k}=${t[k]}`).join(', ')}`
        : `${r.provider} reported spf=${t.spf} dkim=${t.dkim} dmarc=${t.dmarc}`,
    });
  }

  private forgedSignal(r: TrustResolution): DeterministicSignal {
    return makeSignal({
      code: 'FORGED_AUTH_HEADER',
      label: 'Conflicting / forged Authentication-Results header',
      severity: 'HIGH',
      weight: 30,
      triggered: r.conflicting,
      evidence: r.conflicting
        ? `${r.ignored} additional Authentication-Results header(s) claim the same server but contradict the topmost trusted verdict; ignored as likely forged.`
        : r.ignored > 0
          ? `${r.ignored} lower Authentication-Results header(s) ignored (not trusted).`
          : null,
    });
  }

  private unverifiedSignal(email: ParsedEmail, r: TrustResolution): DeterministicSignal {
    const triggered = !r.trusted;
    return makeSignal({
      code: 'AUTH_UNVERIFIED',
      label: 'Authentication could not be verified (UNVERIFIED_EXTERNAL)',
      severity: 'MEDIUM',
      weight: 10,
      triggered,
      evidence: triggered
        ? `UNVERIFIED_EXTERNAL: ${r.note ?? 'ambiguous authentication headers'}; any pass claims in the file are not trusted (source ${email.source}).`
        : null,
    });
  }

  private alignmentSignal(email: ParsedEmail, r: TrustResolution): DeterministicSignal {
    const label = 'From / Return-Path / Reply-To domain misalignment';
    const from = domainOfAddress(email.from.address);
    const replyTo = domainOfAddress(email.replyTo?.address);
    const returnPath = registrableDomain(email.returnPath?.split('@')[1] ?? null);
    const issues: string[] = [];
    if (from && replyTo && from !== replyTo) issues.push(`Reply-To domain ${replyTo} differs from From domain ${from}`);
    // An ESP envelope sender is normal when DMARC passes via aligned DKIM.
    const dmarcPass = r.trusted?.dmarc === 'pass';
    if (from && returnPath && from !== returnPath && !dmarcPass) {
      issues.push(`Return-Path domain ${returnPath} differs from From domain ${from}`);
    }
    return makeSignal({
      code: 'ALIGNMENT_MISMATCH',
      label,
      severity: 'MEDIUM',
      weight: 15,
      triggered: issues.length > 0,
      evidence: issues.length ? issues.join('; ') : null,
    });
  }
}

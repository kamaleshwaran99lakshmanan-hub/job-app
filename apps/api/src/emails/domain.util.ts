import { domainToUnicode } from 'node:url';
import { getDomain, getDomainWithoutSuffix, getPublicSuffix } from 'tldts';

/** eTLD+1 using the Public Suffix List; falls back to the host for IPs / unknown suffixes. */
export function registrableDomain(hostOrDomain: string | null | undefined): string | null {
  if (!hostOrDomain) return null;
  const host = hostOrDomain.trim().toLowerCase().replace(/\.$/, '');
  if (!host) return null;
  return getDomain(host) ?? host;
}

export function domainLabel(domain: string): string {
  return getDomainWithoutSuffix(domain) ?? domain.split('.')[0] ?? domain;
}

export function publicSuffix(domain: string): string {
  return getPublicSuffix(domain) ?? '';
}

export function domainOfAddress(address: string | null | undefined): string | null {
  if (!address) return null;
  const at = address.lastIndexOf('@');
  return at === -1 ? null : registrableDomain(address.slice(at + 1));
}

const CONFUSABLES: Record<string, string> = {
  // Cyrillic
  а: 'a', е: 'e', о: 'o', р: 'p', с: 'c', х: 'x', у: 'y', і: 'i', ј: 'j', ѕ: 's',
  һ: 'h', ԁ: 'd', ԛ: 'q', ԝ: 'w', ӏ: 'l', ь: 'b', к: 'k', м: 'm', н: 'h', т: 't',
  // Greek
  ο: 'o', α: 'a', ν: 'v', ρ: 'p', τ: 't', ι: 'i', κ: 'k', ε: 'e', υ: 'u', η: 'n',
  μ: 'u', χ: 'x', β: 'b', γ: 'y', ω: 'w',
  // Latin lookalikes
  ɑ: 'a', ɡ: 'g', ı: 'i', ø: 'o',
};

export function hasNonAscii(value: string): boolean {
  return /[^\x00-\x7f]/.test(value);
}

/** Punycode -> Unicode, NFKC, lower-case. */
export function toUnicodeLower(value: string): string {
  return domainToUnicode(value.toLowerCase()).normalize('NFKC').toLowerCase();
}

/** Fold confusable glyphs (Cyrillic/Greek) to ASCII. */
export function foldConfusables(value: string): string {
  let out = '';
  for (const ch of value) out += CONFUSABLES[ch] ?? ch;
  return out;
}

/** Full comparison form: unicode + glyph fold + common digit/letter swaps. */
export function normalizeForCompare(label: string): string {
  return foldConfusables(toUnicodeLower(label))
    .replace(/0/g, 'o')
    .replace(/1/g, 'l')
    .replace(/rn/g, 'm')
    .replace(/vv/g, 'w');
}

export function levenshtein(a: string, b: string): number {
  if (a === b) return 0;
  const prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let diag = prev[0] ?? 0;
    prev[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const tmp = prev[j] ?? 0;
      prev[j] = Math.min(
        (prev[j] ?? 0) + 1,
        (prev[j - 1] ?? 0) + 1,
        diag + (a[i - 1] === b[j - 1] ? 0 : 1),
      );
      diag = tmp;
    }
  }
  return prev[b.length] ?? 0;
}

export const FREE_MAIL_DOMAINS: ReadonlySet<string> = new Set([
  'gmail.com', 'googlemail.com', 'yahoo.com', 'yahoo.co.in', 'yahoo.in', 'yahoo.co.uk', 'ymail.com',
  'outlook.com', 'hotmail.com', 'live.com', 'msn.com', 'proton.me', 'protonmail.com', 'rediffmail.com',
  'aol.com', 'icloud.com', 'me.com', 'mail.com', 'gmx.com', 'yandex.com', 'zohomail.in', 'inbox.com',
]);

export function isFreeMailDomain(domain: string | null | undefined): boolean {
  return !!domain && FREE_MAIL_DOMAINS.has(domain.toLowerCase());
}

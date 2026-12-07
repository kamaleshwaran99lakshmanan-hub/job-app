import type { ExtensionPrefillResponse } from '@job-assistant/shared';
import { describe, isTextInput } from './dom';

export const FIELD_KEYS = ['first_name', 'last_name', 'full_name', 'email', 'phone', 'linkedin', 'github', 'portfolio', 'location', 'notice_period', 'expected_ctc'] as const;
export type FieldKey = (typeof FIELD_KEYS)[number];

/** Anything that smells like a secret or a human check is never touched. */
const FORBIDDEN = /password|passcode|(^|[^a-z])otp([^a-z]|$)|one[- ]?time|captcha|verification code|security code|2fa|two[- ]factor|\bpin\b/i;

const AUTOCOMPLETE: Record<string, FieldKey> = {
  'given-name': 'first_name',
  'family-name': 'last_name',
  name: 'full_name',
  email: 'email',
  tel: 'phone',
  'tel-national': 'phone',
};

const PATTERNS: Array<[FieldKey, RegExp]> = [
  ['email', /e-?mail/],
  ['linkedin', /linkedin/],
  ['github', /github/],
  ['portfolio', /portfolio|website|personal (site|url)|other (website|url)|\bblog\b/],
  ['phone', /phone|mobile|\btel\b|contact number/],
  ['expected_ctc', /(expected|desired|salary).*(ctc|salary|compensation|pay)|\bctc\b|salary expectation/],
  ['notice_period', /notice/],
  ['first_name', /first[ _-]?name|given[ _-]?name|\bfname\b|\bfirst\b/],
  ['last_name', /last[ _-]?name|family[ _-]?name|surname|\blname\b|\blast\b/],
  ['full_name', /full[ _-]?name|legal name|your name|^name\b|\| name\b|\bname$/],
  ['location', /\blocation\b|current city|\bcity\b|where are you (based|located)/],
];

/** What a field is for, or null if it is not one of the standard profile fields (or must not be touched). */
export function classifyField(el: Element): FieldKey | null {
  if (!isTextInput(el)) return null;
  const text = describe(el);
  if (FORBIDDEN.test(text)) return null;
  const ac = el.getAttribute('autocomplete')?.toLowerCase().split(/\s+/).pop();
  if (ac && AUTOCOMPLETE[ac]) return AUTOCOMPLETE[ac] as FieldKey;
  const type = (el.getAttribute('type') ?? '').toLowerCase();
  if (type === 'email') return 'email';
  if (type === 'tel') return 'phone';
  for (const [key, re] of PATTERNS) if (re.test(text)) return key;
  return null;
}

const norm = (k: string): string => k.replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '');

/** Values for each standard field, from the signed-in email and the user's saved answers. Missing = absent. */
export function buildValues(profile: ExtensionPrefillResponse['profile']): Partial<Record<FieldKey, string>> {
  const saved: Record<string, string> = {};
  for (const [k, v] of Object.entries(profile.savedAnswers)) if (v.trim()) saved[norm(k)] = v.trim();
  const pick = (...keys: string[]): string | undefined => keys.map((k) => saved[k]).find(Boolean);

  const full = pick('full_name', 'name');
  const [firstFromFull, ...restFromFull] = full ? full.split(/\s+/) : [];
  const first = pick('first_name', 'firstname') ?? firstFromFull;
  const last = pick('last_name', 'lastname', 'surname') ?? (restFromFull.length ? restFromFull.join(' ') : undefined);
  const out: Partial<Record<FieldKey, string>> = {
    email: profile.email,
    first_name: first,
    last_name: last,
    full_name: full ?? ([first, last].filter(Boolean).join(' ') || undefined),
    phone: pick('phone', 'phone_number', 'mobile'),
    linkedin: pick('linkedin', 'linkedin_url', 'linkedin_profile'),
    github: pick('github', 'github_url'),
    portfolio: pick('portfolio', 'portfolio_url', 'website'),
    location: pick('location', 'current_location', 'city'),
    notice_period: pick('notice_period', 'notice'),
    expected_ctc: pick('expected_ctc', 'expected_salary', 'ctc'),
  };
  for (const k of FIELD_KEYS) if (!out[k]) delete out[k];
  return out;
}

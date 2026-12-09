import type { AgentConfig } from './config';

/* ------------------------------ role matching ------------------------------ */

const STOP = new Set(['a', 'an', 'the', 'of', 'and', 'for', 'in', 'at', 'to', 'with', 'i', 'ii', 'iii']);
const SYNONYM: Record<string, string> = {
  engineer: 'developer',
  programmer: 'developer',
  sde: 'developer',
  swe: 'developer',
  internship: 'intern',
  trainee: 'intern',
};

export function tokens(text: string): string[] {
  const cleaned = text
    .toLowerCase()
    .replace(/front[\s-]?end/g, 'frontend')
    .replace(/back[\s-]?end/g, 'backend')
    .replace(/full[\s-]?stack/g, 'fullstack')
    .replace(/[^a-z0-9+#.]+/g, ' ');
  return cleaned
    .split(' ')
    .map((t) => t.replace(/^\.+|\.+$/g, ''))
    .filter((t) => t && !STOP.has(t))
    .map((t) => (t.length > 3 && t.endsWith('s') ? t.slice(0, -1) : t))
    .map((t) => SYNONYM[t] ?? t);
}

/** Every word of the target role must appear in the title (one may be missing when the role has 3+ words). */
export function matchesRole(title: string, roles: string[]): string | null {
  const have = new Set(tokens(title));
  for (const role of roles) {
    const want = tokens(role);
    if (want.length === 0) continue;
    const missing = want.filter((t) => !have.has(t)).length;
    if (missing === 0 || (want.length >= 3 && missing === 1)) return role;
  }
  return null;
}

export function isAvoided(title: string, avoid: string[]): string | null {
  const lower = ` ${title.toLowerCase().replace(/[^a-z0-9+#]+/g, ' ')} `;
  for (const word of avoid) {
    const w = ` ${word.toLowerCase().replace(/[^a-z0-9+#]+/g, ' ').trim()} `;
    if (w.trim() && lower.includes(w)) return word;
  }
  return null;
}

/* ------------------------------ link filtering ----------------------------- */

const ATS_HOSTS = /(^|\.)(greenhouse\.io|lever\.co|ashbyhq\.com|workable\.com|smartrecruiters\.com|myworkdayjobs\.com|bamboohr\.com|recruitee\.com|teamtailor\.com|breezy\.hr|jobvite\.com|icims\.com|zohorecruit\.com)$/i;
const NAV_TEXT = /^(home|about( us)?|contact( us)?|blog|log ?in|sign ?(in|up)|privacy( policy)?|terms.*|cookie.*|careers?|jobs?|all jobs|view all jobs|see all jobs|open positions|search|menu|back|next|previous|read more|learn more|apply now|apply)$/i;
const SOCIAL = /(facebook|twitter|x\.com|instagram|youtube|linkedin\.com\/company|glassdoor)/i;

export interface RawLink {
  href: string;
  text: string;
}

export function isCandidateLink(link: RawLink, pageUrl: string): boolean {
  let u: URL;
  let base: URL;
  try {
    u = new URL(link.href);
    base = new URL(pageUrl);
  } catch {
    return false;
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;
  const text = link.text.replace(/\s+/g, ' ').trim();
  if (text.length < 4 || text.length > 160 || NAV_TEXT.test(text)) return false;
  if (SOCIAL.test(u.href)) return false;
  const sameSite = u.host === base.host;
  if (!sameSite && !ATS_HOSTS.test(u.hostname)) return false;
  if (sameSite && u.pathname === base.pathname && u.search === base.search) return false;
  return true;
}

export function pickJobs(links: RawLink[], cfg: Pick<AgentConfig, 'targetRoles' | 'avoidKeywords'>, pageUrl: string): Array<{ title: string; url: string; skipped?: string }> {
  const seen = new Set<string>();
  const out: Array<{ title: string; url: string; skipped?: string }> = [];
  for (const link of links) {
    if (!isCandidateLink(link, pageUrl)) continue;
    const title = link.text.replace(/\s+/g, ' ').trim();
    if (!matchesRole(title, cfg.targetRoles)) continue;
    const key = link.href.split('#')[0] ?? link.href;
    if (seen.has(key)) continue;
    seen.add(key);
    const avoided = isAvoided(title, cfg.avoidKeywords);
    out.push(avoided ? { title, url: link.href, skipped: `title contains "${avoided}"` } : { title, url: link.href });
  }
  return out;
}

/* ------------------------------ form fields -------------------------------- */

export type StandardKey = 'first_name' | 'last_name' | 'full_name' | 'email' | 'phone' | 'linkedin' | 'github' | 'portfolio' | 'location' | 'notice_period' | 'expected_ctc';

/** Never touched, whatever the mode: secrets and human checks. */
export const FORBIDDEN = /password|passcode|(^|[^a-z])otp([^a-z]|$)|one[- ]?time|captcha|verification code|security code|2fa|two[- ]factor|\bpin\b/i;

const AUTOCOMPLETE: Record<string, StandardKey> = {
  'given-name': 'first_name',
  'family-name': 'last_name',
  name: 'full_name',
  email: 'email',
  tel: 'phone',
  'tel-national': 'phone',
};

const PATTERNS: Array<[StandardKey, RegExp]> = [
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

export function classifyStandard(label: string, type: string, autocomplete: string): StandardKey | null {
  const ac = autocomplete.toLowerCase().split(/\s+/).pop() ?? '';
  if (AUTOCOMPLETE[ac]) return AUTOCOMPLETE[ac] as StandardKey;
  if (type === 'email') return 'email';
  if (type === 'tel') return 'phone';
  const text = label.toLowerCase();
  for (const [key, re] of PATTERNS) if (re.test(text)) return key;
  return null;
}

export function standardValue(key: StandardKey, p: AgentConfig['profile']): string {
  const [first = '', ...rest] = p.fullName.split(/\s+/);
  const map: Record<StandardKey, string> = {
    first_name: first,
    last_name: rest.join(' '),
    full_name: p.fullName,
    email: p.email,
    phone: p.phone,
    linkedin: p.linkedin,
    github: p.github,
    portfolio: p.portfolio,
    location: p.location,
    notice_period: p.noticePeriod,
    expected_ctc: p.expectedCtc,
  };
  return map[key];
}

/** Choose the option whose text best matches the answer, or null if nothing is close. */
export function bestOption(options: string[], answer: string): string | null {
  const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  const a = norm(answer);
  if (!a) return null;
  const exact = options.find((o) => norm(o) === a);
  if (exact) return exact;
  const contains = options.filter((o) => norm(o) && (norm(o).includes(a) || a.includes(norm(o))));
  return contains.length === 1 ? (contains[0] as string) : null;
}

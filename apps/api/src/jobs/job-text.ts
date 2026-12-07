/** Pure text helpers shared by the job matcher and the Module A ATS cross-check. No I/O. */

const STOPWORDS = new Set([
  'a', 'an', 'and', 'or', 'the', 'of', 'in', 'at', 'to', 'for', 'with', 'on', 'by', 'as', 'is', 'are', 'be', 'we', 'you', 'our', 'your',
  'will', 'this', 'that', 'from', 'have', 'has', 'not', 'all', 'can', 'into', 'about', 'their', 'who', 'what', 'work', 'team', 'role',
  'experience', 'years', 'year', 'ability', 'strong', 'skills', 'including', 'etc', 'new', 'more', 'also', 'using', 'across', 'job',
  'join', 'help', 'build', 'building', 'looking', 'candidate', 'company', 'apply', 'position', 'opportunity', 'requirements', 'responsibilities',
]);

/** Words that describe seniority or generic job shape rather than the field itself. */
const LEVEL_WORDS = new Set(['senior', 'sr', 'junior', 'jr', 'lead', 'staff', 'principal', 'associate', 'intern', 'trainee', 'i', 'ii', 'iii', 'iv', 'v']);
const GENERIC_TITLE_WORDS = new Set(['engineer', 'developer', 'manager', 'specialist', 'analyst', 'consultant', 'executive', ...LEVEL_WORDS]);

const SYNONYMS: Record<string, string> = {
  developer: 'engineer',
  programmer: 'engineer',
  swe: 'engineer',
  sde: 'engineer',
  frontend: 'frontend',
  'front-end': 'frontend',
  backend: 'backend',
  'back-end': 'backend',
  fullstack: 'fullstack',
  'full-stack': 'fullstack',
  engineers: 'engineer',
  developers: 'engineer',
  js: 'javascript',
  ts: 'typescript',
  ml: 'machine',
};

function stem(token: string): string {
  if (token.length > 4 && token.endsWith('ies')) return `${token.slice(0, -3)}y`;
  if (token.length > 3 && token.endsWith('s') && !token.endsWith('ss')) return token.slice(0, -1);
  return token;
}

/** Lowercase alphanumeric tokens (keeps c++/c# style words intact enough for matching). */
export function tokenize(text: string): string[] {
  const raw = text.toLowerCase().replace(/front[\s-]end/g, 'frontend').replace(/back[\s-]end/g, 'backend').replace(/full[\s-]stack/g, 'fullstack');
  const out: string[] = [];
  for (const match of raw.matchAll(/[a-z0-9][a-z0-9+#.]*[a-z0-9+#]|[a-z0-9]/g)) {
    const t = match[0].replace(/\.+$/, '');
    if (t) out.push(SYNONYMS[t] ?? stem(t));
  }
  return out;
}

/** Tokens that carry meaning: no stopwords, no pure numbers, no one-letter noise. */
export function significantTokens(text: string): string[] {
  return tokenize(text).filter((t) => t.length > 1 && !STOPWORDS.has(t) && !/^\d+$/.test(t));
}

/** Title tokens without seniority markers, e.g. "Senior Backend Engineer II" -> backend, engineer. */
export function titleTokens(title: string): string[] {
  return [...new Set(significantTokens(title).filter((t) => !LEVEL_WORDS.has(t)))];
}

/**
 * Does the job title match a target role? Needs at least half of the role's tokens in the title,
 * and, when the role has any field-specific word (backend, data, ...), at least one of those.
 */
export function roleMatchesTitle(targetRole: string, jobTitle: string): boolean {
  const role = titleTokens(targetRole);
  if (role.length === 0) return false;
  const title = new Set(titleTokens(jobTitle));
  const hits = role.filter((t) => title.has(t));
  if (hits.length < Math.ceil(role.length / 2)) return false;
  const specific = role.filter((t) => !GENERIC_TITLE_WORDS.has(t));
  return specific.length === 0 || specific.some((t) => title.has(t));
}

/** No target roles means "no restriction". */
export function matchesTargetRoles(jobTitle: string, targetRoles: string[]): boolean {
  if (targetRoles.length === 0) return true;
  return targetRoles.some((role) => roleMatchesTitle(role, jobTitle));
}

const REMOTE = /\b(remote|anywhere|work from home|wfh|distributed)\b/i;

/**
 * No target locations means "no restriction", and a job with no stated location is kept rather than guessed away.
 * "remote" in the user's list matches remote-friendly jobs; any other entry is a case-insensitive substring.
 */
export function matchesLocations(jobLocation: string, jobTitle: string, locations: string[]): boolean {
  if (locations.length === 0) return true;
  const location = jobLocation.trim().toLowerCase();
  if (!location) return true;
  return locations.some((wanted) => {
    const w = wanted.trim().toLowerCase();
    if (!w) return false;
    if (w === 'remote') return REMOTE.test(jobLocation) || REMOTE.test(jobTitle);
    return location.includes(w);
  });
}

export interface FallbackMatch {
  fitScore: number;
  reason: string;
}

const MAX_REASON = 180;

export function oneLine(text: string, max = MAX_REASON): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length <= max ? flat : `${flat.slice(0, max - 1).trimEnd()}…`;
}

/**
 * Deterministic keyword-overlap score used when the LLM is unavailable, so ranking never dead-ends.
 * 40 points for the title fitting a target role, 60 for how much of the job's vocabulary the resume covers.
 */
export function fallbackMatch(input: { title: string; description: string; resumeText: string; targetRoles: string[] }): FallbackMatch {
  const titleSet = new Set(titleTokens(input.title));
  const weights = new Map<string, number>();
  for (const t of significantTokens(input.description)) weights.set(t, (weights.get(t) ?? 0) + 1);
  for (const t of titleSet) weights.set(t, (weights.get(t) ?? 0) + 3);
  const keywords = [...weights.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 40);

  const resume = new Set(significantTokens(input.resumeText));
  const total = keywords.reduce((sum, [, w]) => sum + w, 0);
  const hitKeywords = keywords.filter(([t]) => resume.has(t));
  const covered = hitKeywords.reduce((sum, [, w]) => sum + w, 0);
  const overlap = total > 0 && resume.size > 0 ? covered / total : 0;

  const bestRole = input.targetRoles.find((r) => roleMatchesTitle(r, input.title)) ?? null;
  const roleScore = bestRole ? 40 : 0;
  const fitScore = Math.max(0, Math.min(100, Math.round(roleScore + 60 * overlap)));

  const parts: string[] = [];
  if (bestRole) parts.push(`title fits your target role "${bestRole}"`);
  if (hitKeywords.length > 0) {
    parts.push(`${hitKeywords.length} job keywords appear in your resume (${hitKeywords.slice(0, 4).map(([t]) => t).join(', ')})`);
  } else if (resume.size === 0) {
    parts.push('no resume text to compare, so only the title was scored');
  } else {
    parts.push('few job keywords appear in your resume');
  }
  return { fitScore, reason: oneLine(`Keyword match: ${parts.join('; ')}.`) };
}

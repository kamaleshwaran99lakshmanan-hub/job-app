import { parse } from 'tldts';
import { isFreeMailDomain, registrableDomain } from '../emails/domain.util';

/** Job boards and mail providers are not "a company's own domain"; trusting them would be meaningless. */
const SHARED_PLATFORM_DOMAINS: ReadonlySet<string> = new Set([
  'greenhouse.io', 'lever.co', 'ashbyhq.com', 'workday.com', 'myworkday.com', 'myworkdayjobs.com', 'icims.com',
  'smartrecruiters.com', 'naukri.com', 'linkedin.com', 'indeed.com', 'glassdoor.com', 'github.io', 'amazonaws.com',
  'vercel.app', 'netlify.app', 'herokuapp.com', 'blogspot.com', 'wordpress.com', 'google.com', 'googleusercontent.com',
]);

export type DomainProblem = 'invalid' | 'free-mail' | 'shared-platform';

/**
 * Reduces what a user typed (acme.com, www.Acme.com, https://acme.com/careers, careers@acme.com) to its
 * lowercase registrable domain (eTLD+1), or explains why it cannot be used as a company's official domain.
 */
export function normalizeOfficialDomain(input: string): { domain: string } | { problem: DomainProblem } {
  let value = input.trim().toLowerCase();
  if (value.includes('@')) value = value.slice(value.lastIndexOf('@') + 1);
  const info = parse(value.includes('://') ? value : `https://${value}`);
  if (!info.hostname || info.isIp || !info.domain || !info.domain.includes('.')) return { problem: 'invalid' };
  const domain = registrableDomain(info.hostname);
  if (!domain || !/^[a-z0-9.-]+$/.test(domain)) return { problem: 'invalid' };
  if (isFreeMailDomain(domain)) return { problem: 'free-mail' };
  if (SHARED_PLATFORM_DOMAINS.has(domain)) return { problem: 'shared-platform' };
  return { domain };
}

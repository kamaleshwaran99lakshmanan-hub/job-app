export type ParsedAtsUrl = { atsType: 'GREENHOUSE' | 'LEVER'; boardSlug: string; externalId: string };

const GREENHOUSE_HOSTS = new Set(['boards.greenhouse.io', 'job-boards.greenhouse.io']);
const LEVER_HOSTS = new Set(['jobs.lever.co']);
const SLUG = /^[A-Za-z0-9][A-Za-z0-9_-]{0,99}$/;
const NUMERIC_ID = /^\d{1,20}$/;
const LEVER_ID = /^[A-Za-z0-9-]{8,64}$/;

/**
 * Reads a public Greenhouse or Lever job URL and returns which board and posting it points at, or null
 * for anything else (other hosts, http, lookalike hosts, listing pages, odd ids).
 *
 *  - https://boards.greenhouse.io/<slug>/jobs/<id>   and   https://job-boards.greenhouse.io/<slug>/jobs/<id>
 *  - https://jobs.lever.co/<slug>/<id>   (optionally followed by /apply)
 */
export function parseAtsJobUrl(input: string): ParsedAtsUrl | null {
  let url: URL;
  try {
    url = new URL(input.trim());
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' || url.username || url.password || (url.port && url.port !== '443')) return null;
  const host = url.hostname.toLowerCase();
  const parts = url.pathname.split('/').filter(Boolean);

  if (GREENHOUSE_HOSTS.has(host)) {
    const [slug, jobs, id] = parts;
    if (parts.length >= 3 && jobs === 'jobs' && slug && id && SLUG.test(slug) && NUMERIC_ID.test(id)) {
      return { atsType: 'GREENHOUSE', boardSlug: slug, externalId: id };
    }
    return null;
  }
  if (LEVER_HOSTS.has(host)) {
    const [slug, id, tail] = parts;
    if ((parts.length === 2 || (parts.length === 3 && tail === 'apply')) && slug && id && SLUG.test(slug) && LEVER_ID.test(id)) {
      return { atsType: 'LEVER', boardSlug: slug, externalId: id };
    }
    return null;
  }
  return null;
}

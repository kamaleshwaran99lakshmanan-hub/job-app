import { describe, expect, it, vi } from 'vitest';
import {
  AtsFeedError,
  GreenhouseFeedClient,
  LeverFeedClient,
  parseGreenhouseFeed,
  parseLeverFeed,
} from '../src/jobs/ats-feed.client';
import {
  PoliteHttpClient,
  PoliteHttpError,
  RobotsDisallowedError,
  SCRAPER_USER_AGENT,
  isPathAllowed,
  parseRobots,
} from '../src/jobs/polite-http.client';

describe('Greenhouse parser', () => {
  it('maps jobs, unescapes entity-escaped HTML and converts it to text', () => {
    const jobs = parseGreenhouseFeed({
      jobs: [
        {
          id: 4001,
          title: 'Backend Engineer',
          absolute_url: 'https://boards.greenhouse.io/acme/jobs/4001',
          location: { name: 'Bengaluru' },
          content: '&lt;p&gt;Build &amp;amp; ship &lt;strong&gt;APIs&lt;/strong&gt;&lt;/p&gt;',
        },
      ],
    });
    expect(jobs).toEqual([
      {
        externalId: '4001',
        title: 'Backend Engineer',
        location: 'Bengaluru',
        url: 'https://boards.greenhouse.io/acme/jobs/4001',
        description: expect.stringContaining('Build & ship'),
      },
    ]);
    expect(jobs[0]?.description).not.toContain('<');
  });

  it('skips entries without id, title or a safe url, and tolerates a missing location', () => {
    const jobs = parseGreenhouseFeed({
      jobs: [
        { id: 1, title: 'Ok', absolute_url: 'https://x.example/1' },
        { title: 'No id', absolute_url: 'https://x.example/2' },
        { id: 3, title: '', absolute_url: 'https://x.example/3' },
        { id: 4, title: 'Bad url', absolute_url: 'javascript:alert(1)' },
      ],
    });
    expect(jobs.map((j) => j.externalId)).toEqual(['1']);
    expect(jobs[0]?.location).toBe('');
  });

  it('rejects an unexpected response shape', () => {
    expect(() => parseGreenhouseFeed({ nope: [] })).toThrow(AtsFeedError);
    expect(() => parseGreenhouseFeed(null)).toThrow(AtsFeedError);
  });

  it('requests the documented endpoint through the polite client', async () => {
    const getJson = vi.fn().mockResolvedValue({ jobs: [] });
    await new GreenhouseFeedClient({ getJson } as unknown as PoliteHttpClient).fetchJobs('acme');
    expect(getJson).toHaveBeenCalledWith('https://boards-api.greenhouse.io/v1/boards/acme/jobs?content=true');
  });
});

describe('Lever parser', () => {
  it('maps postings with plain description, lists and additional text', () => {
    const jobs = parseLeverFeed([
      {
        id: 'abc-123',
        text: 'Data Engineer',
        hostedUrl: 'https://jobs.lever.co/acme/abc-123',
        categories: { location: 'Remote' },
        descriptionPlain: 'Work on pipelines.',
        lists: [{ text: 'Requirements', content: '<li>SQL</li><li>Python</li>' }],
        additionalPlain: 'We are an equal opportunity employer.',
      },
    ]);
    expect(jobs).toHaveLength(1);
    expect(jobs[0]).toMatchObject({ externalId: 'abc-123', title: 'Data Engineer', location: 'Remote', url: 'https://jobs.lever.co/acme/abc-123' });
    expect(jobs[0]?.description).toContain('Work on pipelines.');
    expect(jobs[0]?.description).toContain('SQL');
    expect(jobs[0]?.description).toContain('equal opportunity');
  });

  it('falls back to allLocations and drops invalid postings', () => {
    const jobs = parseLeverFeed([
      { id: '1', text: 'A', hostedUrl: 'https://jobs.lever.co/a/1', categories: { allLocations: ['Pune'] } },
      { id: '2', text: 'B' },
    ]);
    expect(jobs.map((j) => [j.externalId, j.location])).toEqual([['1', 'Pune']]);
  });

  it('rejects a non-array response', () => {
    expect(() => parseLeverFeed({ ok: false })).toThrow(AtsFeedError);
  });

  it('requests the documented endpoint through the polite client', async () => {
    const getJson = vi.fn().mockResolvedValue([]);
    await new LeverFeedClient({ getJson } as unknown as PoliteHttpClient).fetchJobs('acme');
    expect(getJson).toHaveBeenCalledWith('https://api.lever.co/v0/postings/acme?mode=json');
  });
});

describe('robots.txt parsing', () => {
  it('prefers the group that names us, else *', () => {
    const rules = parseRobots('User-agent: *\nDisallow: /\n\nUser-agent: JobApplicationAssistantBot\nAllow: /\nDisallow: /private');
    expect(isPathAllowed(rules, '/v1/boards/acme/jobs')).toBe(true);
    expect(isPathAllowed(rules, '/private/x')).toBe(false);
    expect(isPathAllowed(parseRobots('User-agent: *\nDisallow: /v1/'), '/v1/boards')).toBe(false);
  });

  it('uses longest-match, wildcards and $ anchors; an empty Disallow allows everything', () => {
    const rules = parseRobots('User-agent: *\nDisallow: /a\nAllow: /a/public\nDisallow: /*.json$');
    expect(isPathAllowed(rules, '/a/secret')).toBe(false);
    expect(isPathAllowed(rules, '/a/public/x')).toBe(true);
    expect(isPathAllowed(rules, '/data.json')).toBe(false);
    expect(isPathAllowed(rules, '/data.json?x=1')).toBe(true);
    expect(isPathAllowed(parseRobots('User-agent: *\nDisallow:'), '/anything')).toBe(true);
  });
});

describe('PoliteHttpClient', () => {
  function harness(robots: { status: number; body?: string } | Error, data: () => Response = () => new Response('{"ok":true}', { status: 200 })) {
    let clock = 1_000_000;
    const slept: number[] = [];
    const calls: Array<{ url: string; init: RequestInit | undefined }> = [];
    const fetchImpl = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      calls.push({ url, init });
      if (url.endsWith('/robots.txt')) {
        if (robots instanceof Error) throw robots;
        return new Response(robots.body ?? '', { status: robots.status });
      }
      return data();
    });
    const client = new PoliteHttpClient({
      fetch: fetchImpl as unknown as typeof fetch,
      now: () => clock,
      sleep: async (ms) => {
        slept.push(ms);
        clock += ms;
      },
    });
    return { client, calls, slept, advance: (ms: number) => (clock += ms) };
  }

  it('sends the honest User-Agent and parses JSON', async () => {
    const h = harness({ status: 404 });
    expect(await h.client.getJson('https://api.example.com/feed')).toEqual({ ok: true });
    expect(h.calls.every((c) => (c.init?.headers as Record<string, string>)['user-agent'] === SCRAPER_USER_AGENT)).toBe(true);
    expect(SCRAPER_USER_AGENT).toMatch(/robots\.txt/);
    expect(h.calls.every((c) => c.init?.signal instanceof AbortSignal)).toBe(true);
  });

  it('refuses disallowed paths without requesting them', async () => {
    const h = harness({ status: 200, body: 'User-agent: *\nDisallow: /private' });
    await expect(h.client.getJson('https://api.example.com/private/feed')).rejects.toBeInstanceOf(RobotsDisallowedError);
    expect(h.calls.map((c) => c.url)).toEqual(['https://api.example.com/robots.txt']);
  });

  it('treats an unreachable robots.txt as disallow (and retries after the short failure TTL)', async () => {
    const h = harness(new Error('network down'));
    await expect(h.client.getJson('https://api.example.com/feed')).rejects.toBeInstanceOf(RobotsDisallowedError);
    const before = h.calls.length;
    await expect(h.client.getJson('https://api.example.com/feed')).rejects.toBeInstanceOf(RobotsDisallowedError);
    expect(h.calls.length).toBe(before); // cached failure
    h.advance(11 * 60 * 1000);
    await expect(h.client.getJson('https://api.example.com/feed')).rejects.toBeInstanceOf(RobotsDisallowedError);
    expect(h.calls.length).toBeGreaterThan(before); // re-fetched after 10 min
  });

  it('caches robots.txt for 24 hours per host', async () => {
    const h = harness({ status: 404 });
    await h.client.getJson('https://api.example.com/a');
    await h.client.getJson('https://api.example.com/b');
    expect(h.calls.filter((c) => c.url.endsWith('/robots.txt'))).toHaveLength(1);
    h.advance(23 * 3600 * 1000);
    await h.client.getJson('https://api.example.com/c');
    expect(h.calls.filter((c) => c.url.endsWith('/robots.txt'))).toHaveLength(1);
    h.advance(2 * 3600 * 1000);
    await h.client.getJson('https://api.example.com/d');
    expect(h.calls.filter((c) => c.url.endsWith('/robots.txt'))).toHaveLength(2);
    // another host has its own robots.txt
    await h.client.getJson('https://other.example.com/a');
    expect(h.calls.filter((c) => c.url === 'https://other.example.com/robots.txt')).toHaveLength(1);
  });

  it('keeps requests to one host at least 1s apart', async () => {
    const h = harness({ status: 404 });
    await h.client.getJson('https://api.example.com/a'); // robots + data, back to back
    expect(h.slept.length).toBeGreaterThan(0);
    expect(h.slept.every((ms) => ms > 0 && ms <= 1000)).toBe(true);
    const total = h.slept.reduce((a, b) => a + b, 0);
    expect(total).toBeGreaterThanOrEqual(1000);
  });

  it('rejects http, non-JSON bodies and error statuses', async () => {
    await expect(harness({ status: 404 }).client.getJson('http://api.example.com/a')).rejects.toBeInstanceOf(PoliteHttpError);
    await expect(harness({ status: 404 }, () => new Response('<html>', { status: 200 })).client.getJson('https://api.example.com/a')).rejects.toThrow(/valid JSON/);
    const err = await harness({ status: 404 }, () => new Response('nope', { status: 503 })).client.getJson('https://api.example.com/a').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(PoliteHttpError);
    expect((err as PoliteHttpError).status).toBe(503);
  });

  it('aborts a hanging request after the timeout', async () => {
    const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
      if (String(input).endsWith('/robots.txt')) return new Response('', { status: 404 });
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'TimeoutError' })));
      });
    }) as unknown as typeof fetch;
    const client = new PoliteHttpClient({ fetch: fetchImpl, timeoutMs: 50, minIntervalMs: 0 });
    await expect(client.getJson('https://api.example.com/slow')).rejects.toThrow(/timed out/);
  });
});

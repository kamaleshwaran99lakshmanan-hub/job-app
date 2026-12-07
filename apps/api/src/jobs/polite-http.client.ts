import { Injectable } from '@nestjs/common';

/** Honest identification: what we are, that we read public job boards, and that we obey robots.txt. */
export const SCRAPER_USER_AGENT = 'JobApplicationAssistantBot/1.0 (personal job-board reader; honours robots.txt)';
const ROBOTS_PRODUCT_TOKEN = 'jobapplicationassistantbot';

export const REQUEST_TIMEOUT_MS = 10_000;
export const MIN_REQUEST_INTERVAL_MS = 1_000;
export const ROBOTS_TTL_MS = 24 * 3600 * 1000;
/** A robots.txt we could not read is retried soon instead of blocking a host for a whole day. */
export const ROBOTS_FAILURE_TTL_MS = 10 * 60 * 1000;
const MAX_BODY_BYTES = 15 * 1024 * 1024;

export class PoliteHttpError extends Error {
  constructor(
    message: string,
    readonly status: number | null = null,
  ) {
    super(message);
    this.name = 'PoliteHttpError';
  }
}

export class RobotsDisallowedError extends PoliteHttpError {
  constructor(message: string) {
    super(message);
    this.name = 'RobotsDisallowedError';
  }
}

export interface PoliteHttpOptions {
  fetch?: typeof fetch;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  userAgent?: string;
  timeoutMs?: number;
  minIntervalMs?: number;
  robotsTtlMs?: number;
}

interface RobotsRule {
  allow: boolean;
  pattern: string;
}

/** `null` means the host has no robots.txt (everything allowed). */
type RobotsRules = RobotsRule[] | null;

interface RobotsEntry {
  rules: RobotsRules;
  /** Set when robots.txt could not be fetched: all paths are treated as disallowed until expiry. */
  unavailable: string | null;
  expiresAt: number;
}

/** Group parsing per RFC 9309: the most specific user-agent group wins, otherwise `*`. */
export function parseRobots(text: string, productToken = ROBOTS_PRODUCT_TOKEN): RobotsRule[] {
  const groups: Array<{ agents: string[]; rules: RobotsRule[] }> = [];
  let current: { agents: string[]; rules: RobotsRule[] } | null = null;
  let lastWasAgent = false;
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.replace(/#.*$/, '').trim();
    if (!line) continue;
    const idx = line.indexOf(':');
    if (idx === -1) continue;
    const key = line.slice(0, idx).trim().toLowerCase();
    const value = line.slice(idx + 1).trim();
    if (key === 'user-agent') {
      if (!current || !lastWasAgent) {
        current = { agents: [], rules: [] };
        groups.push(current);
      }
      current.agents.push(value.toLowerCase());
      lastWasAgent = true;
    } else if ((key === 'allow' || key === 'disallow') && current) {
      lastWasAgent = false;
      // An empty Disallow means "nothing is disallowed".
      if (value) current.rules.push({ allow: key === 'allow', pattern: value });
    } else {
      lastWasAgent = false;
    }
  }
  const named = groups.filter((g) => g.agents.some((a) => a !== '*' && productToken.includes(a)));
  const chosen = named.length > 0 ? named : groups.filter((g) => g.agents.includes('*'));
  return chosen.flatMap((g) => g.rules);
}

function patternToRegExp(pattern: string): RegExp {
  const anchored = pattern.endsWith('$');
  const body = (anchored ? pattern.slice(0, -1) : pattern).replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*');
  return new RegExp(`^${body}${anchored ? '$' : ''}`);
}

/** Longest matching pattern wins; Allow beats Disallow on a tie. */
export function isPathAllowed(rules: RobotsRule[], pathAndQuery: string): boolean {
  let best: { length: number; allow: boolean } | null = null;
  for (const rule of rules) {
    if (!patternToRegExp(rule.pattern).test(pathAndQuery)) continue;
    const length = rule.pattern.length;
    if (!best || length > best.length || (length === best.length && rule.allow)) best = { length, allow: rule.allow };
  }
  return best ? best.allow : true;
}

/**
 * The only way the scrapers reach the network. Per host it checks robots.txt (cached 24h),
 * spaces requests at least `minIntervalMs` apart, identifies itself honestly and enforces a hard timeout.
 */
@Injectable()
export class PoliteHttpClient {
  private readonly fetchImpl: typeof fetch;
  private readonly now: () => number;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly userAgent: string;
  private readonly timeoutMs: number;
  private readonly minIntervalMs: number;
  private readonly robotsTtlMs: number;
  private readonly robots = new Map<string, RobotsEntry>();
  private readonly robotsInFlight = new Map<string, Promise<RobotsEntry>>();
  private readonly gates = new Map<string, Promise<void>>();
  private readonly lastRequestAt = new Map<string, number>();

  constructor(options: PoliteHttpOptions = {}) {
    this.fetchImpl = options.fetch ?? ((input, init) => fetch(input, init));
    this.now = options.now ?? Date.now;
    this.sleep = options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
    this.userAgent = options.userAgent ?? SCRAPER_USER_AGENT;
    this.timeoutMs = options.timeoutMs ?? REQUEST_TIMEOUT_MS;
    this.minIntervalMs = options.minIntervalMs ?? MIN_REQUEST_INTERVAL_MS;
    this.robotsTtlMs = options.robotsTtlMs ?? ROBOTS_TTL_MS;
  }

  async getJson(url: string): Promise<unknown> {
    const target = new URL(url);
    if (target.protocol !== 'https:') throw new PoliteHttpError('Only https URLs can be fetched');
    await this.assertAllowed(target);
    const res = await this.request(target, 'application/json');
    const text = await readCapped(res);
    try {
      return JSON.parse(text);
    } catch {
      throw new PoliteHttpError('The response was not valid JSON', res.status);
    }
  }

  private async assertAllowed(target: URL): Promise<void> {
    const entry = await this.robotsFor(target);
    if (entry.unavailable) throw new RobotsDisallowedError(`robots.txt for ${target.host} is unavailable (${entry.unavailable}); not fetching`);
    if (entry.rules && !isPathAllowed(entry.rules, `${target.pathname}${target.search}`)) {
      throw new RobotsDisallowedError(`robots.txt for ${target.host} disallows ${target.pathname}`);
    }
  }

  private robotsFor(target: URL): Promise<RobotsEntry> {
    const host = target.host;
    const cached = this.robots.get(host);
    if (cached && cached.expiresAt > this.now()) return Promise.resolve(cached);
    const pending = this.robotsInFlight.get(host);
    if (pending) return pending;
    const load = this.loadRobots(target).finally(() => this.robotsInFlight.delete(host));
    this.robotsInFlight.set(host, load);
    return load;
  }

  private async loadRobots(target: URL): Promise<RobotsEntry> {
    const robotsUrl = new URL('/robots.txt', target.origin);
    let entry: RobotsEntry;
    try {
      const res = await this.request(robotsUrl, 'text/plain', true);
      if (res.status === 404 || res.status === 410 || (res.status >= 400 && res.status < 500)) {
        entry = { rules: null, unavailable: null, expiresAt: this.now() + this.robotsTtlMs };
      } else if (!res.ok) {
        entry = { rules: null, unavailable: `HTTP ${res.status}`, expiresAt: this.now() + ROBOTS_FAILURE_TTL_MS };
      } else {
        entry = { rules: parseRobots(await readCapped(res)), unavailable: null, expiresAt: this.now() + this.robotsTtlMs };
      }
    } catch (err) {
      entry = { rules: null, unavailable: err instanceof Error ? err.message : 'request failed', expiresAt: this.now() + ROBOTS_FAILURE_TTL_MS };
    }
    this.robots.set(target.host, entry);
    return entry;
  }

  /** Issues one throttled request. With `allowErrorStatus` a non-2xx response is returned instead of thrown. */
  private async request(url: URL, accept: string, allowErrorStatus = false): Promise<Response> {
    await this.throttle(url.host);
    let res: Response;
    try {
      res = await this.fetchImpl(url.toString(), {
        method: 'GET',
        headers: { 'user-agent': this.userAgent, accept },
        redirect: 'follow',
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (err) {
      const timedOut = err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError');
      throw new PoliteHttpError(timedOut ? `Request to ${url.host} timed out after ${this.timeoutMs} ms` : `Request to ${url.host} failed`);
    }
    if (!res.ok && !allowErrorStatus) throw new PoliteHttpError(`${url.host} answered HTTP ${res.status}`, res.status);
    return res;
  }

  /** Serialises requests per host and keeps them at least `minIntervalMs` apart. */
  private async throttle(host: string): Promise<void> {
    const previous = this.gates.get(host) ?? Promise.resolve();
    const slot = previous.then(async () => {
      const last = this.lastRequestAt.get(host);
      if (last !== undefined) {
        const wait = last + this.minIntervalMs - this.now();
        if (wait > 0) await this.sleep(wait);
      }
      this.lastRequestAt.set(host, this.now());
    });
    this.gates.set(
      host,
      slot.catch(() => undefined),
    );
    await slot;
  }
}

async function readCapped(res: Response): Promise<string> {
  const declared = Number(res.headers.get('content-length') ?? 0);
  if (declared > MAX_BODY_BYTES) throw new PoliteHttpError('The response is too large', res.status);
  const text = await res.text();
  if (text.length > MAX_BODY_BYTES) throw new PoliteHttpError('The response is too large', res.status);
  return text;
}

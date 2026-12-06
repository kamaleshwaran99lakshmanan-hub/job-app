import { Injectable } from '@nestjs/common';
import { convert } from 'html-to-text';
import { z } from 'zod';
import { PoliteHttpClient } from './polite-http.client';

export type AtsProvider = 'GREENHOUSE' | 'LEVER';

/** One job as read from an official ATS feed, already cleaned and bounded. */
export interface FeedJob {
  externalId: string;
  title: string;
  location: string;
  url: string;
  /** Plain text. */
  description: string;
}

/**
 * A source of jobs for one ATS vendor. Tests substitute fakes: no live HTTP is made from tests.
 * A rejected promise means the fetch failed; callers must then keep existing jobs untouched.
 */
export interface AtsFeedClient {
  readonly provider: AtsProvider;
  fetchJobs(boardSlug: string): Promise<FeedJob[]>;
}

export const ATS_FEED_CLIENTS = Symbol('ATS_FEED_CLIENTS');

export class AtsFeedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AtsFeedError';
  }
}

export const MAX_DESCRIPTION_CHARS = 20_000;

const unescapeEntities = (s: string): string =>
  s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&');

export function htmlToPlainText(html: string): string {
  const text = convert(html, {
    wordwrap: false,
    selectors: [
      { selector: 'a', options: { ignoreHref: true } },
      { selector: 'img', format: 'skip' },
    ],
  });
  return text.replace(/\n{3,}/g, '\n\n').trim().slice(0, MAX_DESCRIPTION_CHARS);
}

const clip = (v: unknown, max: number): string => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, max) : '');

function cleanUrl(v: unknown): string | null {
  if (typeof v !== 'string') return null;
  try {
    const u = new URL(v.trim());
    return u.protocol === 'https:' || u.protocol === 'http:' ? u.toString().slice(0, 1000) : null;
  } catch {
    return null;
  }
}

function toJob(raw: { id: unknown; title: unknown; url: unknown; location: unknown; description: string }): FeedJob | null {
  const id = typeof raw.id === 'number' || typeof raw.id === 'string' ? String(raw.id).trim().slice(0, 200) : '';
  const title = clip(raw.title, 300);
  const url = cleanUrl(raw.url);
  if (!id || !title || !url) return null;
  return { externalId: id, title, location: clip(raw.location, 300), url, description: raw.description };
}

// ---------- Greenhouse ----------

const GreenhouseFeedSchema = z.object({
  jobs: z.array(
    z
      .object({
        id: z.union([z.number(), z.string()]).optional(),
        title: z.unknown().optional(),
        absolute_url: z.unknown().optional(),
        location: z.object({ name: z.unknown().optional() }).partial().nullish(),
        content: z.unknown().optional(),
      })
      .passthrough(),
  ),
});

/** `content=true` returns entity-escaped HTML, so it is unescaped once and then converted to text. */
export function parseGreenhouseFeed(data: unknown): FeedJob[] {
  const parsed = GreenhouseFeedSchema.safeParse(data);
  if (!parsed.success) throw new AtsFeedError('Greenhouse returned an unexpected response shape');
  return parsed.data.jobs.flatMap((j) => {
    const content = typeof j.content === 'string' ? htmlToPlainText(unescapeEntities(j.content)) : '';
    const job = toJob({ id: j.id, title: j.title, url: j.absolute_url, location: j.location?.name, description: content });
    return job ? [job] : [];
  });
}

@Injectable()
export class GreenhouseFeedClient implements AtsFeedClient {
  readonly provider = 'GREENHOUSE' as const;

  constructor(private readonly http: PoliteHttpClient) {}

  async fetchJobs(boardSlug: string): Promise<FeedJob[]> {
    const url = `https://boards-api.greenhouse.io/v1/boards/${encodeURIComponent(boardSlug)}/jobs?content=true`;
    return parseGreenhouseFeed(await this.http.getJson(url));
  }
}

// ---------- Lever ----------

const LeverFeedSchema = z.array(
  z
    .object({
      id: z.union([z.number(), z.string()]).optional(),
      text: z.unknown().optional(),
      hostedUrl: z.unknown().optional(),
      categories: z.object({ location: z.unknown().optional(), allLocations: z.array(z.unknown()).optional() }).partial().nullish(),
      descriptionPlain: z.unknown().optional(),
      description: z.unknown().optional(),
      additionalPlain: z.unknown().optional(),
      lists: z.array(z.object({ text: z.unknown().optional(), content: z.unknown().optional() }).passthrough()).nullish(),
    })
    .passthrough(),
);

export function parseLeverFeed(data: unknown): FeedJob[] {
  const parsed = LeverFeedSchema.safeParse(data);
  if (!parsed.success) throw new AtsFeedError('Lever returned an unexpected response shape');
  return parsed.data.flatMap((p) => {
    const intro = typeof p.descriptionPlain === 'string' ? p.descriptionPlain : typeof p.description === 'string' ? htmlToPlainText(p.description) : '';
    const lists = (p.lists ?? [])
      .map((l) => `${typeof l.text === 'string' ? l.text : ''}\n${typeof l.content === 'string' ? htmlToPlainText(l.content) : ''}`.trim())
      .filter(Boolean);
    const extra = typeof p.additionalPlain === 'string' ? p.additionalPlain : '';
    const description = [intro, ...lists, extra].filter(Boolean).join('\n\n').trim().slice(0, MAX_DESCRIPTION_CHARS);
    const location = p.categories?.location ?? p.categories?.allLocations?.find((l) => typeof l === 'string');
    const job = toJob({ id: p.id, title: p.text, url: p.hostedUrl, location, description });
    return job ? [job] : [];
  });
}

@Injectable()
export class LeverFeedClient implements AtsFeedClient {
  readonly provider = 'LEVER' as const;

  constructor(private readonly http: PoliteHttpClient) {}

  async fetchJobs(boardSlug: string): Promise<FeedJob[]> {
    const url = `https://api.lever.co/v0/postings/${encodeURIComponent(boardSlug)}?mode=json`;
    return parseLeverFeed(await this.http.getJson(url));
  }
}

import { Inject, Injectable } from '@nestjs/common';
import { GOOGLE_SETTINGS, type GoogleSettings } from '../auth/auth.types';

const TOKEN_ENDPOINT = 'https://oauth2.googleapis.com/token';
const GMAIL_BASE = 'https://gmail.googleapis.com/gmail/v1/users/me';
const REQUEST_TIMEOUT_MS = 15_000;

/** Largest raw RFC 2822 message that is decoded and parsed (same cap as .eml uploads). */
export const MAX_RAW_MESSAGE_BYTES = 5 * 1024 * 1024;
export const DEFAULT_RECENT_QUERY = 'newer_than:7d';
export const DEFAULT_RECENT_MAX_RESULTS = 50;

/** The refresh token was revoked or expired (invalid_grant / 401): the user must reconnect Gmail. */
export class GmailTokenRevokedError extends Error {
  constructor(message = 'Gmail refresh token is no longer valid') {
    super(message);
    this.name = 'GmailTokenRevokedError';
  }
}

/** The stored historyId is too old for Gmail to serve (HTTP 404): fall back to a recent-messages scan. */
export class GmailHistoryExpiredError extends Error {
  constructor(message = 'Gmail historyId expired') {
    super(message);
    this.name = 'GmailHistoryExpiredError';
  }
}

/** The message was deleted between listing and fetching. Permanent for that message. */
export class GmailMessageNotFoundError extends Error {
  constructor(message = 'Gmail message not found') {
    super(message);
    this.name = 'GmailMessageNotFoundError';
  }
}

/** The raw message is larger than MAX_RAW_MESSAGE_BYTES. Permanent for that message. */
export class GmailMessageTooLargeError extends Error {
  constructor(message = 'Gmail message exceeds the 5 MB limit') {
    super(message);
    this.name = 'GmailMessageTooLargeError';
  }
}

/** Any other Gmail/Google failure (network, 429, 5xx). Treated as transient. */
export class GmailApiError extends Error {
  constructor(
    message: string,
    readonly status: number | null = null,
  ) {
    super(message);
    this.name = 'GmailApiError';
  }
}

export interface GmailProfile {
  emailAddress: string;
  historyId: string;
}

export interface GmailHistoryResult {
  /** Ids of messages added since the start historyId (deduplicated, oldest first). */
  messageIds: string[];
  /** Mailbox historyId at the time of the call: the next checkpoint. */
  historyId: string;
}

/**
 * Seam over the Gmail REST API. Tests substitute a fake: no live Google call is ever made from a test.
 * Declared as an abstract class so it doubles as the Nest injection token.
 */
export abstract class GmailApiClient {
  /** @throws GmailTokenRevokedError on invalid_grant or 401. */
  abstract refreshAccessToken(refreshToken: string): Promise<string>;
  abstract getProfile(accessToken: string): Promise<GmailProfile>;
  /** Follows pagination. @throws GmailHistoryExpiredError on 404. */
  abstract listHistory(accessToken: string, startHistoryId: string): Promise<GmailHistoryResult>;
  /** Message ids matching a Gmail search, newest first. */
  abstract listRecentMessages(accessToken: string, query?: string, maxResults?: number): Promise<string[]>;
  /** Decoded RFC 2822 bytes. @throws GmailMessageNotFoundError | GmailMessageTooLargeError */
  abstract getRawMessage(accessToken: string, messageId: string): Promise<Buffer>;
}

interface HistoryPage {
  history?: Array<{ messagesAdded?: Array<{ message?: { id?: string } }> }>;
  nextPageToken?: string;
  historyId?: string;
}

@Injectable()
export class GoogleGmailApiClient extends GmailApiClient {
  constructor(@Inject(GOOGLE_SETTINGS) private readonly settings: GoogleSettings) {
    super();
  }

  async refreshAccessToken(refreshToken: string): Promise<string> {
    const { clientId, clientSecret } = this.settings;
    if (!clientId || !clientSecret) throw new GmailApiError('Google OAuth is not configured');
    const res = await this.fetchJson(TOKEN_ENDPOINT, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: clientId,
        client_secret: clientSecret,
        refresh_token: refreshToken,
        grant_type: 'refresh_token',
      }),
    });
    // Bodies and tokens are never included in error messages or logs.
    if (res.status === 401) throw new GmailTokenRevokedError();
    if (res.status === 400) {
      const body = (await res.json().catch(() => ({}))) as { error?: unknown };
      if (body.error === 'invalid_grant') throw new GmailTokenRevokedError();
      throw new GmailApiError('Google token refresh was rejected (HTTP 400)', 400);
    }
    if (!res.ok) throw new GmailApiError(`Google token refresh failed (HTTP ${res.status})`, res.status);
    const body = (await res.json()) as { access_token?: string };
    if (!body.access_token) throw new GmailApiError('Google did not return an access token');
    return body.access_token;
  }

  async getProfile(accessToken: string): Promise<GmailProfile> {
    const res = await this.gmail(accessToken, '/profile');
    await this.expectOk(res, 'profile');
    const body = (await res.json()) as Partial<GmailProfile>;
    if (!body.emailAddress || !body.historyId) throw new GmailApiError('Gmail profile response was incomplete');
    return { emailAddress: body.emailAddress, historyId: String(body.historyId) };
  }

  async listHistory(accessToken: string, startHistoryId: string): Promise<GmailHistoryResult> {
    const ids = new Set<string>();
    let historyId = startHistoryId;
    let pageToken: string | undefined;
    do {
      const params = new URLSearchParams({ startHistoryId, historyTypes: 'messageAdded', labelId: 'INBOX', maxResults: '500' });
      if (pageToken) params.set('pageToken', pageToken);
      const res = await this.gmail(accessToken, `/history?${params.toString()}`);
      if (res.status === 404) throw new GmailHistoryExpiredError();
      await this.expectOk(res, 'history');
      const page = (await res.json()) as HistoryPage;
      for (const entry of page.history ?? []) {
        for (const added of entry.messagesAdded ?? []) if (added.message?.id) ids.add(added.message.id);
      }
      if (page.historyId) historyId = String(page.historyId);
      pageToken = page.nextPageToken;
    } while (pageToken);
    return { messageIds: [...ids], historyId };
  }

  async listRecentMessages(
    accessToken: string,
    query = DEFAULT_RECENT_QUERY,
    maxResults = DEFAULT_RECENT_MAX_RESULTS,
  ): Promise<string[]> {
    const params = new URLSearchParams({ q: query, maxResults: String(maxResults), labelIds: 'INBOX' });
    const res = await this.gmail(accessToken, `/messages?${params.toString()}`);
    await this.expectOk(res, 'messages.list');
    const body = (await res.json()) as { messages?: Array<{ id?: string }> };
    return (body.messages ?? []).map((m) => m.id).filter((id): id is string => !!id);
  }

  async getRawMessage(accessToken: string, messageId: string): Promise<Buffer> {
    const res = await this.gmail(accessToken, `/messages/${encodeURIComponent(messageId)}?format=raw`);
    if (res.status === 404) throw new GmailMessageNotFoundError();
    await this.expectOk(res, 'messages.get');
    const body = (await res.json()) as { raw?: string };
    if (!body.raw) throw new GmailApiError('Gmail message had no raw payload');
    return decodeRawMessage(body.raw);
  }

  private gmail(accessToken: string, path: string): Promise<Response> {
    return this.fetchJson(`${GMAIL_BASE}${path}`, { headers: { authorization: `Bearer ${accessToken}` } });
  }

  private async fetchJson(url: string, init: RequestInit): Promise<Response> {
    try {
      return await fetch(url, { ...init, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
    } catch (err) {
      throw new GmailApiError(`Gmail request failed: ${err instanceof Error ? err.name : 'network error'}`);
    }
  }

  private async expectOk(res: Response, what: string): Promise<void> {
    if (res.ok) return;
    if (res.status === 401) throw new GmailTokenRevokedError('Gmail rejected the access token (HTTP 401)');
    throw new GmailApiError(`Gmail ${what} failed (HTTP ${res.status})`, res.status);
  }
}

/** Gmail returns base64url; the size cap is enforced before allocating the decoded buffer. */
export function decodeRawMessage(raw: string): Buffer {
  const estimated = Math.floor((raw.length * 3) / 4);
  if (estimated > MAX_RAW_MESSAGE_BYTES + 3) throw new GmailMessageTooLargeError();
  const buffer = Buffer.from(raw, 'base64url');
  if (buffer.length > MAX_RAW_MESSAGE_BYTES) throw new GmailMessageTooLargeError();
  return buffer;
}

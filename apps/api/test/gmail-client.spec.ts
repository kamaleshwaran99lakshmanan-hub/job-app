import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  GmailApiError,
  GmailHistoryExpiredError,
  GmailMessageNotFoundError,
  GmailMessageTooLargeError,
  GmailTokenRevokedError,
  GoogleGmailApiClient,
  MAX_RAW_MESSAGE_BYTES,
  decodeRawMessage,
} from '../src/gmail/gmail-api.client';

const client = new GoogleGmailApiClient({ clientId: 'cid', clientSecret: 'secret', redirectUri: 'http://x/cb' });
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

function mockFetch(...responses: Array<Response | Error>) {
  const spy = vi.spyOn(globalThis, 'fetch');
  for (const r of responses) r instanceof Error ? spy.mockRejectedValueOnce(r) : spy.mockResolvedValueOnce(r);
  return spy;
}

afterEach(() => vi.restoreAllMocks());

describe('GoogleGmailApiClient.refreshAccessToken', () => {
  it('returns the access token and posts the refresh grant', async () => {
    const spy = mockFetch(json({ access_token: 'at-1', expires_in: 3599 }));
    await expect(client.refreshAccessToken('rt-1')).resolves.toBe('at-1');
    const [url, init] = spy.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://oauth2.googleapis.com/token');
    const body = String(init.body);
    expect(body).toContain('grant_type=refresh_token');
    expect(body).toContain('refresh_token=rt-1');
  });

  it('throws GmailTokenRevokedError on invalid_grant', async () => {
    mockFetch(json({ error: 'invalid_grant', error_description: 'Token has been expired or revoked.' }, 400));
    await expect(client.refreshAccessToken('rt')).rejects.toBeInstanceOf(GmailTokenRevokedError);
  });

  it('throws GmailTokenRevokedError on 401', async () => {
    mockFetch(json({ error: 'unauthorized' }, 401));
    await expect(client.refreshAccessToken('rt')).rejects.toBeInstanceOf(GmailTokenRevokedError);
  });

  it('treats other failures as transient GmailApiError and never leaks the token', async () => {
    mockFetch(json({ error: 'backend_error' }, 503));
    const err = await client.refreshAccessToken('super-secret-rt').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(GmailApiError);
    expect(err).not.toBeInstanceOf(GmailTokenRevokedError);
    expect(String((err as Error).message)).not.toContain('super-secret-rt');
  });

  it('maps a network failure to GmailApiError', async () => {
    mockFetch(new TypeError('fetch failed'));
    await expect(client.refreshAccessToken('rt')).rejects.toBeInstanceOf(GmailApiError);
  });
});

describe('GoogleGmailApiClient.getProfile', () => {
  it('returns emailAddress and historyId as strings', async () => {
    mockFetch(json({ emailAddress: 'me@gmail.com', historyId: 12345, messagesTotal: 9 }));
    await expect(client.getProfile('at')).resolves.toEqual({ emailAddress: 'me@gmail.com', historyId: '12345' });
  });
});

describe('GoogleGmailApiClient.listHistory', () => {
  it('paginates, collects messagesAdded ids without duplicates and returns the newest historyId', async () => {
    const spy = mockFetch(
      json({ history: [{ messagesAdded: [{ message: { id: 'a' } }, { message: { id: 'b' } }] }], nextPageToken: 'p2', historyId: '2000' }),
      json({ history: [{ messagesAdded: [{ message: { id: 'b' } }, { message: { id: 'c' } }] }, { labelsAdded: [] }], historyId: '2100' }),
    );
    await expect(client.listHistory('at', '1500')).resolves.toEqual({ messageIds: ['a', 'b', 'c'], historyId: '2100' });
    expect(spy).toHaveBeenCalledTimes(2);
    const first = new URL((spy.mock.calls[0] as [string])[0]);
    expect(first.searchParams.get('startHistoryId')).toBe('1500');
    expect(first.searchParams.get('historyTypes')).toBe('messageAdded');
    expect(new URL((spy.mock.calls[1] as [string])[0]).searchParams.get('pageToken')).toBe('p2');
  });

  it('keeps the start historyId when nothing changed', async () => {
    mockFetch(json({ historyId: '1500' }));
    await expect(client.listHistory('at', '1500')).resolves.toEqual({ messageIds: [], historyId: '1500' });
  });

  it('throws GmailHistoryExpiredError on 404', async () => {
    mockFetch(json({ error: { code: 404 } }, 404));
    await expect(client.listHistory('at', '1')).rejects.toBeInstanceOf(GmailHistoryExpiredError);
  });
});

describe('GoogleGmailApiClient.listRecentMessages', () => {
  it('defaults to newer_than:7d and 50 results', async () => {
    const spy = mockFetch(json({ messages: [{ id: 'm1' }, { id: 'm2' }] }));
    await expect(client.listRecentMessages('at')).resolves.toEqual(['m1', 'm2']);
    const url = new URL((spy.mock.calls[0] as [string])[0]);
    expect(url.searchParams.get('q')).toBe('newer_than:7d');
    expect(url.searchParams.get('maxResults')).toBe('50');
  });

  it('returns an empty list when the mailbox has no matches', async () => {
    mockFetch(json({ resultSizeEstimate: 0 }));
    await expect(client.listRecentMessages('at')).resolves.toEqual([]);
  });
});

describe('GoogleGmailApiClient.getRawMessage', () => {
  it('decodes base64url RFC 2822 bytes', async () => {
    const raw = Buffer.from('From: a@b.c\r\nSubject: hi\r\n\r\nbody é ✓', 'utf8');
    mockFetch(json({ id: 'm1', raw: raw.toString('base64url') }));
    const out = await client.getRawMessage('at', 'm1');
    expect(Buffer.isBuffer(out)).toBe(true);
    expect(out.equals(raw)).toBe(true);
  });

  it('throws GmailMessageNotFoundError on 404', async () => {
    mockFetch(json({}, 404));
    await expect(client.getRawMessage('at', 'gone')).rejects.toBeInstanceOf(GmailMessageNotFoundError);
  });

  it('rejects messages over 5 MB before decoding', () => {
    const big = Buffer.alloc(MAX_RAW_MESSAGE_BYTES + 1024, 'a').toString('base64url');
    expect(() => decodeRawMessage(big)).toThrow(GmailMessageTooLargeError);
    const ok = Buffer.alloc(1024, 'a').toString('base64url');
    expect(decodeRawMessage(ok)).toHaveLength(1024);
  });
});

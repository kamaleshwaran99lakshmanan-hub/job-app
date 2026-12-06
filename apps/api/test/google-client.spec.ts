import { afterEach, describe, expect, it, vi } from 'vitest';
import { GOOGLE_SCOPES, GoogleOAuthClient, readIdToken } from '../src/auth/google-oauth.client';

const settings = { clientId: 'cid.apps.googleusercontent.com', clientSecret: 'secret', redirectUri: 'http://localhost:3001/auth/google/callback' };
const NOW = 1_800_000_000;

function idToken(claims: Record<string, unknown>): string {
  const enc = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');
  return `${enc({ alg: 'RS256' })}.${enc(claims)}.sig`;
}
const good = { iss: 'https://accounts.google.com', aud: settings.clientId, exp: NOW + 600, email: 'Person@Gmail.com', email_verified: true };

describe('readIdToken', () => {
  it('returns the lower-cased verified email', () => {
    expect(readIdToken(idToken(good), settings.clientId, NOW)).toBe('person@gmail.com');
  });
  it.each([
    ['wrong issuer', { ...good, iss: 'https://evil.example' }, /issuer/],
    ['wrong audience', { ...good, aud: 'other' }, /audience/],
    ['expired', { ...good, exp: NOW - 1 }, /expired/],
    ['unverified email', { ...good, email_verified: false }, /verified/],
    ['no email', { ...good, email: undefined }, /verified/],
  ])('rejects %s', (_n, claims, re) => {
    expect(() => readIdToken(idToken(claims), settings.clientId, NOW)).toThrow(re);
  });
  it('rejects malformed tokens', () => {
    expect(() => readIdToken('garbage', settings.clientId, NOW)).toThrow();
  });
});

describe('GoogleOAuthClient', () => {
  afterEach(() => vi.restoreAllMocks());

  it('builds an offline, consent-forcing, read-only Gmail URL', () => {
    const url = new URL(new GoogleOAuthClient(settings).buildAuthUrl('state123'));
    expect(url.origin + url.pathname).toBe('https://accounts.google.com/o/oauth2/v2/auth');
    expect(url.searchParams.get('scope')).toBe(GOOGLE_SCOPES);
    expect(GOOGLE_SCOPES).toBe('openid email https://www.googleapis.com/auth/gmail.readonly');
    expect(url.searchParams.get('access_type')).toBe('offline');
    expect(url.searchParams.get('prompt')).toBe('consent');
    expect(url.searchParams.get('state')).toBe('state123');
    expect(url.searchParams.get('response_type')).toBe('code');
  });

  it('is unconfigured without client credentials', () => {
    expect(new GoogleOAuthClient({ redirectUri: 'x' }).isConfigured()).toBe(false);
    expect(new GoogleOAuthClient(settings).isConfigured()).toBe(true);
  });

  it('exchanges a code via the token endpoint (mocked fetch)', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(
      async () => new Response(JSON.stringify({ id_token: idToken({ ...good, exp: Math.floor(Date.now() / 1000) + 600 }), refresh_token: 'rt' }), { status: 200 }),
    );
    await expect(new GoogleOAuthClient(settings).exchangeCode('the-code')).resolves.toEqual({ email: 'person@gmail.com', refreshToken: 'rt' });
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://oauth2.googleapis.com/token');
    expect(String(init.body)).toContain('grant_type=authorization_code');
  });

  it('returns refreshToken null when Google omits it', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(
      async () => new Response(JSON.stringify({ id_token: idToken({ ...good, exp: Math.floor(Date.now() / 1000) + 600 }) }), { status: 200 }),
    );
    await expect(new GoogleOAuthClient(settings).exchangeCode('c')).resolves.toMatchObject({ refreshToken: null });
  });

  it('errors without leaking the code or response body', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response('{"error":"invalid_grant","refresh_token":"leak"}', { status: 400 }));
    const err = await new GoogleOAuthClient(settings).exchangeCode('secret-code').catch((e: Error) => e.message);
    expect(err).toBe('Google token exchange failed (HTTP 400)');
  });
});

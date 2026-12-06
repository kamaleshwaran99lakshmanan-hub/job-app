import { Inject, Injectable } from '@nestjs/common';
import { GOOGLE_SETTINGS, type GoogleSettings } from './auth.types';

export const GOOGLE_SCOPES = 'openid email https://www.googleapis.com/auth/gmail.readonly';
const AUTH_ENDPOINT = 'https://accounts.google.com/o/oauth2/v2/auth';
const TOKEN_ENDPOINT = 'https://oauth2.googleapis.com/token';
const GOOGLE_ISSUERS = new Set(['https://accounts.google.com', 'accounts.google.com']);

export interface GoogleIdentity {
  email: string;
  /** Google only returns this on the first consent; null on some re-logins. */
  refreshToken: string | null;
}

/**
 * Reads the identity out of an id_token received straight from Google's token endpoint over TLS
 * (OpenID Connect allows skipping signature verification in that case) and checks the claims.
 */
export function readIdToken(idToken: string, clientId: string, nowSeconds = Math.floor(Date.now() / 1000)): string {
  const part = idToken.split('.')[1];
  if (!part) throw new Error('Malformed id_token');
  const claims = JSON.parse(Buffer.from(part, 'base64url').toString('utf8')) as Record<string, unknown>;
  if (typeof claims.iss !== 'string' || !GOOGLE_ISSUERS.has(claims.iss)) throw new Error('id_token issuer is not Google');
  const aud = claims.aud;
  if (aud !== clientId && !(Array.isArray(aud) && aud.includes(clientId))) throw new Error('id_token audience mismatch');
  if (typeof claims.exp !== 'number' || claims.exp < nowSeconds) throw new Error('id_token expired');
  if (typeof claims.email !== 'string' || claims.email_verified !== true) throw new Error('Google email is missing or not verified');
  return claims.email.toLowerCase();
}

/** Thin seam over Google's OAuth endpoints so tests never touch the network. */
@Injectable()
export class GoogleOAuthClient {
  constructor(@Inject(GOOGLE_SETTINGS) private readonly settings: GoogleSettings) {}

  isConfigured(): boolean {
    return !!this.settings.clientId && !!this.settings.clientSecret;
  }

  buildAuthUrl(state: string): string {
    const url = new URL(AUTH_ENDPOINT);
    url.search = new URLSearchParams({
      client_id: this.settings.clientId ?? '',
      redirect_uri: this.settings.redirectUri,
      response_type: 'code',
      scope: GOOGLE_SCOPES,
      state,
      access_type: 'offline',
      prompt: 'consent',
    }).toString();
    return url.toString();
  }

  async exchangeCode(code: string): Promise<GoogleIdentity> {
    const { clientId, clientSecret, redirectUri } = this.settings;
    if (!clientId || !clientSecret) throw new Error('Google OAuth is not configured');
    const res = await fetch(TOKEN_ENDPOINT, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        code,
        client_id: clientId,
        client_secret: clientSecret,
        redirect_uri: redirectUri,
        grant_type: 'authorization_code',
      }),
      signal: AbortSignal.timeout(10_000),
    });
    // Never include the response body or the code in errors: they can carry tokens.
    if (!res.ok) throw new Error(`Google token exchange failed (HTTP ${res.status})`);
    const body = (await res.json()) as { id_token?: string; refresh_token?: string };
    if (!body.id_token) throw new Error('Google did not return an id_token');
    return { email: readIdToken(body.id_token, clientId), refreshToken: body.refresh_token ?? null };
  }
}

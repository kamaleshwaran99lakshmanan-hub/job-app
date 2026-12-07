export interface AuthUser {
  id: string;
  email: string;
}

/** Minimal request/response shapes so we do not depend on Express types. */
export interface HttpRequest {
  headers: Record<string, string | string[] | undefined>;
  user?: AuthUser;
  /** Scope claim of the token that authenticated this request (undefined = full web session). */
  authScope?: string;
}

export interface HttpResponse {
  setHeader(name: string, value: string | string[]): unknown;
}

export interface AuthSettings {
  jwtSecret: string;
  jwtExpiresIn: string;
  appWebUrl: string;
  /** True only when ALLOW_DEV_LOGIN=true and NODE_ENV is not production. */
  allowDevLogin: boolean;
  production: boolean;
}

export const AUTH_SETTINGS = Symbol('AUTH_SETTINGS');
export const GOOGLE_SETTINGS = Symbol('GOOGLE_SETTINGS');

export interface GoogleSettings {
  clientId?: string;
  clientSecret?: string;
  redirectUri: string;
}

export const SESSION_COOKIE = 'ja_session';
export const OAUTH_STATE_COOKIE = 'ja_oauth_state';

import {
  AuthMeResponseSchema,
  DeleteEmailResponseSchema,
  EmailListResponseSchema,
  HealthResponseSchema,
  RiskReportResponseSchema,
  TriggerSyncResponseSchema,
  type AuthMeResponse,
  type CheckPasteEmailRequest,
  type EmailListResponse,
  type EmailSource,
  type HealthResponse,
  type RiskBand,
  type RiskReportResponse,
  type TriggerSyncResponse,
} from '@job-assistant/shared';
import { ApiError } from './errors';

export { ApiError } from './errors';

export const MAX_EML_BYTES = 5 * 1024 * 1024;

/** Fired on a 401 from any non-auth endpoint so the app can fall back to the login screen. */
export const UNAUTHORIZED_EVENT = 'ja:unauthorized';

export const CONSENT_VERSION = 'v1.0';

export function baseUrl(): string {
  return (import.meta.env.VITE_API_URL || 'http://localhost:3001').replace(/\/$/, '');
}

export type PasteInput = Omit<CheckPasteEmailRequest, 'source'> & { source?: 'PASTE' };

async function toApiError(res: Response): Promise<ApiError> {
  let detail = '';
  try {
    const body = (await res.json()) as { message?: unknown; issues?: Array<{ path?: string; message?: string }> };
    if (typeof body.message === 'string') detail = body.message;
    else if (Array.isArray(body.message)) detail = body.message.join('; ');
    if (body.issues?.length) {
      detail = `${detail ? `${detail}: ` : ''}${body.issues.map((i) => `${i.path ? `${i.path} ` : ''}${i.message ?? ''}`.trim()).join('; ')}`;
    }
  } catch {
    /* body is not JSON */
  }
  switch (res.status) {
    case 401:
      return new ApiError('unauthorized', 'Your session has expired. Please sign in again.', 401);
    case 403:
      return new ApiError('forbidden', detail || 'You do not have permission to do that.', 403);
    case 503:
      return new ApiError('unavailable', detail || 'This feature is not available on the server.', 503);
    case 413:
      return new ApiError('too_large', 'The file is larger than the 5 MB limit.', 413);
    case 400:
      return new ApiError('invalid_input', detail || 'The request was not valid.', 400);
    case 404:
      return new ApiError('not_found', 'No report was found for that ID. It may have been deleted.', 404);
    default:
      return new ApiError('server', `The API returned an error (HTTP ${res.status}).${detail ? ` ${detail}` : ''}`, res.status);
  }
}

async function request(path: string, init?: RequestInit): Promise<unknown> {
  let res: Response;
  try {
    // The session lives in an HttpOnly cookie, so every call must send credentials.
    res = await fetch(`${baseUrl()}${path}`, { ...init, credentials: 'include' });
  } catch {
    throw new ApiError(
      'network',
      'Cannot reach the API. Check that the server is running and that you are online.',
    );
  }
  if (!res.ok) {
    const error = await toApiError(res);
    if (res.status === 401 && !path.startsWith('/auth/')) window.dispatchEvent(new Event(UNAUTHORIZED_EVENT));
    throw error;
  }
  try {
    return await res.json();
  } catch {
    throw new ApiError('invalid_response', 'The API returned a response that is not valid JSON.');
  }
}

function parseReport(data: unknown): RiskReportResponse {
  try {
    return RiskReportResponseSchema.parse(data);
  } catch {
    throw new ApiError('invalid_response', 'The API response did not match the expected report format.');
  }
}

export async function getHealth(): Promise<HealthResponse> {
  const data = await request('/health');
  try {
    return HealthResponseSchema.parse(data);
  } catch {
    throw new ApiError('invalid_response', 'Unexpected /health response.');
  }
}

const forceQuery = (force?: boolean): string => (force ? '?force=true' : '');

/** Full check: uploads the .eml as multipart/form-data (field `file`). */
export async function checkEmlFile(file: File, options: { force?: boolean } = {}): Promise<RiskReportResponse> {
  const body = new FormData();
  body.append('file', file, file.name);
  return parseReport(await request(`/emails/check${forceQuery(options.force)}`, { method: 'POST', body }));
}

/** Degraded check from pasted text (no headers available). */
export async function checkPastedEmail(input: PasteInput, options: { force?: boolean } = {}): Promise<RiskReportResponse> {
  return parseReport(
    await request(`/emails/check${forceQuery(options.force)}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ source: 'PASTE', ...input }),
    }),
  );
}

export async function getReport(emailId: string): Promise<RiskReportResponse> {
  return parseReport(await request(`/emails/${encodeURIComponent(emailId)}/report`));
}

// ---------- session ----------

function parseWith<T>(schema: { parse(data: unknown): T }, data: unknown, what: string): T {
  try {
    return schema.parse(data);
  } catch {
    throw new ApiError('invalid_response', `The API response did not match the expected ${what} format.`);
  }
}

/** Current session user. Rejects with kind "unauthorized" when signed out. */
export async function getMe(): Promise<AuthMeResponse> {
  return parseWith(AuthMeResponseSchema, await request('/auth/me'), 'session');
}

/** Where the browser goes to start the Google (read-only Gmail) sign-in. */
export function googleLoginUrl(): string {
  return `${baseUrl()}/auth/google`;
}

/** Local development sign-in. Rejects with kind "not_found" when the server has it disabled. */
export async function devLogin(): Promise<void> {
  await request('/auth/dev-login', { method: 'POST' });
}

export async function logout(): Promise<void> {
  await request('/auth/logout', { method: 'POST' });
}

export async function acceptConsent(consentVersion: string = CONSENT_VERSION): Promise<AuthMeResponse> {
  return parseWith(
    AuthMeResponseSchema,
    await request('/auth/consent', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ consentVersion }),
    }),
    'session',
  );
}

// ---------- inbox ----------

export interface InboxQuery {
  band?: RiskBand;
  source?: EmailSource;
  limit?: number;
  offset?: number;
}

export async function listEmails(query: InboxQuery = {}): Promise<EmailListResponse> {
  const params = new URLSearchParams();
  if (query.band) params.set('band', query.band);
  if (query.source) params.set('source', query.source);
  if (query.limit !== undefined) params.set('limit', String(query.limit));
  if (query.offset !== undefined) params.set('offset', String(query.offset));
  const qs = params.toString();
  return parseWith(EmailListResponseSchema, await request(`/emails${qs ? `?${qs}` : ''}`), 'inbox');
}

/** Queues a background Gmail sync. 400 = Gmail not connected, 403 = consent missing. */
export async function triggerSync(): Promise<TriggerSyncResponse> {
  return parseWith(TriggerSyncResponseSchema, await request('/emails/sync', { method: 'POST' }), 'sync');
}

export async function deleteEmail(emailId: string): Promise<void> {
  parseWith(DeleteEmailResponseSchema, await request(`/emails/${encodeURIComponent(emailId)}`, { method: 'DELETE' }), 'delete');
}

import {
  AuthMeResponseSchema,
  DraftAnswerResponseSchema,
  ExtensionEventResponseSchema,
  ExtensionPrefillResponseSchema,
  MAX_RESUME_BYTES,
  type AuthMeResponse,
  type DraftAnswerRequest,
  type DraftAnswerResponse,
  type ExtensionEventRequest,
  type ExtensionEventResponse,
  type ExtensionPrefillResponse,
} from '@job-assistant/shared';
import { bytesToBase64 } from '../shared/base64';
import type { SettingsStore } from '../shared/settings';

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number | null = null,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

const REQUEST_TIMEOUT_MS = 20_000;

/**
 * Every call to the Job Assistant API goes through here, inside the background worker. The token is read
 * from extension storage per request and never leaves this module: page scripts only ever see the results.
 */
export class ExtensionApi {
  constructor(
    private readonly store: SettingsStore,
    private readonly fetchImpl: typeof fetch = (input, init) => fetch(input, init),
  ) {}

  me(): Promise<AuthMeResponse> {
    return this.json('GET', '/auth/me').then((d) => AuthMeResponseSchema.parse(d));
  }

  getPrefill(url: string): Promise<ExtensionPrefillResponse> {
    return this.json('GET', `/extension/prefill?url=${encodeURIComponent(url)}`).then((d) => ExtensionPrefillResponseSchema.parse(d));
  }

  draftAnswer(payload: DraftAnswerRequest): Promise<DraftAnswerResponse> {
    return this.json('POST', '/extension/draft-answer', payload).then((d) => DraftAnswerResponseSchema.parse(d));
  }

  sendEvent(payload: ExtensionEventRequest): Promise<ExtensionEventResponse> {
    return this.json('POST', '/extension/events', payload).then((d) => ExtensionEventResponseSchema.parse(d));
  }

  /**
   * Downloads the resume through its 60-second signed link. The link's host is ignored: only its path and
   * query are used, against the API address the user configured, and no token is attached (the signature is the credential).
   */
  async downloadResume(signedUrl: string): Promise<{ base64: string }> {
    const { apiBaseUrl } = await this.store.get();
    let link: URL;
    try {
      link = new URL(signedUrl);
    } catch {
      throw new ApiError('The resume link was not valid');
    }
    if (!/^\/profile\/resumes\/[^/]+\/signed$/.test(link.pathname)) throw new ApiError('The resume link was not recognised');
    const res = await this.send(`${apiBaseUrl}${link.pathname}${link.search}`, { method: 'GET' });
    if (!res.ok) throw new ApiError(`Resume download failed (HTTP ${res.status})`, res.status);
    const bytes = new Uint8Array(await res.arrayBuffer());
    if (bytes.length === 0 || bytes.length > MAX_RESUME_BYTES) throw new ApiError('The resume file has an unexpected size');
    if (String.fromCharCode(...bytes.subarray(0, 5)) !== '%PDF-') throw new ApiError('The downloaded resume is not a PDF');
    return { base64: bytesToBase64(bytes) };
  }

  private async json(method: 'GET' | 'POST', path: string, body?: unknown): Promise<unknown> {
    const { apiBaseUrl, token } = await this.store.get();
    if (!token) throw new ApiError('Paste your extension token in the popup first', 401);
    const res = await this.send(`${apiBaseUrl}${path}`, {
      method,
      headers: { authorization: `Bearer ${token}`, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    if (!res.ok) throw new ApiError(await messageFor(res), res.status);
    return res.json();
  }

  private async send(url: string, init: RequestInit): Promise<Response> {
    try {
      return await this.fetchImpl(url, { ...init, credentials: 'omit', signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
    } catch {
      throw new ApiError('Could not reach the API. Is it running, and is the API URL right?');
    }
  }
}

async function messageFor(res: Response): Promise<string> {
  if (res.status === 401) return 'The extension token is invalid or expired. Create a new one in the web app.';
  if (res.status === 403) return 'This token is not allowed to do that.';
  let detail = '';
  try {
    const body = (await res.json()) as { message?: unknown };
    if (typeof body.message === 'string') detail = `: ${body.message}`;
  } catch {
    /* no JSON body */
  }
  return `The API answered HTTP ${res.status}${detail}`;
}

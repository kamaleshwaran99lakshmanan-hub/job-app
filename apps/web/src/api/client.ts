import {
  HealthResponseSchema,
  RiskReportResponseSchema,
  type CheckPasteEmailRequest,
  type HealthResponse,
  type RiskReportResponse,
} from '@job-assistant/shared';
import { ApiError } from './errors';

export { ApiError } from './errors';

export const MAX_EML_BYTES = 5 * 1024 * 1024;

function baseUrl(): string {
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
    res = await fetch(`${baseUrl()}${path}`, init);
  } catch {
    throw new ApiError(
      'network',
      'Cannot reach the API. Check that the server is running and that you are online.',
    );
  }
  if (!res.ok) throw await toApiError(res);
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

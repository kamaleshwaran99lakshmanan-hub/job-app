import { describe, expect, it, vi } from 'vitest';
import { ApiError, checkEmlFile, checkPastedEmail, getHealth, getReport } from './client';
import { highReport, jsonResponse, HEALTH } from '../test/fixtures';

function stubFetch(impl: (url: string, init?: RequestInit) => Response | Promise<Response>) {
  const fn = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => impl(String(url), init));
  vi.stubGlobal('fetch', fn);
  return fn;
}

describe('api client', () => {
  it('uploads an .eml as multipart (field "file") and validates the report', async () => {
    const fetchMock = stubFetch(() => jsonResponse(highReport(), 201));
    const file = new File(['From: a@b.com\r\n\r\nhi'], 'mail.eml', { type: 'message/rfc822' });
    const report = await checkEmlFile(file);
    expect(report.band).toBe('HIGH');
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toMatch(/\/emails\/check$/);
    expect(init.method).toBe('POST');
    expect(init.body).toBeInstanceOf(FormData);
    expect((init.body as FormData).get('file')).toBeInstanceOf(File);
    expect(init.headers).toBeUndefined(); // the browser sets the multipart boundary
  });

  it('sends pasted text as JSON and appends ?force=true when requested', async () => {
    const fetchMock = stubFetch(() => jsonResponse(highReport(), 201));
    await checkPastedEmail({ content: 'hello', sender: 'a@b.com' }, { force: true });
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toMatch(/\/emails\/check\?force=true$/);
    expect(JSON.parse(init.body as string)).toEqual({ source: 'PASTE', content: 'hello', sender: 'a@b.com' });
    expect((init.headers as Record<string, string>)['content-type']).toBe('application/json');
  });

  it('fetches a persisted report by id', async () => {
    const fetchMock = stubFetch(() => jsonResponse(highReport()));
    await expect(getReport('email_high_1')).resolves.toMatchObject({ emailId: 'email_high_1' });
    expect(fetchMock.mock.calls[0]?.[0]).toMatch(/\/emails\/email_high_1\/report$/);
  });

  it('rejects responses that do not match RiskReportResponseSchema', async () => {
    stubFetch(() => jsonResponse({ ...highReport(), band: 'CATASTROPHIC' }));
    await expect(getReport('x')).rejects.toMatchObject({ kind: 'invalid_response' });
  });

  it('maps HTTP 413 to too_large', async () => {
    stubFetch(() => jsonResponse({ statusCode: 413, message: 'Payload Too Large' }, 413));
    const err = await checkEmlFile(new File(['x'], 'a.eml')).catch((e) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect(err).toMatchObject({ kind: 'too_large', status: 413 });
    expect(err.message).toMatch(/5 MB/);
  });

  it('maps HTTP 400 to invalid_input and surfaces the server issues', async () => {
    stubFetch(() => jsonResponse({ message: 'Provide a .eml file', issues: [{ path: 'content', message: 'Too small' }] }, 400));
    const err = await checkPastedEmail({ content: '' }).catch((e) => e);
    expect(err).toMatchObject({ kind: 'invalid_input', status: 400 });
    expect(err.message).toContain('Provide a .eml file');
    expect(err.message).toContain('content Too small');
  });

  it('maps HTTP 404 to not_found', async () => {
    stubFetch(() => jsonResponse({ message: 'nope' }, 404));
    await expect(getReport('missing')).rejects.toMatchObject({ kind: 'not_found', status: 404 });
  });

  it('maps other failures to server errors and fetch rejections to network errors', async () => {
    stubFetch(() => new Response('boom', { status: 500 }));
    await expect(getReport('x')).rejects.toMatchObject({ kind: 'server', status: 500 });
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('Failed to fetch'); }));
    await expect(getReport('x')).rejects.toMatchObject({ kind: 'network' });
  });

  it('validates /health', async () => {
    stubFetch(() => jsonResponse(HEALTH));
    await expect(getHealth()).resolves.toMatchObject({ status: 'ok' });
    stubFetch(() => jsonResponse({ status: 'nope' }));
    await expect(getHealth()).rejects.toMatchObject({ kind: 'invalid_response' });
  });
});

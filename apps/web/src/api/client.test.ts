import { describe, expect, it, vi } from 'vitest';
import {
  ApiError,
  UNAUTHORIZED_EVENT,
  acceptConsent,
  checkEmlFile,
  checkPastedEmail,
  deleteEmail,
  devLogin,
  getHealth,
  getMe,
  getReport,
  googleLoginUrl,
  listEmails,
  logout,
  triggerSync,
} from './client';
import { highReport, jsonResponse, HEALTH, list, listItem, me } from '../test/fixtures';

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

  it('sends credentials: "include" on every call so the session cookie travels', async () => {
    const fetchMock = stubFetch(() => jsonResponse(highReport()));
    await getReport('x');
    await checkPastedEmail({ content: 'hi' });
    await checkEmlFile(new File(['x'], 'a.eml'));
    for (const [, init] of fetchMock.mock.calls) expect(init).toMatchObject({ credentials: 'include' });
  });
});

describe('api client: session', () => {
  it('getMe validates AuthMeResponse', async () => {
    stubFetch(() => jsonResponse(me()));
    await expect(getMe()).resolves.toMatchObject({ email: 'asha@example.com', gmailConnected: true });
    stubFetch(() => jsonResponse({ id: 1 }));
    await expect(getMe()).rejects.toMatchObject({ kind: 'invalid_response' });
  });

  it('maps 401 to unauthorized; only non-auth endpoints broadcast the expired-session event', async () => {
    const heard = vi.fn();
    window.addEventListener(UNAUTHORIZED_EVENT, heard);
    stubFetch(() => jsonResponse({ message: 'Unauthorized' }, 401));
    await expect(getMe()).rejects.toMatchObject({ kind: 'unauthorized', status: 401 });
    expect(heard).not.toHaveBeenCalled();
    await expect(listEmails()).rejects.toMatchObject({ kind: 'unauthorized' });
    expect(heard).toHaveBeenCalledTimes(1);
    window.removeEventListener(UNAUTHORIZED_EVENT, heard);
  });

  it('maps 403 and 503', async () => {
    stubFetch(() => jsonResponse({ message: 'Consent is required' }, 403));
    await expect(triggerSync()).rejects.toMatchObject({ kind: 'forbidden', status: 403, message: 'Consent is required' });
    stubFetch(() => jsonResponse({ message: 'Google OAuth is not configured' }, 503));
    await expect(devLogin()).rejects.toMatchObject({ kind: 'unavailable', status: 503 });
  });

  it('devLogin POSTs and reports a disabled server as not_found', async () => {
    const fetchMock = stubFetch(() => jsonResponse({ token: 't' }));
    await devLogin();
    expect(fetchMock.mock.calls[0]?.[0]).toMatch(/\/auth\/dev-login$/);
    expect(fetchMock.mock.calls[0]?.[1]).toMatchObject({ method: 'POST' });
    stubFetch(() => jsonResponse({ message: 'Not Found' }, 404));
    await expect(devLogin()).rejects.toMatchObject({ kind: 'not_found' });
  });

  it('logout and acceptConsent hit the right endpoints', async () => {
    const fetchMock = stubFetch((url) => (url.endsWith('/auth/logout') ? jsonResponse({ loggedOut: true }) : jsonResponse(me())));
    await logout();
    await expect(acceptConsent()).resolves.toMatchObject({ email: 'asha@example.com' });
    const [url, init] = fetchMock.mock.calls[1] as [string, RequestInit];
    expect(url).toMatch(/\/auth\/consent$/);
    expect(JSON.parse(init.body as string)).toEqual({ consentVersion: 'v1.0' });
  });

  it('googleLoginUrl points at the API', () => {
    expect(googleLoginUrl()).toMatch(/^https?:\/\/[^/]+\/auth\/google$/);
  });
});

describe('api client: inbox', () => {
  it('listEmails builds the query string and validates the response', async () => {
    const fetchMock = stubFetch(() => jsonResponse(list([listItem()])));
    await expect(listEmails({ band: 'HIGH', source: 'GMAIL', limit: 20, offset: 40 })).resolves.toMatchObject({ total: 1 });
    expect(fetchMock.mock.calls[0]?.[0]).toMatch(/\/emails\?band=HIGH&source=GMAIL&limit=20&offset=40$/);
    await listEmails();
    expect(fetchMock.mock.calls[1]?.[0]).toMatch(/\/emails$/);
    stubFetch(() => jsonResponse({ items: [{}], total: 1, limit: 20, offset: 0 }));
    await expect(listEmails()).rejects.toMatchObject({ kind: 'invalid_response' });
  });

  it('triggerSync validates the 202 body', async () => {
    const fetchMock = stubFetch(() => jsonResponse({ status: 'queued', jobId: 'j' }, 202));
    await expect(triggerSync()).resolves.toEqual({ status: 'queued', jobId: 'j' });
    expect(fetchMock.mock.calls[0]?.[1]).toMatchObject({ method: 'POST' });
  });

  it('deleteEmail sends DELETE and maps 404 to not_found', async () => {
    const fetchMock = stubFetch(() => jsonResponse({ deleted: true, emailId: 'e 1' }));
    await deleteEmail('e 1');
    expect(fetchMock.mock.calls[0]?.[0]).toMatch(/\/emails\/e%201$/);
    expect(fetchMock.mock.calls[0]?.[1]).toMatchObject({ method: 'DELETE' });
    stubFetch(() => jsonResponse({ message: 'x' }, 404));
    await expect(deleteEmail('e1')).rejects.toMatchObject({ kind: 'not_found' });
  });
});

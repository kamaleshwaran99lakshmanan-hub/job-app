import { describe, expect, it, vi } from 'vitest';
import { bytesToBase64 } from '../shared/base64';
import type { BackgroundRequest, PrefillBundle, SettingsView, StatusView } from '../shared/messages';
import { DEFAULT_API_BASE_URL, normalizeApiBaseUrl, type Settings, type SettingsStore } from '../shared/settings';
import { ApiError, ExtensionApi } from './api';
import { handleMessage } from './handler';

const PDF = new TextEncoder().encode('%PDF-1.4 resume %%EOF');
const URL_OK = 'https://boards.greenhouse.io/acme/jobs/4001';

function memoryStore(initial: Partial<Settings> = {}): SettingsStore & { state: Settings } {
  const state: Settings = { apiBaseUrl: DEFAULT_API_BASE_URL, token: 'secret-token', ...initial };
  return {
    state,
    get: async () => ({ ...state }),
    set: async (patch) => void Object.assign(state, patch),
  };
}

const prefillBody = (signedUrl = 'https://other-host.example/profile/resumes/v1/signed?uid=u&exp=1&sig=s') => ({
  job: null,
  profile: {
    email: 'a@b.co',
    savedAnswers: {},
    resume: { versionId: 'v1', filename: 'alice.pdf', signedUrl, expiresAt: new Date().toISOString() },
  },
});

/** A fetch that answers by path and records every call. */
function fakeFetch(routes: Record<string, () => Response>) {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const fn = vi.fn(async (input: string | URL | Request, init: RequestInit = {}) => {
    const url = String(input);
    calls.push({ url, init });
    const route = Object.entries(routes).find(([p]) => url.includes(p));
    if (!route) return new Response('not found', { status: 404 });
    return route[1]();
  });
  return { fn: fn as unknown as typeof fetch, calls };
}
const json = (body: unknown, status = 200) => () => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const pdf = () => new Response(PDF, { status: 200, headers: { 'content-type': 'application/pdf' } });

describe('ExtensionApi', () => {
  it('sends the bearer token, never cookies, to the configured API', async () => {
    const f = fakeFetch({ '/extension/prefill': json(prefillBody()) });
    const api = new ExtensionApi(memoryStore({ apiBaseUrl: 'http://localhost:3001' }), f.fn);
    await api.getPrefill(URL_OK);
    expect(f.calls[0]!.url).toBe(`http://localhost:3001/extension/prefill?url=${encodeURIComponent(URL_OK)}`);
    expect((f.calls[0]!.init.headers as Record<string, string>).authorization).toBe('Bearer secret-token');
    expect(f.calls[0]!.init.credentials).toBe('omit');
  });

  it('posts JSON for draft answers and events', async () => {
    const f = fakeFetch({
      '/extension/draft-answer': json({ answer: 'Hi', source: 'LLM' }),
      '/extension/events': json({ recorded: true, applicationId: null, status: null }),
    });
    const api = new ExtensionApi(memoryStore(), f.fn);
    expect(await api.draftAnswer({ questionText: 'Why us?' })).toEqual({ answer: 'Hi', source: 'LLM' });
    expect(await api.sendEvent({ event: 'OPENED', url: URL_OK })).toMatchObject({ recorded: true });
    expect(JSON.parse(f.calls[0]!.init.body as string)).toEqual({ questionText: 'Why us?' });
    expect((f.calls[1]!.init.headers as Record<string, string>)['content-type']).toBe('application/json');
  });

  it('refuses to call the API without a token and explains a 401', async () => {
    const f = fakeFetch({});
    await expect(new ExtensionApi(memoryStore({ token: null }), f.fn).me()).rejects.toThrow(/token/i);
    expect(f.calls).toHaveLength(0);
    const expired = fakeFetch({ '/auth/me': json({ message: 'x' }, 401) });
    await expect(new ExtensionApi(memoryStore(), expired.fn).me()).rejects.toThrow(/invalid or expired/);
  });

  it('turns network failures into a friendly error and rejects malformed responses', async () => {
    const down = (async () => { throw new TypeError('fetch failed'); }) as unknown as typeof fetch;
    await expect(new ExtensionApi(memoryStore(), down).me()).rejects.toThrow(/Could not reach the API/);
    const weird = fakeFetch({ '/auth/me': json({ nope: true }) });
    await expect(new ExtensionApi(memoryStore(), weird.fn).me()).rejects.toThrow();
  });

  it('downloads the resume with only the signed path+query against the configured API, and no token', async () => {
    const f = fakeFetch({ '/profile/resumes/v1/signed': pdf });
    const api = new ExtensionApi(memoryStore({ apiBaseUrl: 'http://localhost:3001' }), f.fn);
    const { base64 } = await api.downloadResume('https://evil.example/profile/resumes/v1/signed?uid=u&exp=1&sig=s');
    expect(f.calls[0]!.url).toBe('http://localhost:3001/profile/resumes/v1/signed?uid=u&exp=1&sig=s');
    expect((f.calls[0]!.init.headers as Record<string, string> | undefined)?.authorization).toBeUndefined();
    expect(base64).toBe(bytesToBase64(PDF));
  });

  it('rejects odd resume links and non-PDF downloads', async () => {
    const api = (routes: Record<string, () => Response>) => new ExtensionApi(memoryStore(), fakeFetch(routes).fn);
    await expect(api({}).downloadResume('not a url')).rejects.toThrow(ApiError);
    await expect(api({}).downloadResume('https://x.example/auth/me')).rejects.toThrow(/not recognised/);
    await expect(api({ '/signed': () => new Response('<html>', { status: 200 }) }).downloadResume('https://x.example/profile/resumes/v1/signed?a=b')).rejects.toThrow(/not a PDF/);
    await expect(api({ '/signed': () => new Response('no', { status: 403 }) }).downloadResume('https://x.example/profile/resumes/v1/signed?a=b')).rejects.toThrow(/HTTP 403/);
  });
});

describe('background message handler', () => {
  const run = (req: BackgroundRequest, origin: 'content-script' | 'extension-page', store = memoryStore(), routes: Record<string, () => Response> = {}) => {
    const f = fakeFetch(routes);
    return handleMessage(req, origin, new ExtensionApi(store, f.fn), store).then((reply) => ({ reply, f, store }));
  };

  it('GET_PREFILL returns the prefill plus the resume bytes as base64 (the page never sees the token or signed URL fetch)', async () => {
    const { reply, f } = await run({ type: 'GET_PREFILL', url: URL_OK }, 'content-script', memoryStore(), {
      '/extension/prefill': json(prefillBody()),
      '/profile/resumes/v1/signed': pdf,
    });
    expect(reply.ok).toBe(true);
    const bundle = (reply as { data: PrefillBundle }).data;
    expect(bundle.resume).toEqual({ filename: 'alice.pdf', versionId: 'v1', base64: bytesToBase64(PDF) });
    expect(JSON.stringify(bundle)).not.toContain('secret-token');
    expect(f.calls.map((c) => new URL(c.url).pathname)).toEqual(['/extension/prefill', '/profile/resumes/v1/signed']);
  });

  it('still returns the prefill when only the resume download fails', async () => {
    const { reply } = await run({ type: 'GET_PREFILL', url: URL_OK }, 'content-script', memoryStore(), {
      '/extension/prefill': json(prefillBody()),
      '/signed': () => new Response('gone', { status: 403 }),
    });
    const bundle = (reply as { data: PrefillBundle }).data;
    expect(bundle.resume).toBeNull();
    expect(bundle.resumeError).toMatch(/403/);
    expect(bundle.prefill.profile.email).toBe('a@b.co');
  });

  it('refuses non-ATS urls before any network call', async () => {
    const { reply, f } = await run({ type: 'GET_PREFILL', url: 'https://evil.example/x' }, 'content-script');
    expect(reply).toMatchObject({ ok: false });
    expect(f.calls).toHaveLength(0);
  });

  it('relays draft answers and events from the content script', async () => {
    const routes = { '/extension/draft-answer': json({ answer: 'A', source: 'PLACEHOLDER' }), '/extension/events': json({ recorded: true, applicationId: 'a1', status: 'OPENED' }) };
    expect((await run({ type: 'DRAFT_ANSWER', payload: { questionText: 'Why?' } }, 'content-script', memoryStore(), routes)).reply).toEqual({ ok: true, data: { answer: 'A', source: 'PLACEHOLDER' } });
    expect((await run({ type: 'SEND_EVENT', payload: { event: 'OPENED', url: URL_OK } }, 'content-script', memoryStore(), routes)).reply).toMatchObject({ ok: true });
  });

  it('settings and status messages are refused when they come from a web page context', async () => {
    for (const req of [{ type: 'GET_SETTINGS' }, { type: 'SAVE_SETTINGS', apiBaseUrl: 'https://evil.example', token: 'stolen' }, { type: 'GET_STATUS' }] as BackgroundRequest[]) {
      const { reply, store } = await run(req, 'content-script');
      expect(reply).toMatchObject({ ok: false });
      expect(store.state).toMatchObject({ apiBaseUrl: DEFAULT_API_BASE_URL, token: 'secret-token' });
    }
  });

  it('the popup can save settings, but GET_SETTINGS never returns the token', async () => {
    const store = memoryStore({ token: null });
    const saved = await run({ type: 'SAVE_SETTINGS', apiBaseUrl: 'http://localhost:3001/some/path', token: '  new-token  ' }, 'extension-page', store);
    expect(saved.reply).toEqual({ ok: true, data: { apiBaseUrl: 'http://localhost:3001', hasToken: true } });
    expect(store.state.token).toBe('new-token');
    const view = await run({ type: 'GET_SETTINGS' }, 'extension-page', store);
    expect(view.reply).toEqual({ ok: true, data: { apiBaseUrl: 'http://localhost:3001', hasToken: true } satisfies SettingsView });
    expect(JSON.stringify(view.reply)).not.toContain('new-token');
    // saving without a token keeps the existing one
    await run({ type: 'SAVE_SETTINGS', apiBaseUrl: 'https://api.example.com' }, 'extension-page', store);
    expect(store.state).toEqual({ apiBaseUrl: 'https://api.example.com', token: 'new-token' });
  });

  it('rejects insecure or malformed API urls', async () => {
    for (const apiBaseUrl of ['http://api.example.com', 'ftp://localhost', 'javascript:alert(1)', 'nope', 'https://user:pw@api.example.com']) {
      const { reply, store } = await run({ type: 'SAVE_SETTINGS', apiBaseUrl, token: 'x' }, 'extension-page');
      expect(reply).toMatchObject({ ok: false });
      expect(store.state.apiBaseUrl).toBe(DEFAULT_API_BASE_URL);
    }
  });

  it('GET_STATUS reports the signed-in email, or why it is not connected', async () => {
    const me = { id: 'u1', email: 'alice@example.com', gmailConnected: false, consentAcceptedAt: null, consentVersion: null };
    const ok = await run({ type: 'GET_STATUS' }, 'extension-page', memoryStore(), { '/auth/me': json(me) });
    expect(ok.reply).toEqual({ ok: true, data: { connected: true, email: 'alice@example.com' } satisfies StatusView });
    const bad = await run({ type: 'GET_STATUS' }, 'extension-page', memoryStore(), { '/auth/me': json({}, 401) });
    expect(bad.reply).toMatchObject({ ok: true, data: { connected: false, error: expect.stringMatching(/expired/) } });
  });
});

describe('normalizeApiBaseUrl', () => {
  it.each([
    ['http://localhost:3001', 'http://localhost:3001'],
    ['http://127.0.0.1:3001/x?y=1', 'http://127.0.0.1:3001'],
    ['https://api.example.com/', 'https://api.example.com'],
  ])('%s -> %s', (input, expected) => expect(normalizeApiBaseUrl(input)).toBe(expected));
  it.each(['http://api.example.com', 'ws://localhost', '', 'localhost:3001'])('rejects %j', (input) => expect(normalizeApiBaseUrl(input)).toBeNull());
});

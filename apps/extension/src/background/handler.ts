import { parseAtsJobUrl } from '@job-assistant/shared';
import type { BackgroundRequest, PrefillBundle, Reply, SettingsView, StatusView } from '../shared/messages';
import { normalizeApiBaseUrl, type SettingsStore } from '../shared/settings';
import { ApiError, type ExtensionApi } from './api';

export type Origin = 'content-script' | 'extension-page';

const CONTENT_ALLOWED = new Set(['GET_PREFILL', 'DRAFT_ANSWER', 'SEND_EVENT']);

/**
 * Routes one message. Settings and connection checks are for extension pages only: a message that
 * arrives from a tab (the content script) can request prefill data, drafts and events, nothing else,
 * so it can never read or replace the token.
 */
export async function handleMessage(req: BackgroundRequest, origin: Origin, api: ExtensionApi, store: SettingsStore): Promise<Reply<unknown>> {
  try {
    if (origin === 'content-script' && !CONTENT_ALLOWED.has(req.type)) return { ok: false, error: 'Not allowed from a web page context' };
    switch (req.type) {
      case 'GET_PREFILL':
        return { ok: true, data: await prefill(api, req.url) };
      case 'DRAFT_ANSWER':
        return { ok: true, data: await api.draftAnswer(req.payload) };
      case 'SEND_EVENT':
        return { ok: true, data: await api.sendEvent(req.payload) };
      case 'GET_SETTINGS': {
        const s = await store.get();
        return { ok: true, data: { apiBaseUrl: s.apiBaseUrl, hasToken: s.token !== null } satisfies SettingsView };
      }
      case 'SAVE_SETTINGS': {
        const base = normalizeApiBaseUrl(req.apiBaseUrl);
        if (!base) return { ok: false, error: 'The API URL must be https://… (or http://localhost…)' };
        const token = req.token?.trim();
        await store.set({ apiBaseUrl: base, ...(token ? { token } : {}) });
        return { ok: true, data: { apiBaseUrl: base, hasToken: (await store.get()).token !== null } satisfies SettingsView };
      }
      case 'GET_STATUS': {
        try {
          const me = await api.me();
          return { ok: true, data: { connected: true, email: me.email } satisfies StatusView };
        } catch (err) {
          return { ok: true, data: { connected: false, error: errorMessage(err) } satisfies StatusView };
        }
      }
    }
  } catch (err) {
    return { ok: false, error: errorMessage(err) };
  }
}

async function prefill(api: ExtensionApi, url: string): Promise<PrefillBundle> {
  if (!parseAtsJobUrl(url)) throw new ApiError('This is not a Greenhouse or Lever job page');
  const data = await api.getPrefill(url);
  const resume = data.profile.resume;
  if (!resume) return { prefill: data, resume: null };
  try {
    const { base64 } = await api.downloadResume(resume.signedUrl);
    return { prefill: data, resume: { filename: resume.filename, versionId: resume.versionId, base64 } };
  } catch (err) {
    // The form can still be filled without the PDF.
    return { prefill: data, resume: null, resumeError: errorMessage(err) };
  }
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : 'Something went wrong';
}

import type { DraftAnswerRequest, DraftAnswerResponse, ExtensionEventRequest, ExtensionEventResponse, ExtensionPrefillResponse } from '@job-assistant/shared';

/** Messages from the content script to the background worker. The only things a web page's context can ask for. */
export type ContentToBackground =
  | { type: 'GET_PREFILL'; url: string }
  | { type: 'DRAFT_ANSWER'; payload: DraftAnswerRequest }
  | { type: 'SEND_EVENT'; payload: ExtensionEventRequest };

/** Messages from the popup (an extension page) to the background worker. Refused when they come from a tab. */
export type PopupToBackground =
  | { type: 'GET_SETTINGS' }
  | { type: 'SAVE_SETTINGS'; apiBaseUrl: string; token?: string }
  | { type: 'GET_STATUS' };

export type BackgroundRequest = ContentToBackground | PopupToBackground;

export type Reply<T> = { ok: true; data: T } | { ok: false; error: string };

export interface PrefillBundle {
  prefill: ExtensionPrefillResponse;
  /** The resume PDF as base64 (extension messaging is JSON, which cannot carry an ArrayBuffer). */
  resume: { filename: string; versionId: string; base64: string } | null;
  /** Set when the resume could not be downloaded; the rest of the prefill still works. */
  resumeError?: string;
}

export interface SettingsView {
  apiBaseUrl: string;
  hasToken: boolean;
}

export interface StatusView {
  connected: boolean;
  email?: string;
  error?: string;
}

/** Popup -> content script, via chrome.tabs.sendMessage. */
export type PopupToContent = { type: 'RUN_PREFILL' } | { type: 'PING' };

export interface PrefillReport {
  /** Field keys that were filled (never their values). */
  filled: string[];
  /** Fields that already had text and were left alone. */
  skipped: string[];
  resumeAttached: boolean;
  draftButtons: number;
  jobTitle: string | null;
  warnings: string[];
}

export type ContentReply = Reply<PrefillReport> | { ok: true; data: { ready: true } };

export type { DraftAnswerResponse, ExtensionEventResponse };

export const DEFAULT_API_BASE_URL = 'http://localhost:3001';

export interface Settings {
  apiBaseUrl: string;
  token: string | null;
}

/** Where the settings live. Backed by chrome.storage.local in the worker, a plain object in tests. */
export interface SettingsStore {
  get(): Promise<Settings>;
  set(patch: Partial<Settings>): Promise<void>;
}

const KEY = 'settings';

export function chromeSettingsStore(area: chrome.storage.StorageArea = chrome.storage.local): SettingsStore {
  return {
    async get() {
      const raw = (await area.get(KEY))[KEY] as Partial<Settings> | undefined;
      return {
        apiBaseUrl: typeof raw?.apiBaseUrl === 'string' && raw.apiBaseUrl ? raw.apiBaseUrl : DEFAULT_API_BASE_URL,
        token: typeof raw?.token === 'string' && raw.token ? raw.token : null,
      };
    },
    async set(patch) {
      const current = await this.get();
      await area.set({ [KEY]: { ...current, ...patch } });
    },
  };
}

/**
 * Accepts https URLs, or http only for the local machine, and keeps just the origin.
 * Returns null when the input is not usable.
 */
export function normalizeApiBaseUrl(input: string): string | null {
  let url: URL;
  try {
    url = new URL(input.trim());
  } catch {
    return null;
  }
  const local = url.hostname === 'localhost' || url.hostname === '127.0.0.1' || url.hostname === '[::1]';
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && local)) return null;
  if (url.username || url.password) return null;
  return url.origin;
}

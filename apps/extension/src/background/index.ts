import type { BackgroundRequest } from '../shared/messages';
import { chromeSettingsStore } from '../shared/settings';
import { ExtensionApi } from './api';
import { handleMessage } from './handler';

const store = chromeSettingsStore();
const api = new ExtensionApi(store);

// Keep the token out of content scripts: only extension pages (this worker, the popup) may read storage.
void chrome.storage.local.setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' }).catch(() => undefined);

chrome.runtime.onMessage.addListener((message: BackgroundRequest, sender, sendResponse) => {
  // Only our own extension may talk to the worker.
  if (sender.id !== chrome.runtime.id) return false;
  const origin = sender.tab ? 'content-script' : 'extension-page';
  void handleMessage(message, origin, api, store).then(sendResponse);
  return true; // reply asynchronously
});

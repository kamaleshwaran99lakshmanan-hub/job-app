import type { ContentReply, PopupToContent } from '../shared/messages';
import { createBackgroundClient } from './bridge';
import { PageController } from './controller';

const controller = new PageController(document, createBackgroundClient());
void controller.reportOpened();

chrome.runtime.onMessage.addListener((message: PopupToContent, sender, sendResponse: (r: ContentReply) => void) => {
  if (sender.id !== chrome.runtime.id) return false;
  if (message?.type === 'PING') {
    sendResponse({ ok: true, data: { ready: true } });
    return false;
  }
  if (message?.type === 'RUN_PREFILL') {
    controller
      .prefill()
      .then((data) => sendResponse({ ok: true, data }))
      .catch((err: unknown) => sendResponse({ ok: false, error: err instanceof Error ? err.message : 'Prefill failed' }));
    return true;
  }
  return false;
});

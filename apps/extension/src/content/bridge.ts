import { parseAtsJobUrl, type DraftAnswerRequest, type DraftAnswerResponse, type ExtensionEventRequest } from '@job-assistant/shared';
import type { BackgroundRequest, PrefillBundle, Reply } from '../shared/messages';
import type { Bridge } from './prefill';

export type Send = (message: BackgroundRequest) => Promise<Reply<unknown>>;

export const chromeSend: Send = (message) => chrome.runtime.sendMessage(message) as Promise<Reply<unknown>>;

async function ask<T>(send: Send, message: BackgroundRequest): Promise<T> {
  const reply = await send(message);
  if (!reply?.ok) throw new Error(reply?.error ?? 'No answer from the extension');
  return reply.data as T;
}

/** The content script's only door to the network: everything is relayed to the background worker. */
export function createBackgroundClient(send: Send = chromeSend) {
  return {
    getPrefill: (url: string) => ask<PrefillBundle>(send, { type: 'GET_PREFILL', url }),
    draftAnswer: (payload: DraftAnswerRequest) => ask<DraftAnswerResponse>(send, { type: 'DRAFT_ANSWER', payload }),
    sendEvent: (payload: ExtensionEventRequest) => ask<unknown>(send, { type: 'SEND_EVENT', payload }),
  };
}

export type BackgroundClient = ReturnType<typeof createBackgroundClient>;
export const asBridge = (client: BackgroundClient): Bridge => ({ draftAnswer: client.draftAnswer });

/** Page URL without query/fragment, the form the API logs. */
export const pageUrl = (loc: Pick<Location, 'href'>): string => {
  const u = new URL(loc.href);
  return `${u.origin}${u.pathname}`;
};
export const atsTypeOfUrl = (href: string): 'GREENHOUSE' | 'LEVER' | undefined => parseAtsJobUrl(href)?.atsType;

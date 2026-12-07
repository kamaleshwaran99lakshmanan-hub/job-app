import type { BackgroundRequest, ContentReply, PrefillReport, Reply, SettingsView, StatusView } from '../shared/messages';
import { describeReport, isSupportedTab } from './logic';

const $ = <T extends HTMLElement>(id: string): T => document.getElementById(id) as T;
const send = <T>(message: BackgroundRequest): Promise<Reply<T>> => chrome.runtime.sendMessage(message) as Promise<Reply<T>>;

function setStatus(text: string, kind: 'ok' | 'bad' | '' = ''): void {
  const el = $('status');
  el.textContent = text;
  el.className = kind;
}

async function refreshStatus(): Promise<void> {
  const reply = await send<StatusView>({ type: 'GET_STATUS' });
  if (!reply.ok) return setStatus(reply.error, 'bad');
  if (reply.data.connected) setStatus(`Connected as ${reply.data.email}`, 'ok');
  else setStatus(reply.data.error ?? 'Not connected', 'bad');
}

async function activeTab(): Promise<chrome.tabs.Tab | undefined> {
  return (await chrome.tabs.query({ active: true, currentWindow: true }))[0];
}

async function init(): Promise<void> {
  const settings = await send<SettingsView>({ type: 'GET_SETTINGS' });
  if (settings.ok) {
    $<HTMLInputElement>('api-url').value = settings.data.apiBaseUrl;
    $<HTMLInputElement>('token').placeholder = settings.data.hasToken ? 'Token saved (paste a new one to replace)' : 'Paste the token from the web app';
  }
  await refreshStatus();
  const tab = await activeTab();
  $('prefill-section').hidden = !isSupportedTab(tab?.url);
}

$('save').addEventListener('click', async () => {
  const token = $<HTMLInputElement>('token').value;
  const reply = await send<SettingsView>({ type: 'SAVE_SETTINGS', apiBaseUrl: $<HTMLInputElement>('api-url').value, ...(token.trim() ? { token } : {}) });
  if (!reply.ok) return setStatus(reply.error, 'bad');
  $<HTMLInputElement>('token').value = '';
  setStatus('Saved. Checking…');
  await refreshStatus();
});

$('prefill').addEventListener('click', async () => {
  const button = $<HTMLButtonElement>('prefill');
  const list = $('report');
  list.textContent = '';
  const tab = await activeTab();
  if (!tab?.id || !isSupportedTab(tab.url)) return;
  button.disabled = true;
  try {
    const reply = (await chrome.tabs.sendMessage(tab.id, { type: 'RUN_PREFILL' })) as ContentReply | undefined;
    const lines = reply && reply.ok ? describeReport(reply.data as PrefillReport) : [reply && !reply.ok ? reply.error : 'The page did not respond. Reload it and try again.'];
    for (const line of lines) {
      const li = document.createElement('li');
      li.textContent = line;
      list.append(li);
    }
  } catch {
    const li = document.createElement('li');
    li.textContent = 'Could not reach the page. Reload the application tab and try again.';
    list.append(li);
  } finally {
    button.disabled = false;
  }
});

void init();

import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { App } from './App';
import { HEALTH, highReport, jsonResponse, pasteReport } from './test/fixtures';

type Handler = (url: string, init?: RequestInit) => Response | Promise<Response>;

function route(handlers: Record<string, Handler>) {
  const fn = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const path = url.replace(/^https?:\/\/[^/]+/, '');
    if (path === '/health') return jsonResponse(HEALTH);
    const key = Object.keys(handlers).find((k) => path.startsWith(k));
    if (!key) throw new Error(`unrouted ${path}`);
    return (handlers[key] as Handler)(path, init);
  });
  vi.stubGlobal('fetch', fn);
  return fn;
}

describe('App', () => {
  it('shows the live API status badge', async () => {
    route({});
    render(<App />);
    expect(screen.getByTestId('api-status')).toHaveTextContent('Checking');
    await waitFor(() => expect(screen.getByTestId('api-status')).toHaveTextContent('API online'));
  });

  it('shows API offline when /health is unreachable', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('offline'); }));
    render(<App />);
    await waitFor(() => expect(screen.getByTestId('api-status')).toHaveTextContent('API offline'));
  });

  it('submits pasted text, shows the Degraded Mode report and writes ?report=<id> to the URL', async () => {
    const fetchMock = route({ '/emails/check': () => jsonResponse(pasteReport(), 201) });
    render(<App />);
    fireEvent.click(screen.getByRole('tab', { name: /Paste text/ }));
    fireEvent.change(screen.getByLabelText(/Email text/), { target: { value: 'share your Aadhaar' } });
    fireEvent.click(screen.getByRole('button', { name: 'Check pasted email' }));

    expect(await screen.findByTestId('degraded')).toHaveTextContent('Degraded Mode');
    expect(window.location.search).toBe('?report=email_paste_1');
    const post = fetchMock.mock.calls.find(([u]) => String(u).includes('/emails/check'));
    expect(post?.[1]?.method).toBe('POST');
  });

  it('prevents double submits while a check is in flight', async () => {
    let release: (r: Response) => void = () => {};
    const fetchMock = route({ '/emails/check': () => new Promise<Response>((r) => (release = r)) });
    render(<App />);
    fireEvent.click(screen.getByRole('tab', { name: /Paste text/ }));
    fireEvent.change(screen.getByLabelText(/Email text/), { target: { value: 'hi' } });
    fireEvent.click(screen.getByRole('button', { name: 'Check pasted email' }));
    expect(await screen.findByText('Running checks…', { selector: '[role="status"]' })).toBeInTheDocument();
    const busyButton = screen.getByRole('button', { name: 'Checking…' });
    expect(busyButton).toBeDisabled();
    fireEvent.click(busyButton);
    release(jsonResponse(highReport(), 201));
    await screen.findByTestId('band');
    expect(fetchMock.mock.calls.filter(([u]) => String(u).includes('/emails/check'))).toHaveLength(1);
  });

  it('re-runs a deduplicated result with ?force=true', async () => {
    const calls: string[] = [];
    route({
      '/emails/check': (path) => {
        calls.push(path);
        return path.includes('force=true') ? jsonResponse(highReport({ emailId: 'email_new' }), 201) : jsonResponse(highReport({ deduplicated: true }), 200);
      },
    });
    render(<App />);
    fireEvent.click(screen.getByRole('tab', { name: /Paste text/ }));
    fireEvent.change(screen.getByLabelText(/Email text/), { target: { value: 'hi' } });
    fireEvent.click(screen.getByRole('button', { name: 'Check pasted email' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Re-run fresh check' }));
    await waitFor(() => expect(window.location.search).toBe('?report=email_new'));
    expect(calls).toEqual(['/emails/check', '/emails/check?force=true']);
    expect(screen.queryByText(/Loaded existing report/)).not.toBeInTheDocument();
  });

  it('reloads the exact persisted report from ?report=<id>', async () => {
    window.history.replaceState({}, '', '/?report=email_high_1');
    route({ '/emails/email_high_1/report': () => jsonResponse(highReport()) });
    render(<App />);
    expect(await screen.findByTestId('band')).toHaveTextContent('HIGH');
    expect(screen.getByTestId('score')).toHaveTextContent('100');
  });

  it('shows an inline error and a reset button for an unknown ?report= id', async () => {
    window.history.replaceState({}, '', '/?report=nope');
    route({ '/emails/nope/report': () => jsonResponse({ message: 'x' }, 404) });
    render(<App />);
    expect(await screen.findByRole('alert')).toHaveTextContent(/No report was found/);
    fireEvent.click(screen.getByRole('button', { name: 'Start a new check' }));
    await waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument());
    expect(window.location.search).toBe('');
  });

  it('surfaces a 400 from the API without hiding the input', async () => {
    route({ '/emails/check': () => jsonResponse({ message: 'Provide a .eml file' }, 400) });
    render(<App />);
    fireEvent.click(screen.getByRole('tab', { name: /Paste text/ }));
    fireEvent.change(screen.getByLabelText(/Email text/), { target: { value: 'x' } });
    fireEvent.click(screen.getByRole('button', { name: 'Check pasted email' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Provide a .eml file');
    expect(screen.getByRole('button', { name: 'Check pasted email' })).toBeEnabled();
  });
});

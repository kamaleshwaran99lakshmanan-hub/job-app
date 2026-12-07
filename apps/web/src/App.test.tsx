import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { App } from './App';
import { jsonResponse, list, me } from './test/fixtures';
import { callsTo, route } from './test/route';

const signedOut = () => jsonResponse({ message: 'Unauthorized' }, 401);

describe('App: session gate', () => {
  it('shows the live API status badge', async () => {
    route({ '/auth/me': signedOut });
    render(<App />);
    expect(screen.getByTestId('api-status')).toHaveTextContent('Checking');
    await waitFor(() => expect(screen.getByTestId('api-status')).toHaveTextContent('API online'));
  });

  it('shows API offline when the API is unreachable, with a retry for the session check', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('offline'); }));
    render(<App />);
    await waitFor(() => expect(screen.getByTestId('api-status')).toHaveTextContent('API offline'));
    expect(await screen.findByRole('alert')).toHaveTextContent(/Cannot reach the API/);
    expect(screen.getByRole('button', { name: 'Retry' })).toBeInTheDocument();
  });

  it('boots with GET /auth/me and sends credentials on every request', async () => {
    const fetchMock = route({ '/auth/me': () => jsonResponse(me()), '/emails/check': () => jsonResponse({}, 500) });
    render(<App />);
    await screen.findByRole('navigation', { name: 'Main' });
    const meCall = callsTo(fetchMock, 'GET', '/auth/me')[0];
    expect(meCall?.[1]).toMatchObject({ credentials: 'include' });
    for (const [url, init] of fetchMock.mock.calls) {
      if (String(url).endsWith('/health')) continue;
      expect(init).toMatchObject({ credentials: 'include' });
    }
  });

  it('shows the login screen on 401 with both sign-in options and no app content', async () => {
    route({ '/auth/me': signedOut });
    render(<App />);
    expect(await screen.findByRole('heading', { name: 'Sign in' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Connect Gmail (Read-Only)' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Local Dev Login' })).toBeInTheDocument();
    expect(screen.queryByRole('navigation', { name: 'Main' })).not.toBeInTheDocument();
    expect(screen.queryByTestId('account')).not.toBeInTheDocument();
  });

  it('local dev login signs in and then shows the account in the header', async () => {
    let signedIn = false;
    const fetchMock = route({
      '/auth/me': () => (signedIn ? jsonResponse(me({ email: 'dev@local.test', gmailConnected: false })) : signedOut()),
      'POST /auth/dev-login': () => {
        signedIn = true;
        return jsonResponse({ token: 't' });
      },
    });
    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: 'Local Dev Login' }));
    const account = await screen.findByTestId('account');
    expect(account).toHaveTextContent('dev@local.test');
    expect(screen.getByTestId('gmail-status')).toHaveTextContent('Gmail not connected');
    expect(callsTo(fetchMock, 'POST', '/auth/dev-login')).toHaveLength(1);
  });

  it('hides Local Dev Login with a friendly notice when the server answers 404', async () => {
    route({ '/auth/me': signedOut, 'POST /auth/dev-login': () => jsonResponse({ message: 'Not Found' }, 404) });
    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: 'Local Dev Login' }));
    expect(await screen.findByText(/Local dev login is turned off/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Local Dev Login' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Connect Gmail (Read-Only)' })).toBeInTheDocument();
    expect(screen.queryByText(/No report was found/)).not.toBeInTheDocument();
  });

  it('shows the connected email and Gmail status, and logs out back to the login screen', async () => {
    let out = false;
    const fetchMock = route({
      '/auth/me': () => (out ? signedOut() : jsonResponse(me())),
      'POST /auth/logout': () => {
        out = true;
        return jsonResponse({ loggedOut: true });
      },
    });
    render(<App />);
    expect(await screen.findByTestId('account')).toHaveTextContent('asha@example.com');
    expect(screen.getByTestId('gmail-status')).toHaveTextContent('Gmail connected');
    fireEvent.click(screen.getByRole('button', { name: 'Log out' }));
    expect(await screen.findByRole('heading', { name: 'Sign in' })).toBeInTheDocument();
    expect(callsTo(fetchMock, 'POST', '/auth/logout')).toHaveLength(1);
    expect(screen.queryByTestId('account')).not.toBeInTheDocument();
  });

  it('shows a notice carried back from a cancelled Google sign-in and clears it from the URL', async () => {
    window.history.replaceState({}, '', '/?auth_error=access_denied');
    route({ '/auth/me': signedOut });
    render(<App />);
    expect(await screen.findByRole('alert')).toHaveTextContent(/cancelled/);
    expect(window.location.search).toBe('');
  });

  it('falls back to the login screen when a later call returns 401 (expired session)', async () => {
    route({ '/auth/me': () => jsonResponse(me()), '/emails?': () => jsonResponse({ message: 'Unauthorized' }, 401) });
    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: 'Inbox Dashboard' }));
    expect(await screen.findByRole('heading', { name: 'Sign in' })).toBeInTheDocument();
  });
});

describe('App: consent', () => {
  const consentless = () => jsonResponse(me({ consentAcceptedAt: null, consentVersion: null }));

  it('asks for explicit consent when none has been given, explaining what is and is not stored', async () => {
    route({ '/auth/me': consentless });
    render(<App />);
    const dialog = await screen.findByRole('dialog', { name: 'Your consent' });
    expect(dialog).toHaveAttribute('aria-modal', 'true');
    expect(within(dialog).getByText(/Read-only access/)).toBeInTheDocument();
    expect(within(dialog).getByText(/Raw email bodies and\s+attachments are not stored/)).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'I agree' })).toHaveFocus();
  });

  it('records consent with POST /auth/consent { consentVersion: "v1.0" } and dismisses the dialog', async () => {
    const fetchMock = route({
      '/auth/me': consentless,
      'POST /auth/consent': () => jsonResponse(me({ consentAcceptedAt: '2026-12-06T10:00:00.000Z', consentVersion: 'v1.0' })),
    });
    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: 'I agree' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    const [, init] = callsTo(fetchMock, 'POST', '/auth/consent')[0] ?? [];
    expect(JSON.parse(String((init as RequestInit).body))).toEqual({ consentVersion: 'v1.0' });
    expect(screen.getByRole('navigation', { name: 'Main' })).toBeInTheDocument();
  });

  it('keeps the dialog open and shows the error when saving consent fails', async () => {
    route({ '/auth/me': consentless, 'POST /auth/consent': () => jsonResponse({ message: 'boom' }, 500) });
    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: 'I agree' }));
    expect(await within(screen.getByRole('dialog')).findByRole('alert')).toHaveTextContent(/HTTP 500/);
    expect(screen.getByRole('button', { name: 'I agree' })).toBeEnabled();
  });

  it('declining logs the user out', async () => {
    const fetchMock = route({ '/auth/me': consentless, 'POST /auth/logout': () => jsonResponse({ loggedOut: true }) });
    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: 'Decline and log out' }));
    expect(await screen.findByRole('heading', { name: 'Sign in' })).toBeInTheDocument();
    expect(callsTo(fetchMock, 'POST', '/auth/logout')).toHaveLength(1);
  });

  it('does not show the dialog once consent exists', async () => {
    route({ '/auth/me': () => jsonResponse(me()) });
    render(<App />);
    await screen.findByRole('navigation', { name: 'Main' });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });
});

describe('App: navigation', () => {
  it('has Check Email and Inbox Dashboard tabs, starting on the checker', async () => {
    route({ '/auth/me': () => jsonResponse(me()), '/emails?': () => jsonResponse(list([])) });
    render(<App />);
    const nav = await screen.findByRole('navigation', { name: 'Main' });
    const check = within(nav).getByRole('button', { name: 'Check Email' });
    const inbox = within(nav).getByRole('button', { name: 'Inbox Dashboard' });
    expect(check).toHaveAttribute('aria-current', 'page');
    expect(inbox).not.toHaveAttribute('aria-current');
    expect(screen.getByRole('tab', { name: /Paste text/ })).toBeInTheDocument();

    fireEvent.click(inbox);
    expect(inbox).toHaveAttribute('aria-current', 'page');
    expect(await screen.findByRole('region', { name: 'Inbox dashboard' })).toBeInTheDocument();
    expect(screen.queryByRole('tab', { name: /Paste text/ })).not.toBeInTheDocument();

    fireEvent.click(check);
    expect(screen.getByRole('tab', { name: /Paste text/ })).toBeInTheDocument();
  });
});

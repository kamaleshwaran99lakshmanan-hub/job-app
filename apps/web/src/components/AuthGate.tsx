import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import type { AuthMeResponse } from '@job-assistant/shared';
import { ApiError, UNAUTHORIZED_EVENT, acceptConsent, getMe, logout } from '../api/client';
import { errorMessage } from '../api/errors';
import { ConsentModal } from './ConsentModal';
import { Header } from './Header';
import { LoginScreen } from './LoginScreen';

type Session =
  | { status: 'loading' }
  | { status: 'anonymous' }
  | { status: 'error'; message: string }
  | { status: 'authenticated'; user: AuthMeResponse };

export interface AuthContextValue {
  user: AuthMeResponse;
  /** Records consent for the current version and refreshes the user. */
  acceptConsent: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function useAuth(): AuthContextValue {
  const value = useContext(AuthContext);
  if (!value) throw new Error('useAuth must be used inside <AuthGate>');
  return value;
}

const AUTH_ERRORS: Record<string, string> = {
  access_denied: 'Google sign-in was cancelled. Connect Gmail to continue.',
};

/** Reads ?auth_error=… left behind by a failed OAuth redirect (pure: safe under StrictMode double-init). */
function readAuthNotice(): string | null {
  const code = new URLSearchParams(window.location.search).get('auth_error');
  if (!code) return null;
  return AUTH_ERRORS[code] ?? 'Google sign-in did not complete. Please try again.';
}

function clearAuthParam(): void {
  const url = new URL(window.location.href);
  if (!url.searchParams.has('auth_error')) return;
  url.searchParams.delete('auth_error');
  window.history.replaceState({}, '', `${url.pathname}${url.search}${url.hash}`);
}

/**
 * Boots the session with GET /auth/me. Signed out -> login screen; signed in -> consent
 * (until accepted) and then the app. The header with API status and account always shows.
 */
export function AuthGate({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<Session>({ status: 'loading' });
  const [notice] = useState(readAuthNotice);
  const [loggingOut, setLoggingOut] = useState(false);

  const load = useCallback(async () => {
    setSession({ status: 'loading' });
    try {
      setSession({ status: 'authenticated', user: await getMe() });
    } catch (err) {
      if (err instanceof ApiError && err.kind === 'unauthorized') setSession({ status: 'anonymous' });
      else setSession({ status: 'error', message: errorMessage(err) });
    }
  }, []);

  useEffect(() => {
    clearAuthParam();
    void load();
  }, [load]);

  // A 401 from any later call (expired session) drops back to the login screen.
  useEffect(() => {
    const onUnauthorized = () => setSession({ status: 'anonymous' });
    window.addEventListener(UNAUTHORIZED_EVENT, onUnauthorized);
    return () => window.removeEventListener(UNAUTHORIZED_EVENT, onUnauthorized);
  }, []);

  const doLogout = useCallback(async () => {
    setLoggingOut(true);
    try {
      await logout();
    } catch {
      /* the cookie is HttpOnly: if the call failed we still return to the login screen */
    } finally {
      setLoggingOut(false);
      setSession({ status: 'anonymous' });
    }
  }, []);

  const user = session.status === 'authenticated' ? session.user : null;

  const value = useMemo<AuthContextValue | null>(
    () =>
      user
        ? {
            user,
            acceptConsent: async () => {
              const updated = await acceptConsent();
              setSession({ status: 'authenticated', user: updated });
            },
          }
        : null,
    [user],
  );

  return (
    <div className="shell">
      <Header user={user} onLogout={() => void doLogout()} loggingOut={loggingOut} />
      <main>
        {session.status === 'loading' && (
          <div className="card loading" role="status">
            <span className="spinner" aria-hidden="true" /> Checking your session…
          </div>
        )}
        {session.status === 'error' && (
          <div className="banner banner-error" role="alert">
            <span>{session.message}</span>
            <button type="button" className="btn btn-secondary btn-small" onClick={() => void load()}>
              Retry
            </button>
          </div>
        )}
        {session.status === 'anonymous' && <LoginScreen notice={notice} onSignedIn={() => void load()} />}
        {value && (
          <AuthContext.Provider value={value}>
            {children}
            {!value.user.consentAcceptedAt && <ConsentModal onAccept={value.acceptConsent} onDecline={() => void doLogout()} />}
          </AuthContext.Provider>
        )}
      </main>
    </div>
  );
}

import { useState } from 'react';
import { ApiError, devLogin, googleLoginUrl } from '../api/client';
import { errorMessage } from '../api/errors';

interface Props {
  /** Called after a successful dev login so the gate re-reads the session. */
  onSignedIn: () => void;
  /** Message carried back from the OAuth redirect, e.g. the user denied access at Google. */
  notice?: string | null;
  /** Test seam: how to leave for Google. Defaults to a full-page navigation. */
  navigate?: (url: string) => void;
}

export function LoginScreen({ onSignedIn, notice, navigate = (url) => window.location.assign(url) }: Props) {
  const [busy, setBusy] = useState(false);
  const [devDisabled, setDevDisabled] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const runDevLogin = async () => {
    setBusy(true);
    setError(null);
    try {
      await devLogin();
      onSignedIn();
    } catch (err) {
      if (err instanceof ApiError && err.kind === 'not_found') setDevDisabled(true);
      else setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="card login" aria-labelledby="login-title">
      <h2 id="login-title">Sign in</h2>
      <p>
        Connect your Gmail with <strong>read-only</strong> access to screen recruiter emails automatically. We can read
        mail but can never send, delete or change it.
      </p>
      {notice && (
        <div className="banner banner-warn" role="alert">
          {notice}
        </div>
      )}
      {error && (
        <div className="banner banner-error" role="alert">
          {error}
        </div>
      )}
      <div className="login-actions">
        <button type="button" className="btn btn-primary" onClick={() => navigate(googleLoginUrl())}>
          Connect Gmail (Read-Only)
        </button>
        {!devDisabled && (
          <button type="button" className="btn btn-secondary" onClick={() => void runDevLogin()} disabled={busy}>
            {busy ? 'Signing in…' : 'Local Dev Login'}
          </button>
        )}
      </div>
      {devDisabled && (
        <p className="muted small" role="status">
          Local dev login is turned off on this server. Use Connect Gmail instead.
        </p>
      )}
    </section>
  );
}

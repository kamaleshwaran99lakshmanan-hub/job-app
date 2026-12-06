import { useEffect, useState } from 'react';
import type { AuthMeResponse } from '@job-assistant/shared';
import { getHealth } from '../api/client';

type Status = 'checking' | 'online' | 'offline';

const LABELS: Record<Status, string> = {
  checking: 'Checking API…',
  online: 'API online',
  offline: 'API offline',
};

interface Props {
  /** Signed-in user, or null/undefined on the login screen. */
  user?: AuthMeResponse | null;
  onLogout?: () => void;
  loggingOut?: boolean;
}

export function Header({ user, onLogout, loggingOut = false }: Props) {
  const [status, setStatus] = useState<Status>('checking');

  useEffect(() => {
    let active = true;
    const poll = () => {
      getHealth().then(
        () => active && setStatus('online'),
        () => active && setStatus('offline'),
      );
    };
    poll();
    const timer = window.setInterval(poll, 30_000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, []);

  return (
    <header className="app-header">
      <div>
        <h1>Job Application Assistant</h1>
        <p className="muted">Risk checker: screen a recruiter email before you reply.</p>
      </div>
      <div className="header-side">
        <span className={`status status-${status}`} role="status" data-testid="api-status">
          <span className="dot" aria-hidden="true" />
          {LABELS[status]}
        </span>
        {user && (
          <div className="account" data-testid="account">
            <span className="account-email" title={user.email}>
              {user.email}
            </span>
            <span className={`pill ${user.gmailConnected ? 'pill-ok' : 'pill-warn'}`} data-testid="gmail-status">
              {user.gmailConnected ? 'Gmail connected' : 'Gmail not connected'}
            </span>
            <button type="button" className="btn btn-secondary btn-small" onClick={onLogout} disabled={loggingOut}>
              {loggingOut ? 'Logging out…' : 'Log out'}
            </button>
          </div>
        )}
      </div>
    </header>
  );
}

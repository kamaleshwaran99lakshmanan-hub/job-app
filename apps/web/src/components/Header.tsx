import { useEffect, useState } from 'react';
import { getHealth } from '../api/client';

type Status = 'checking' | 'online' | 'offline';

const LABELS: Record<Status, string> = {
  checking: 'Checking API…',
  online: 'API online',
  offline: 'API offline',
};

export function Header() {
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
      <span className={`status status-${status}`} role="status" data-testid="api-status">
        <span className="dot" aria-hidden="true" />
        {LABELS[status]}
      </span>
    </header>
  );
}

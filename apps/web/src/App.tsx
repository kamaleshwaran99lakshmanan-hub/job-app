import { useState } from 'react';
import { AuthGate } from './components/AuthGate';
import { CheckerPage } from './pages/CheckerPage';
import { InboxPage } from './pages/InboxPage';

type Page = 'check' | 'inbox';

const PAGES: Array<{ id: Page; label: string }> = [
  { id: 'check', label: 'Check Email' },
  { id: 'inbox', label: 'Inbox Dashboard' },
];

function Workspace() {
  const [page, setPage] = useState<Page>('check');
  return (
    <>
      <nav className="main-nav" aria-label="Main">
        {PAGES.map((p) => (
          <button
            key={p.id}
            type="button"
            className={`nav-link ${page === p.id ? 'active' : ''}`}
            aria-current={page === p.id ? 'page' : undefined}
            onClick={() => setPage(p.id)}
          >
            {p.label}
          </button>
        ))}
      </nav>
      {page === 'check' ? <CheckerPage /> : <InboxPage />}
    </>
  );
}

export function App() {
  return (
    <AuthGate>
      <Workspace />
    </AuthGate>
  );
}

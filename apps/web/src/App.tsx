import { useState } from 'react';
import { AuthGate } from './components/AuthGate';
import { CheckerPage } from './pages/CheckerPage';
import { ApplicationsPage } from './pages/ApplicationsPage';
import { CompaniesPage } from './pages/CompaniesPage';
import { InboxPage } from './pages/InboxPage';
import { JobsPage } from './pages/JobsPage';
import { ProfilePage } from './pages/ProfilePage';

type Page = 'check' | 'inbox' | 'jobs' | 'companies' | 'applications' | 'profile';

const PAGES: Array<{ id: Page; label: string }> = [
  { id: 'check', label: 'Check Email' },
  { id: 'inbox', label: 'Inbox' },
  { id: 'jobs', label: 'Jobs' },
  { id: 'companies', label: 'Companies' },
  { id: 'applications', label: 'Applications' },
  { id: 'profile', label: 'Profile & Extension' },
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
      {page === 'check' && <CheckerPage />}
      {page === 'inbox' && <InboxPage />}
      {page === 'jobs' && <JobsPage />}
      {page === 'companies' && <CompaniesPage />}
      {page === 'applications' && <ApplicationsPage />}
      {page === 'profile' && <ProfilePage />}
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

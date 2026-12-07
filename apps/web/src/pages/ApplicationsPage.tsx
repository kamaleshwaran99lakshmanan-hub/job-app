import { useCallback, useEffect, useMemo, useState } from 'react';
import type { ApplicationItem, ApplicationStatus, ResumeVersion } from '@job-assistant/shared';
import { confirmApplication, getProfile, listApplications } from '../api/client';
import { errorMessage } from '../api/errors';
import { ErrorBanner, InfoBanner, Loading, formatDateTime } from '../components/Banners';
import { ChipGroup } from '../components/ChipGroup';
import { StatusBadge } from './JobsPage';

type Filter = 'ALL' | ApplicationStatus;
const FILTERS: Array<{ value: Filter; label: string }> = [
  { value: 'ALL', label: 'All' },
  { value: 'OPENED', label: 'Opened' },
  { value: 'PREFILLED', label: 'Prefilled' },
  { value: 'SUBMITTED', label: 'Submitted' },
];
const NOTES_KEY = 'notes';

function ConfirmPanel({ app, resumes, onDone, onCancel }: { app: ApplicationItem; resumes: ResumeVersion[]; onDone: (a: ApplicationItem) => void; onCancel: () => void }) {
  const known = resumes.some((r) => r.id === app.resumeVersion);
  const [resume, setResume] = useState(app.resumeVersion);
  const [notes, setNotes] = useState(app.answers[NOTES_KEY] ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      const answers = { ...app.answers };
      if (notes.trim()) answers[NOTES_KEY] = notes.trim();
      else delete answers[NOTES_KEY];
      onDone(await confirmApplication(app.id, { ...(resume ? { resumeVersion: resume } : {}), answers }));
    } catch (err) {
      setError(errorMessage(err));
      setBusy(false);
    }
  };

  return (
    <div className="confirm-panel" role="group" aria-label={`Confirm submission for ${app.job.title}`}>
      <p className="small">Only confirm after you have pressed Submit on the company&apos;s own site. This just updates your tracker.</p>
      <label className="field">
        Resume version submitted
        <select value={resume} onChange={(e) => setResume(e.target.value)}>
          {!known && <option value={app.resumeVersion}>{app.resumeVersion || 'None recorded'}</option>}
          {resumes.map((r) => (
            <option key={r.id} value={r.id}>{r.filename}</option>
          ))}
        </select>
      </label>
      <label className="field">
        Notes (optional)
        <textarea rows={2} value={notes} maxLength={4000} onChange={(e) => setNotes(e.target.value)} />
      </label>
      {error && <ErrorBanner message={error} />}
      <div className="item-actions">
        <button type="button" className="btn btn-primary btn-small" disabled={busy} onClick={() => void submit()}>
          {busy ? 'Saving…' : 'Yes, I submitted it'}
        </button>
        <button type="button" className="btn btn-secondary btn-small" disabled={busy} onClick={onCancel}>Cancel</button>
      </div>
    </div>
  );
}

export function ApplicationsPage() {
  const [filter, setFilter] = useState<Filter>('ALL');
  const [items, setItems] = useState<ApplicationItem[] | null>(null);
  const [resumes, setResumes] = useState<ResumeVersion[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [confirming, setConfirming] = useState<string | null>(null);
  const [expanded, setExpanded] = useState<Set<string>>(new Set());

  const resumeName = useMemo(() => new Map(resumes.map((r) => [r.id, r.filename])), [resumes]);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setItems((await listApplications({ limit: 200 })).items);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
    getProfile().then((p) => setResumes(p.resumeVersions)).catch(() => undefined);
  }, [load]);

  const visible = (items ?? []).filter((a) => filter === 'ALL' || a.status === filter);
  const toggle = (id: string) =>
    setExpanded((s) => {
      const n = new Set(s);
      if (!n.delete(id)) n.add(id);
      return n;
    });

  const onConfirmed = (updated: ApplicationItem) => {
    setItems((list) => (list ?? []).map((a) => (a.id === updated.id ? updated : a)));
    setConfirming(null);
    setNotice(`Marked "${updated.job.title}" at ${updated.company.name} as submitted.`);
  };

  return (
    <section className="page" aria-label="Applications">
      <div className="card filters">
        <ChipGroup label="Status" options={FILTERS} value={filter} onChange={setFilter} />
      </div>
      <div aria-live="polite" className="stack">
        {notice && <InfoBanner>{notice}</InfoBanner>}
        {error && <ErrorBanner message={error} onRetry={() => void load()} />}
      </div>
      {loading && !items && <Loading text="Loading applications…" />}
      {items && visible.length === 0 && !error && (
        <div className="card empty" data-testid="empty">
          <h3>{filter === 'ALL' ? 'No applications yet' : 'Nothing here'}</h3>
          <p className="muted">{filter === 'ALL' ? 'Applications appear when you open a job from the Jobs tab with the extension connected.' : 'No applications have this status.'}</p>
        </div>
      )}
      <ul className="item-list" aria-busy={loading}>
        {visible.map((a) => {
          const open = expanded.has(a.id);
          const entries = Object.entries(a.answers);
          return (
            <li key={a.id} className="card item-card" data-testid="application-row">
              <div className="item-head">
                <h3>{a.job.title}</h3>
                <StatusBadge status={a.status} />
              </div>
              <p className="small"><strong>{a.company.name}</strong> <span className="muted">· {a.job.location || 'Location not listed'}</span></p>
              <p className="muted small">
                Resume: {a.resumeVersion ? resumeName.get(a.resumeVersion) ?? a.resumeVersion : 'none recorded'} · updated {formatDateTime(a.updatedAt)}
                {a.submittedAt && <> · submitted {formatDateTime(a.submittedAt)}</>}
              </p>
              <div className="item-actions">
                <button type="button" className="btn btn-secondary btn-small" aria-expanded={open} onClick={() => toggle(a.id)}>
                  {open ? 'Hide answers' : `Answers (${entries.length})`}
                </button>
                {a.status !== 'SUBMITTED' && confirming !== a.id && (
                  <button type="button" className="btn btn-primary btn-small" onClick={() => setConfirming(a.id)}>
                    Confirm Submitted
                  </button>
                )}
              </div>
              {open && (
                entries.length === 0 ? (
                  <p className="muted small">No answers were saved for this application.</p>
                ) : (
                  <dl className="answers">
                    {entries.map(([k, v]) => (
                      <div key={k}>
                        <dt>{k}</dt>
                        <dd>{v}</dd>
                      </div>
                    ))}
                  </dl>
                )
              )}
              {confirming === a.id && <ConfirmPanel app={a} resumes={resumes} onDone={onConfirmed} onCancel={() => setConfirming(null)} />}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

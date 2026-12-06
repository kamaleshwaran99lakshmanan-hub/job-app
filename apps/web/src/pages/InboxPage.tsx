import { useCallback, useEffect, useRef, useState } from 'react';
import type { EmailListItem, EmailListResponse, EmailSource, RiskBand, RiskReportResponse } from '@job-assistant/shared';
import { ApiError, deleteEmail, getReport, googleLoginUrl, listEmails, triggerSync } from '../api/client';
import { errorMessage } from '../api/errors';
import { useAuth } from '../components/AuthGate';
import { readReportParam, writeReportParam } from '../lib/report-url';
import { ReportView } from '../components/ReportView';

const PAGE_SIZE = 20;
const BANDS: Array<RiskBand | 'ALL'> = ['ALL', 'HIGH', 'REVIEW', 'LOW'];
const SOURCES: Array<EmailSource | 'ALL'> = ['ALL', 'GMAIL', 'EML', 'PASTE'];
/** Sync runs in a background job; refresh once after it has had time to finish. */
const POST_SYNC_REFRESH_MS = 6000;

type SyncNotice =
  | { kind: 'queued'; text: string }
  | { kind: 'connect' }
  | { kind: 'consent' }
  | { kind: 'error'; text: string };

type Detail = { kind: 'loading' } | { kind: 'error'; message: string } | { kind: 'report'; report: RiskReportResponse };

export function InboxPage({ connectGmail = (url: string) => window.location.assign(url) }: { connectGmail?: (url: string) => void }) {
  const auth = useAuth();
  const [band, setBand] = useState<RiskBand | 'ALL'>('ALL');
  const [source, setSource] = useState<EmailSource | 'ALL'>('ALL');
  const [offset, setOffset] = useState(0);
  const [data, setData] = useState<EmailListResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [syncing, setSyncing] = useState(false);
  const [notice, setNotice] = useState<SyncNotice | null>(null);
  const [confirming, setConfirming] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<string | null>(null);
  const [selected, setSelected] = useState<{ id: string; detail: Detail } | null>(null);
  const requestId = useRef(0);
  const refreshTimer = useRef<number | null>(null);

  const load = useCallback(async () => {
    const current = ++requestId.current;
    setLoading(true);
    setError(null);
    try {
      const res = await listEmails({
        limit: PAGE_SIZE,
        offset,
        ...(band !== 'ALL' ? { band } : {}),
        ...(source !== 'ALL' ? { source } : {}),
      });
      if (current !== requestId.current) return;
      // Deleting the last row of a page leaves an empty page: step back.
      if (res.items.length === 0 && res.total > 0 && offset > 0) {
        setOffset(Math.max(0, Math.floor((res.total - 1) / PAGE_SIZE) * PAGE_SIZE));
        return;
      }
      setData(res);
    } catch (err) {
      if (current === requestId.current) setError(errorMessage(err));
    } finally {
      if (current === requestId.current) setLoading(false);
    }
  }, [band, source, offset]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(
    () => () => {
      if (refreshTimer.current !== null) window.clearTimeout(refreshTimer.current);
    },
    [],
  );

  const changeBand = (next: RiskBand | 'ALL') => {
    setBand(next);
    setOffset(0);
  };
  const changeSource = (next: EmailSource | 'ALL') => {
    setSource(next);
    setOffset(0);
  };

  const sync = async () => {
    setSyncing(true);
    setNotice(null);
    try {
      const res = await triggerSync();
      setNotice({
        kind: 'queued',
        text:
          res.status === 'queued'
            ? 'Sync queued. New job emails will appear here shortly.'
            : 'A sync is already queued. New job emails will appear here shortly.',
      });
      if (refreshTimer.current !== null) window.clearTimeout(refreshTimer.current);
      refreshTimer.current = window.setTimeout(() => void load(), POST_SYNC_REFRESH_MS);
    } catch (err) {
      if (err instanceof ApiError && err.status === 400) setNotice({ kind: 'connect' });
      else if (err instanceof ApiError && err.status === 403) setNotice({ kind: 'consent' });
      else setNotice({ kind: 'error', text: errorMessage(err) });
    } finally {
      setSyncing(false);
    }
  };

  const open = async (item: EmailListItem) => {
    setSelected({ id: item.emailId, detail: { kind: 'loading' } });
    try {
      const report = await getReport(item.emailId);
      setSelected((s) => (s?.id === item.emailId ? { id: item.emailId, detail: { kind: 'report', report } } : s));
    } catch (err) {
      setSelected((s) => (s?.id === item.emailId ? { id: item.emailId, detail: { kind: 'error', message: errorMessage(err) } } : s));
    }
  };

  const remove = async (emailId: string) => {
    setDeleting(emailId);
    setError(null);
    try {
      await deleteEmail(emailId);
    } catch (err) {
      // Already gone (deleted elsewhere): the list refresh below makes it disappear.
      if (!(err instanceof ApiError && err.kind === 'not_found')) {
        setError(errorMessage(err));
        setDeleting(null);
        setConfirming(null);
        return;
      }
    }
    setDeleting(null);
    setConfirming(null);
    setSelected((s) => (s?.id === emailId ? null : s));
    // The checker's deep link must not keep pointing at a report that no longer exists.
    if (readReportParam() === emailId) writeReportParam(null, 'replace');
    await load();
  };

  if (selected) {
    return (
      <section aria-label="Email report">
        <div className="report-actions">
          <button type="button" className="btn btn-ghost btn-small" onClick={() => setSelected(null)}>
            ← Back to inbox
          </button>
        </div>
        {selected.detail.kind === 'loading' && (
          <div className="card loading" role="status">
            <span className="spinner" aria-hidden="true" /> Loading report…
          </div>
        )}
        {selected.detail.kind === 'error' && (
          <div className="banner banner-error" role="alert">
            {selected.detail.message}
          </div>
        )}
        {selected.detail.kind === 'report' && <ReportView report={selected.detail.report} />}
      </section>
    );
  }

  const items = data?.items ?? [];
  const total = data?.total ?? 0;
  const filtered = band !== 'ALL' || source !== 'ALL';

  return (
    <section className="inbox" aria-label="Inbox dashboard">
      <div className="inbox-toolbar">
        <div className="filters">
          <FilterGroup label="Risk band" options={BANDS} value={band} onChange={changeBand} />
          <FilterGroup label="Source" options={SOURCES} value={source} onChange={changeSource} />
        </div>
        <div className="inbox-actions">
          <button type="button" className="btn btn-secondary btn-small" onClick={() => void load()} disabled={loading}>
            Refresh
          </button>
          <button type="button" className="btn btn-primary" onClick={() => void sync()} disabled={syncing}>
            {syncing ? 'Queuing…' : 'Sync Gmail Now'}
          </button>
        </div>
      </div>

      <div aria-live="polite">
        {notice?.kind === 'queued' && (
          <div className="banner banner-info" role="status">
            {notice.text}
          </div>
        )}
        {notice?.kind === 'connect' && (
          <div className="banner banner-warn" role="alert">
            <span>Gmail is not connected yet. Connect it (read-only) to sync your inbox.</span>{' '}
            <button type="button" className="btn btn-primary btn-small" onClick={() => connectGmail(googleLoginUrl())}>
              Connect Gmail (Read-Only)
            </button>
          </div>
        )}
        {notice?.kind === 'consent' && (
          <div className="banner banner-warn" role="alert">
            <span>We need your consent before syncing Gmail.</span>{' '}
            <button type="button" className="btn btn-primary btn-small" onClick={() => void auth.acceptConsent()}>
              Accept consent
            </button>
          </div>
        )}
        {notice?.kind === 'error' && (
          <div className="banner banner-error" role="alert">
            {notice.text}
          </div>
        )}
        {error && (
          <div className="banner banner-error" role="alert">
            <span>{error}</span>
            <button type="button" className="btn btn-secondary btn-small" onClick={() => void load()}>
              Retry
            </button>
          </div>
        )}
      </div>

      {loading && !data && (
        <div className="card loading" role="status">
          <span className="spinner" aria-hidden="true" /> Loading your inbox…
        </div>
      )}

      {data && items.length === 0 && !error && (
        <div className="card empty" data-testid="empty">
          <h3>{filtered ? 'No emails match these filters' : 'No emails yet'}</h3>
          <p className="muted">
            {filtered
              ? 'Try a different band or source.'
              : 'Check an email on the Check Email tab, or sync your Gmail to screen recruiter mail automatically.'}
          </p>
        </div>
      )}

      {items.length > 0 && (
        <>
          <p className="muted small" data-testid="count">
            Showing {offset + 1}–{offset + items.length} of {total}
          </p>
          <ul className="email-list" aria-busy={loading}>
            {items.map((item) => (
              <EmailRow
                key={item.emailId}
                item={item}
                confirming={confirming === item.emailId}
                deleting={deleting === item.emailId}
                onOpen={() => void open(item)}
                onAskDelete={() => setConfirming(item.emailId)}
                onCancelDelete={() => setConfirming(null)}
                onConfirmDelete={() => void remove(item.emailId)}
              />
            ))}
          </ul>
          {total > PAGE_SIZE && (
            <div className="pager">
              <button type="button" className="btn btn-secondary btn-small" disabled={offset === 0 || loading} onClick={() => setOffset(Math.max(0, offset - PAGE_SIZE))}>
                Previous
              </button>
              <button type="button" className="btn btn-secondary btn-small" disabled={offset + PAGE_SIZE >= total || loading} onClick={() => setOffset(offset + PAGE_SIZE)}>
                Next
              </button>
            </div>
          )}
        </>
      )}
    </section>
  );
}

function FilterGroup<T extends string>({ label, options, value, onChange }: { label: string; options: T[]; value: T; onChange: (v: T) => void }) {
  return (
    <div className="filter-group" role="group" aria-label={label}>
      <span className="filter-label muted small">{label}</span>
      {options.map((opt) => (
        <button key={opt} type="button" className={`chip ${opt === value ? 'chip-active' : ''}`} aria-pressed={opt === value} onClick={() => onChange(opt)}>
          {opt}
        </button>
      ))}
    </div>
  );
}

interface RowProps {
  item: EmailListItem;
  confirming: boolean;
  deleting: boolean;
  onOpen: () => void;
  onAskDelete: () => void;
  onCancelDelete: () => void;
  onConfirmDelete: () => void;
}

function EmailRow({ item, confirming, deleting, onOpen, onAskDelete, onCancelDelete, onConfirmDelete }: RowProps) {
  const details = [item.claimedCompany, item.roleTitle, item.compensation].filter((v): v is string => !!v);
  return (
    <li className={`email-row band-${item.band.toLowerCase()}`} data-testid="email-row">
      <button type="button" className="email-open" onClick={onOpen} aria-label={`Open report: ${item.subject || '(no subject)'}`}>
        <span className="email-risk">
          <span className={`badge band-badge band-${item.band.toLowerCase()}`}>{item.band}</span>
          <span className="email-score">{item.score}</span>
        </span>
        <span className="email-main">
          <span className="email-subject">{item.subject || '(no subject)'}</span>
          <span className="email-sender muted small">{item.sender || 'unknown sender'}</span>
          {details.length > 0 && <span className="email-details small">{details.join(' · ')}</span>}
        </span>
        <span className="email-side">
          <span className="pill">{item.source}</span>
          <span className="muted small">{new Date(item.receivedAt).toLocaleDateString()}</span>
        </span>
      </button>
      <div className="email-delete">
        {confirming ? (
          <>
            <span className="small">Delete this email and its report?</span>
            <button type="button" className="btn btn-danger btn-small" onClick={onConfirmDelete} disabled={deleting}>
              {deleting ? 'Deleting…' : 'Confirm delete'}
            </button>
            <button type="button" className="btn btn-secondary btn-small" onClick={onCancelDelete} disabled={deleting}>
              Cancel
            </button>
          </>
        ) : (
          <button type="button" className="btn btn-secondary btn-small" onClick={onAskDelete} aria-label={`Delete ${item.subject || 'email'}`}>
            Delete
          </button>
        )}
      </div>
    </li>
  );
}

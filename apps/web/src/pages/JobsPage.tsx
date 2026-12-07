import { useCallback, useEffect, useMemo, useState } from 'react';
import type { CompanyItem, JobApplicationStatus, JobItem } from '@job-assistant/shared';
import { listCompanies, listJobs } from '../api/client';
import { errorMessage } from '../api/errors';
import { ErrorBanner, Loading } from '../components/Banners';
import { ChipGroup } from '../components/ChipGroup';

const SCORE_OPTIONS = [
  { value: 0, label: 'All' },
  { value: 50, label: '>= 50' },
  { value: 75, label: '>= 75' },
];
const STATUS_OPTIONS: Array<{ value: JobApplicationStatus | 'ALL'; label: string }> = [
  { value: 'ALL', label: 'All' },
  { value: 'UNAPPLIED', label: 'Unapplied' },
  { value: 'OPENED', label: 'Opened' },
  { value: 'PREFILLED', label: 'Prefilled' },
  { value: 'SUBMITTED', label: 'Submitted' },
];
const STATUS_LABEL: Record<JobApplicationStatus, string> = { UNAPPLIED: 'Unapplied', OPENED: 'Opened', PREFILLED: 'Prefilled', SUBMITTED: 'Submitted' };

export const scoreTone = (s: number): 'high' | 'mid' | 'low' => (s >= 75 ? 'high' : s >= 50 ? 'mid' : 'low');

export function StatusBadge({ status }: { status: JobApplicationStatus }) {
  return <span className={`badge status-${status.toLowerCase()}`}>{STATUS_LABEL[status]}</span>;
}

export function JobsPage() {
  const [companyId, setCompanyId] = useState('');
  const [minScore, setMinScore] = useState(0);
  const [status, setStatus] = useState<JobApplicationStatus | 'ALL'>('ALL');
  const [jobs, setJobs] = useState<JobItem[] | null>(null);
  const [total, setTotal] = useState(0);
  const [companies, setCompanies] = useState<CompanyItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const domainById = useMemo(() => new Map(companies.map((c) => [c.id, c.officialDomain])), [companies]);

  useEffect(() => {
    // Companies feed the filter and the verified-domain badge; the job list is useful without them.
    listCompanies().then((r) => setCompanies(r.items)).catch(() => undefined);
  }, []);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await listJobs({
        ...(companyId ? { companyId } : {}),
        ...(minScore > 0 ? { minFitScore: minScore } : {}),
        ...(status !== 'ALL' ? { status } : {}),
        limit: 100,
      });
      setJobs(res.items);
      setTotal(res.total);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setLoading(false);
    }
  }, [companyId, minScore, status]);

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <section className="page" aria-label="Jobs feed">
      <div className="card filters">
        <label className="filter-group">
          <span className="filter-label muted small">Company</span>
          <select value={companyId} onChange={(e) => setCompanyId(e.target.value)} aria-label="Company">
            <option value="">All companies</option>
            {companies.map((c) => (
              <option key={c.id} value={c.id}>{c.name}</option>
            ))}
          </select>
        </label>
        <ChipGroup label="Fit score" options={SCORE_OPTIONS} value={minScore} onChange={setMinScore} />
        <ChipGroup label="Status" options={STATUS_OPTIONS} value={status} onChange={setStatus} />
      </div>

      {error && <ErrorBanner message={error} onRetry={() => void load()} />}
      {loading && !jobs && <Loading text="Loading jobs…" />}
      {jobs && jobs.length === 0 && !error && (
        <div className="card empty" data-testid="empty">
          <h3>No jobs match</h3>
          <p className="muted">Add target companies and run Scrape Now, or loosen the filters.</p>
        </div>
      )}
      {jobs && jobs.length > 0 && (
        <>
          <p className="muted small" aria-live="polite">{total} job{total === 1 ? '' : 's'}</p>
          <ul className="item-list" aria-busy={loading}>
            {jobs.map((j) => {
              const domain = domainById.get(j.companyId);
              return (
                <li key={j.id} className="card item-card" data-testid="job-card">
                  <div className="item-head">
                    <h3>{j.title}</h3>
                    {j.fitScore !== null ? (
                      <span className={`score-pill tone-${scoreTone(j.fitScore)}`} data-testid="fit-score" aria-label={`Fit score ${j.fitScore} out of 100`}>{j.fitScore}</span>
                    ) : (
                      <span className="score-pill tone-none" data-testid="fit-score" aria-label="Not ranked yet">—</span>
                    )}
                  </div>
                  <p className="small">
                    <strong>{j.companyName}</strong>{' '}
                    {domain && <span className="badge badge-trust">✓ {domain}</span>} <span className="muted">· {j.location || 'Location not listed'}</span>
                  </p>
                  {j.matchReason && <p className="reason" data-testid="reason">{j.matchReason}</p>}
                  <div className="item-actions">
                    <StatusBadge status={j.applicationStatus} />
                    <a className="btn btn-primary btn-small" href={j.url} target="_blank" rel="noopener noreferrer">
                      Open Official Application ↗
                    </a>
                  </div>
                </li>
              );
            })}
          </ul>
        </>
      )}
    </section>
  );
}

import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { AddCompanyRequestSchema, AtsTypeSchema, type AtsType, type CompanyItem } from '@job-assistant/shared';
import { addCompany, listCompanies, removeCompany, scrapeCompany } from '../api/client';
import { errorMessage } from '../api/errors';
import { ErrorBanner, InfoBanner, Loading, formatDateTime } from '../components/Banners';

const ATS_TYPES = AtsTypeSchema.options;
/** Where the board slug appears in each vendor's public job URL. */
const SLUG_HINT: Partial<Record<AtsType, string>> = {
  GREENHOUSE: 'boards.greenhouse.io/<slug>',
  LEVER: 'jobs.lever.co/<slug>',
  ASHBY: 'jobs.ashbyhq.com/<slug>',
};
const SCRAPABLE = new Set<AtsType>(['GREENHOUSE', 'LEVER']);
const REFRESH_AFTER_SCRAPE_MS = 5000;

const DOMAIN_SHAPE = /^[^\s@/]+\.[^\s@/]+$/;

interface FormState {
  name: string;
  officialDomain: string;
  atsType: AtsType;
  atsBoardSlug: string;
  careersUrl: string;
}
const EMPTY: FormState = { name: '', officialDomain: '', atsType: 'GREENHOUSE', atsBoardSlug: '', careersUrl: '' };

/** Reduces what the user typed to a host for the shape check only (the API does the real normalisation). */
function hostOf(input: string): string {
  return input.trim().replace(/^[a-z]+:\/\//i, '').replace(/[/?#].*$/, '').replace(/^.*@/, '');
}

export function validateCompanyForm(f: FormState): Partial<Record<keyof FormState, string>> {
  const errors: Partial<Record<keyof FormState, string>> = {};
  if (!f.name.trim()) errors.name = 'Enter the company name.';
  if (!f.officialDomain.trim()) errors.officialDomain = 'Enter the official website domain, e.g. acme.com.';
  else if (!DOMAIN_SHAPE.test(hostOf(f.officialDomain))) errors.officialDomain = 'That does not look like a domain. Use something like acme.com.';
  if (SCRAPABLE.has(f.atsType) && !f.atsBoardSlug.trim()) errors.atsBoardSlug = `Enter the board slug (${SLUG_HINT[f.atsType]}).`;
  if (f.atsBoardSlug.trim()) {
    const parsed = AddCompanyRequestSchema.shape.atsBoardSlug.safeParse(f.atsBoardSlug);
    if (!parsed.success) errors.atsBoardSlug = 'Use only letters, digits, dot, dash and underscore.';
  }
  if (f.careersUrl.trim() && !/^https?:\/\/\S+$/i.test(f.careersUrl.trim())) errors.careersUrl = 'The careers URL must start with http:// or https://.';
  return errors;
}

export function CompaniesPage() {
  const [items, setItems] = useState<CompanyItem[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [form, setForm] = useState<FormState>(EMPTY);
  const [errors, setErrors] = useState<Partial<Record<keyof FormState, string>>>({});
  const [adding, setAdding] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [confirming, setConfirming] = useState<string | null>(null);
  const timer = useRef<number | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setItems((await listCompanies()).items);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
    return () => {
      if (timer.current !== null) window.clearTimeout(timer.current);
    };
  }, [load]);

  const set = <K extends keyof FormState>(key: K, value: FormState[K]) => setForm((f) => ({ ...f, [key]: value }));

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const found = validateCompanyForm(form);
    setErrors(found);
    if (Object.keys(found).length > 0) return;
    setAdding(true);
    setError(null);
    setNotice(null);
    try {
      const company = await addCompany({
        name: form.name.trim(),
        officialDomain: form.officialDomain.trim(),
        atsType: form.atsType,
        ...(form.atsBoardSlug.trim() ? { atsBoardSlug: form.atsBoardSlug.trim() } : {}),
        ...(form.careersUrl.trim() ? { careersUrl: form.careersUrl.trim() } : {}),
      });
      setForm(EMPTY);
      setNotice(`Added ${company.name} (${company.officialDomain}).`);
      await load();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setAdding(false);
    }
  };

  const scrape = async (c: CompanyItem) => {
    setBusy(c.id);
    setError(null);
    setNotice(null);
    try {
      const res = await scrapeCompany(c.id);
      setNotice(`${res.status === 'queued' ? 'Scrape queued' : 'A scrape is already queued'} for ${c.name}. The job count updates in a few seconds.`);
      if (timer.current !== null) window.clearTimeout(timer.current);
      timer.current = window.setTimeout(() => void load(), REFRESH_AFTER_SCRAPE_MS);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(null);
    }
  };

  const remove = async (c: CompanyItem) => {
    setBusy(c.id);
    setError(null);
    setNotice(null);
    try {
      await removeCompany(c.id);
      setConfirming(null);
      setNotice(`Removed ${c.name} from your target companies.`);
      await load();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(null);
    }
  };

  const hint = SLUG_HINT[form.atsType];
  const showSlug = form.atsType === 'GREENHOUSE' || form.atsType === 'LEVER' || form.atsType === 'ASHBY';

  return (
    <section className="page" aria-label="Target companies">
      <form className="card form-card" onSubmit={(e) => void submit(e)} noValidate aria-label="Add company">
        <h3>Add a target company</h3>
        <p className="muted small">The official domain is the trust anchor: job emails from this domain can be verified against the company&apos;s own careers board.</p>
        <div className="grid-2">
          <label className="field">
            Company name
            <input value={form.name} onChange={(e) => set('name', e.target.value)} aria-invalid={!!errors.name} maxLength={200} />
            {errors.name && <span className="field-error" role="alert">{errors.name}</span>}
          </label>
          <label className="field">
            Official domain
            <input value={form.officialDomain} onChange={(e) => set('officialDomain', e.target.value)} placeholder="acme.com" aria-invalid={!!errors.officialDomain} />
            {errors.officialDomain && <span className="field-error" role="alert">{errors.officialDomain}</span>}
          </label>
          <label className="field">
            Applicant tracking system
            <select value={form.atsType} onChange={(e) => set('atsType', e.target.value as AtsType)}>
              {ATS_TYPES.map((t) => (
                <option key={t} value={t}>{t}</option>
              ))}
            </select>
          </label>
          {showSlug && (
            <label className="field">
              Board slug
              <input value={form.atsBoardSlug} onChange={(e) => set('atsBoardSlug', e.target.value)} placeholder="acme" aria-invalid={!!errors.atsBoardSlug} aria-describedby="slug-hint" />
              <span id="slug-hint" className="muted small" data-testid="slug-hint">The part after the host, as in {hint}</span>
              {errors.atsBoardSlug && <span className="field-error" role="alert">{errors.atsBoardSlug}</span>}
            </label>
          )}
        </div>
        {!SCRAPABLE.has(form.atsType) && (
          <p className="muted small" data-testid="no-scrape">Jobs from {form.atsType} boards are not scraped yet. You can still track the company and its trusted domain.</p>
        )}
        <label className="field">
          Careers page (optional)
          <input value={form.careersUrl} onChange={(e) => set('careersUrl', e.target.value)} placeholder="https://acme.com/careers" aria-invalid={!!errors.careersUrl} />
          {errors.careersUrl && <span className="field-error" role="alert">{errors.careersUrl}</span>}
        </label>
        <div>
          <button type="submit" className="btn btn-primary" disabled={adding}>
            {adding ? 'Adding…' : 'Add company'}
          </button>
        </div>
      </form>

      <div aria-live="polite" className="stack">
        {notice && <InfoBanner>{notice}</InfoBanner>}
        {error && <ErrorBanner message={error} onRetry={() => void load()} />}
      </div>

      {loading && !items && <Loading text="Loading your companies…" />}
      {items && items.length === 0 && (
        <div className="card empty" data-testid="empty">
          <h3>No target companies yet</h3>
          <p className="muted">Add a company above and we will watch its official job board for you.</p>
        </div>
      )}
      {items && items.length > 0 && (
        <ul className="item-list" aria-busy={loading}>
          {items.map((c) => (
            <li key={c.id} className="card item-card" data-testid="company-row">
              <div className="item-head">
                <h3>{c.name}</h3>
                <span className="badge badge-trust" title="The official domain you registered for this company">✓ {c.officialDomain}</span>
              </div>
              <p className="muted small">
                <span className="pill">{c.atsType}</span>
                {c.atsBoardSlug && <> board <code>{c.atsBoardSlug}</code></>} · <strong>{c.activeJobCount}</strong> active job{c.activeJobCount === 1 ? '' : 's'} · last scraped {formatDateTime(c.lastScrapedAt)}
              </p>
              <div className="item-actions">
                <button type="button" className="btn btn-secondary btn-small" disabled={busy === c.id || !SCRAPABLE.has(c.atsType) || !c.atsBoardSlug} onClick={() => void scrape(c)} aria-label={`Scrape ${c.name} now`}>
                  Scrape Now
                </button>
                {confirming === c.id ? (
                  <>
                    <span className="small">Stop tracking {c.name}?</span>
                    <button type="button" className="btn btn-danger btn-small" disabled={busy === c.id} onClick={() => void remove(c)}>
                      Confirm remove
                    </button>
                    <button type="button" className="btn btn-secondary btn-small" onClick={() => setConfirming(null)}>
                      Cancel
                    </button>
                  </>
                ) : (
                  <button type="button" className="btn btn-secondary btn-small" onClick={() => setConfirming(c.id)} aria-label={`Remove ${c.name}`}>
                    Remove
                  </button>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

import { useCallback, useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { MAX_RESUME_VERSIONS, type ProfileResponse, type SavedAnswers } from '@job-assistant/shared';
import { MAX_RESUME_BYTES, createExtensionToken, deleteResume, getProfile, updateProfile, uploadResume } from '../api/client';
import { errorMessage } from '../api/errors';
import { ErrorBanner, InfoBanner, Loading, formatDate } from '../components/Banners';

/** Standard fields. Keys are snake_case because that is what the extension's form matcher normalises to. */
export const STANDARD_FIELDS: Array<{ key: string; label: string }> = [
  { key: 'full_name', label: 'Full name' },
  { key: 'phone', label: 'Phone' },
  { key: 'linkedin_url', label: 'LinkedIn URL' },
  { key: 'github_url', label: 'GitHub URL' },
  { key: 'portfolio_url', label: 'Portfolio URL' },
  { key: 'current_location', label: 'Current location' },
  { key: 'notice_period', label: 'Notice period' },
  { key: 'expected_ctc', label: 'Expected CTC' },
];
const STANDARD_KEYS = new Set(STANDARD_FIELDS.map((f) => f.key));
const MAX_ITEMS = 20;
const KEY_SHAPE = /^[A-Za-z0-9_][A-Za-z0-9_ .-]*$/;

interface QA {
  key: string;
  value: string;
}

export function checkResumeFile(file: File): string | null {
  if (!/\.pdf$/i.test(file.name) || (file.type && file.type !== 'application/pdf')) return 'Only PDF files are accepted. Choose a .pdf resume.';
  if (file.size > MAX_RESUME_BYTES) return 'That PDF is larger than 5 MB. Choose a smaller file.';
  if (file.size === 0) return 'That file is empty.';
  return null;
}

function TagEditor({ label, tags, onChange, placeholder }: { label: string; tags: string[]; onChange: (t: string[]) => void; placeholder: string }) {
  const [draft, setDraft] = useState('');
  const commit = (raw: string) => {
    const parts = raw.split(',').map((p) => p.trim()).filter(Boolean);
    if (parts.length === 0) return;
    const next = [...tags];
    for (const p of parts) {
      if (next.length >= MAX_ITEMS) break;
      if (!next.some((t) => t.toLowerCase() === p.toLowerCase())) next.push(p.slice(0, 100));
    }
    onChange(next);
    setDraft('');
  };
  const onKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter' || e.key === ',') {
      e.preventDefault();
      commit(draft);
    } else if (e.key === 'Backspace' && draft === '' && tags.length > 0) {
      onChange(tags.slice(0, -1));
    }
  };
  return (
    <div className="field">
      <label htmlFor={`tags-${label}`}>{label}</label>
      <div className="tags" role="list" aria-label={`${label} selected`}>
        {tags.map((t) => (
          <span key={t} className="tag" role="listitem">
            {t}
            <button type="button" aria-label={`Remove ${t}`} onClick={() => onChange(tags.filter((x) => x !== t))}>×</button>
          </span>
        ))}
      </div>
      <input id={`tags-${label}`} value={draft} placeholder={placeholder} onChange={(e) => setDraft(e.target.value)} onKeyDown={onKey} onBlur={() => commit(draft)} />
      <span className="muted small">Press Enter or comma to add. Up to {MAX_ITEMS}.</span>
    </div>
  );
}

function ExtensionCard() {
  const [token, setToken] = useState<{ token: string; expiresAt: string } | null>(null);
  const [revealed, setRevealed] = useState(false);
  const [copied, setCopied] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const generate = async () => {
    setBusy(true);
    setError(null);
    setCopied(false);
    setRevealed(false);
    try {
      const res = await createExtensionToken();
      setToken({ token: res.token, expiresAt: res.expiresAt });
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const copy = async () => {
    if (!token) return;
    try {
      await navigator.clipboard.writeText(token.token);
      setCopied(true);
      setError(null);
    } catch {
      setRevealed(true);
      setError('Could not access the clipboard. The token is now visible: select it and copy it manually.');
    }
  };

  return (
    <section className="card stack" aria-label="Connect Chrome Extension">
      <h3>Connect Chrome Extension</h3>
      <ol className="steps small">
        <li>Open <code>chrome://extensions</code>, turn on Developer mode, and choose <strong>Load unpacked</strong>.</li>
        <li>Select the <code>apps/extension/dist</code> folder (run <code>pnpm build</code> first).</li>
        <li>Open the extension, paste the token below, and press Connect.</li>
      </ol>
      <div>
        <button type="button" className="btn btn-primary" onClick={() => void generate()} disabled={busy}>
          {busy ? 'Generating…' : token ? 'Generate a new token' : 'Generate extension token'}
        </button>
      </div>
      {error && <ErrorBanner message={error} />}
      {token && (
        <div className="token-box" data-testid="token-box">
          <code className="token-value" data-testid="token-value" aria-label="Extension token">
            {revealed ? token.token : '•'.repeat(24)}
          </code>
          <div className="item-actions">
            <button type="button" className="btn btn-secondary btn-small" onClick={() => setRevealed((r) => !r)} aria-pressed={revealed}>
              {revealed ? 'Hide' : 'Show'}
            </button>
            <button type="button" className="btn btn-secondary btn-small" onClick={() => void copy()}>
              {copied ? 'Copied ✓' : 'Copy'}
            </button>
          </div>
          <p className="muted small">Shown once. It expires {new Date(token.expiresAt).toLocaleDateString()} and only works for the extension. Generate a new one if you lose it.</p>
        </div>
      )}
    </section>
  );
}

export function ProfilePage() {
  const [profile, setProfile] = useState<ProfileResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [roles, setRoles] = useState<string[]>([]);
  const [locations, setLocations] = useState<string[]>([]);
  const [standard, setStandard] = useState<Record<string, string>>({});
  const [custom, setCustom] = useState<QA[]>([]);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [resumeError, setResumeError] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
  const [label, setLabel] = useState('');
  const fileRef = useRef<HTMLInputElement>(null);

  const hydrate = (p: ProfileResponse) => {
    setProfile(p);
    setRoles(p.targetRoles);
    setLocations(p.locations);
    const std: Record<string, string> = {};
    const extra: QA[] = [];
    for (const [k, v] of Object.entries(p.savedAnswers)) {
      if (STANDARD_KEYS.has(k)) std[k] = v;
      else extra.push({ key: k, value: v });
    }
    setStandard(std);
    setCustom(extra);
  };

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      hydrate(await getProfile());
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const save = async () => {
    setSaveError(null);
    setNotice(null);
    const answers: SavedAnswers = {};
    for (const f of STANDARD_FIELDS) {
      const v = (standard[f.key] ?? '').trim();
      if (v) answers[f.key] = v;
    }
    const seen = new Set<string>(Object.keys(answers));
    for (const qa of custom) {
      const key = qa.key.trim();
      const value = qa.value.trim();
      if (!key && !value) continue;
      if (!key) return setSaveError('Every custom answer needs a question or label.');
      if (!KEY_SHAPE.test(key) || key.length > 64) return setSaveError(`"${key}" is not a valid label. Use letters, digits, spaces, dot, dash or underscore (max 64).`);
      if (seen.has(key)) return setSaveError(`"${key}" appears more than once.`);
      seen.add(key);
      if (value) answers[key] = value;
    }
    setSaving(true);
    try {
      hydrate(await updateProfile({ targetRoles: roles, locations, savedAnswers: answers }));
      setNotice('Profile saved.');
    } catch (err) {
      setSaveError(errorMessage(err));
    } finally {
      setSaving(false);
    }
  };

  const onFile = async (file: File | undefined) => {
    if (!file) return;
    setResumeError(null);
    setNotice(null);
    const problem = checkResumeFile(file);
    if (problem) {
      setResumeError(problem);
      if (fileRef.current) fileRef.current.value = '';
      return;
    }
    setUploading(true);
    try {
      await uploadResume(file, label.trim() || undefined);
      setLabel('');
      setNotice(`Uploaded ${file.name}.`);
      const fresh = await getProfile();
      setProfile(fresh);
    } catch (err) {
      setResumeError(errorMessage(err));
    } finally {
      setUploading(false);
      if (fileRef.current) fileRef.current.value = '';
    }
  };

  const removeResume = async (id: string, name: string) => {
    setResumeError(null);
    setNotice(null);
    try {
      await deleteResume(id);
      setNotice(`Deleted ${name}.`);
      setProfile(await getProfile());
    } catch (err) {
      setResumeError(errorMessage(err));
    }
  };

  if (loading && !profile) return <section className="page"><Loading text="Loading your profile…" /></section>;
  if (!profile) return <section className="page">{error && <ErrorBanner message={error} onRetry={() => void load()} />}</section>;

  const atLimit = profile.resumeVersions.length >= MAX_RESUME_VERSIONS;

  return (
    <section className="page" aria-label="Profile and extension">
      <div aria-live="polite" className="stack">
        {notice && <InfoBanner>{notice}</InfoBanner>}
        {error && <ErrorBanner message={error} onRetry={() => void load()} />}
      </div>

      <div className="card stack" aria-label="Job preferences">
        <h3>Job preferences</h3>
        <TagEditor label="Target roles" tags={roles} onChange={setRoles} placeholder="e.g. Backend Engineer" />
        <TagEditor label="Preferred locations" tags={locations} onChange={setLocations} placeholder="e.g. Bengaluru, Remote" />
      </div>

      <div className="card stack" aria-label="Saved answers">
        <h3>Saved answers</h3>
        <p className="muted small">The extension reuses these to prefill application forms. Nothing is submitted for you.</p>
        <div className="grid-2">
          {STANDARD_FIELDS.map((f) => (
            <label key={f.key} className="field">
              {f.label}
              <input value={standard[f.key] ?? ''} maxLength={4000} onChange={(e) => setStandard((s) => ({ ...s, [f.key]: e.target.value }))} />
            </label>
          ))}
        </div>
        <h4>Custom answers</h4>
        {custom.map((qa, i) => (
          <div key={i} className="qa-row">
            <input aria-label={`Custom question ${i + 1}`} placeholder="Question or label" value={qa.key} maxLength={64} onChange={(e) => setCustom((c) => c.map((x, j) => (j === i ? { ...x, key: e.target.value } : x)))} />
            <textarea aria-label={`Custom answer ${i + 1}`} placeholder="Your answer" rows={2} value={qa.value} maxLength={4000} onChange={(e) => setCustom((c) => c.map((x, j) => (j === i ? { ...x, value: e.target.value } : x)))} />
            <button type="button" className="btn btn-secondary btn-small" onClick={() => setCustom((c) => c.filter((_, j) => j !== i))} aria-label={`Remove custom answer ${i + 1}`}>Remove</button>
          </div>
        ))}
        <div>
          <button type="button" className="btn btn-secondary btn-small" disabled={custom.length + STANDARD_FIELDS.length >= 50} onClick={() => setCustom((c) => [...c, { key: '', value: '' }])}>
            + Add custom answer
          </button>
        </div>
        {saveError && <ErrorBanner message={saveError} />}
        <div>
          <button type="button" className="btn btn-primary" onClick={() => void save()} disabled={saving}>
            {saving ? 'Saving…' : 'Save profile'}
          </button>
        </div>
      </div>

      <div className="card stack" aria-label="Resume versions">
        <h3>Resume versions</h3>
        <p className="muted small">PDF only, up to 5 MB, {MAX_RESUME_VERSIONS} versions.</p>
        {profile.resumeVersions.length === 0 ? (
          <p className="muted" data-testid="no-resumes">No resumes uploaded yet.</p>
        ) : (
          <ul className="item-list">
            {profile.resumeVersions.map((r) => (
              <li key={r.id} className="resume-row" data-testid="resume-row">
                <div className="resume-name">
                  <strong>{r.filename}</strong>
                  <span className="muted small"> {r.label !== r.filename ? `${r.label} · ` : ''}uploaded {formatDate(r.uploadedAt)}</span>
                </div>
                <button type="button" className="btn btn-secondary btn-small" onClick={() => void removeResume(r.id, r.filename)} aria-label={`Delete ${r.filename}`}>
                  Delete
                </button>
              </li>
            ))}
          </ul>
        )}
        <label className="field">
          Label (optional)
          <input value={label} maxLength={100} onChange={(e) => setLabel(e.target.value)} placeholder="e.g. Backend focus" />
        </label>
        <label className="field">
          Upload a PDF resume
          <input ref={fileRef} type="file" accept="application/pdf,.pdf" disabled={uploading || atLimit} onChange={(e) => void onFile(e.target.files?.[0])} />
        </label>
        {atLimit && <p className="muted small">You have reached the limit. Delete a version to upload another.</p>}
        {uploading && <Loading text="Uploading…" />}
        {resumeError && <ErrorBanner message={resumeError} />}
      </div>

      <ExtensionCard />
    </section>
  );
}

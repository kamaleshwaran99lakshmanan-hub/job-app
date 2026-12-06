import { useCallback, useEffect, useRef, useState } from 'react';
import type { RiskReportResponse } from '@job-assistant/shared';
import { checkEmlFile, checkPastedEmail, getReport } from './api/client';
import { errorMessage } from './api/errors';
import { Header } from './components/Header';
import { InputPanel, type Submission } from './components/InputPanel';
import { ReportView } from './components/ReportView';
import { readReportParam, writeReportParam } from './lib/report-url';

type View =
  | { kind: 'idle' }
  | { kind: 'loading'; label: string }
  | { kind: 'report'; report: RiskReportResponse }
  | { kind: 'error'; message: string; origin: 'check' | 'load' };

const runSubmission = (s: Submission, force: boolean) =>
  s.type === 'eml' ? checkEmlFile(s.file, { force }) : checkPastedEmail(s.input, { force });

export function App() {
  const [view, setView] = useState<View>({ kind: 'idle' });
  const lastSubmission = useRef<Submission | null>(null);
  const requestId = useRef(0);
  const busy = view.kind === 'loading';

  const loadById = useCallback(async (id: string) => {
    const current = ++requestId.current;
    setView({ kind: 'loading', label: 'Loading saved report…' });
    try {
      const report = await getReport(id);
      if (current === requestId.current) setView({ kind: 'report', report });
    } catch (err) {
      if (current === requestId.current) {
        setView({ kind: 'error', origin: 'load', message: errorMessage(err) });
      }
    }
  }, []);

  const submit = useCallback(async (submission: Submission, force = false) => {
    const current = ++requestId.current;
    lastSubmission.current = submission;
    setView({ kind: 'loading', label: force ? 'Re-running a fresh check…' : 'Running checks…' });
    try {
      const report = await runSubmission(submission, force);
      if (current !== requestId.current) return;
      writeReportParam(report.emailId);
      setView({ kind: 'report', report });
    } catch (err) {
      if (current === requestId.current) {
        setView({ kind: 'error', origin: 'check', message: errorMessage(err) });
      }
    }
  }, []);

  const reset = useCallback(() => {
    requestId.current++;
    lastSubmission.current = null;
    writeReportParam(null);
    setView({ kind: 'idle' });
  }, []);

  // Deep link on first load, and back/forward navigation.
  useEffect(() => {
    const sync = () => {
      const id = readReportParam();
      if (id) void loadById(id);
      else setView({ kind: 'idle' });
    };
    sync();
    window.addEventListener('popstate', sync);
    return () => window.removeEventListener('popstate', sync);
  }, [loadById]);

  const rerun = lastSubmission.current ? () => void submit(lastSubmission.current as Submission, true) : undefined;

  return (
    <div className="shell">
      <Header />
      <main>
        <InputPanel busy={busy} onSubmit={(s) => void submit(s)} />
        <div aria-live="polite" aria-busy={busy}>
          {view.kind === 'loading' && (
            <div className="card loading" role="status">
              <span className="spinner" aria-hidden="true" /> {view.label}
            </div>
          )}
          {view.kind === 'error' && (
            <div className="banner banner-error" role="alert">
              <span>{view.message}</span>
              {view.origin === 'load' && (
                <button type="button" className="btn btn-secondary btn-small" onClick={reset}>
                  Start a new check
                </button>
              )}
            </div>
          )}
          {view.kind === 'report' && (
            <>
              <div className="report-actions">
                <button type="button" className="btn btn-ghost btn-small" onClick={reset}>
                  ← New check
                </button>
              </div>
              <ReportView report={view.report} onRerun={rerun} busy={busy} />
            </>
          )}
        </div>
      </main>
    </div>
  );
}

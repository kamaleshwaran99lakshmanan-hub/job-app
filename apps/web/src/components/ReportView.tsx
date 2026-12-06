import { useState } from 'react';
import type { DeterministicSignal, RiskReportResponse } from '@job-assistant/shared';

interface Props {
  report: RiskReportResponse;
  /** Present when a fresh re-run is possible (the original input is still in memory). */
  onRerun?: () => void;
  busy?: boolean;
}

export function ReportView({ report, onRerun, busy = false }: Props) {
  const triggered = report.signals
    .filter((s) => s.triggered && s.points > 0)
    .sort((a, b) => b.points - a.points || a.code.localeCompare(b.code));
  const inactive = report.signals.filter((s) => !triggered.includes(s));

  return (
    <article className="report" aria-label="Risk report">
      <ScoreHeader report={report} />
      {report.deduplicated && (
        <div className="banner banner-info" role="status">
          <span>Loaded existing report for this email.</span>
          {onRerun && (
            <button type="button" className="btn btn-secondary btn-small" onClick={onRerun} disabled={busy}>
              Re-run fresh check
            </button>
          )}
        </div>
      )}
      <div className={`callout callout-${report.band.toLowerCase()}`}>
        <h3>Recommended action</h3>
        <p>{report.recommendedAction}</p>
      </div>
      <section className="card">
        <h3>Summary</h3>
        <p>{report.summary}</p>
      </section>
      <MetadataCard report={report} />
      <SignalSection triggered={triggered} inactive={inactive} />
      <CheckerWarnings errors={report.checkerErrors} />
    </article>
  );
}

function ScoreHeader({ report }: { report: RiskReportResponse }) {
  return (
    <section className={`score-header band-${report.band.toLowerCase()}`}>
      <div className="score" aria-label={`Risk score ${report.score} out of 100`}>
        <span className="score-number" data-testid="score">
          {report.score}
        </span>
        <span className="score-max">/ 100</span>
      </div>
      <div className="score-meta">
        <span className={`badge band-badge band-${report.band.toLowerCase()}`} data-testid="band">
          {report.band}
        </span>
        <span className="pill" data-testid="source">
          {report.source}
        </span>
        {report.degradedMode && (
          <span className="pill pill-warn" data-testid="degraded">
            Degraded Mode
          </span>
        )}
        <span className="muted small">Checked {new Date(report.createdAt).toLocaleString()}</span>
      </div>
    </section>
  );
}

function CopyButton({ text, label }: { text: string; label: string }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    } catch {
      /* clipboard unavailable: the text is still selectable */
    }
  };
  return (
    <button type="button" className="btn btn-ghost btn-small" onClick={copy} aria-label={`Copy ${label}`}>
      {copied ? 'Copied' : 'Copy'}
    </button>
  );
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="meta-row">
      <dt>{label}</dt>
      <dd>{children}</dd>
    </div>
  );
}

function MetadataCard({ report }: { report: RiskReportResponse }) {
  const f = report.parsedFields;
  return (
    <section className="card" aria-label="Parsed metadata">
      <h3>Parsed email</h3>
      <dl className="meta">
        <Row label="Sender">{f.senderEmail ?? <span className="muted">unknown</span>}</Row>
        {f.replyToEmail && <Row label="Reply-To">{f.replyToEmail}</Row>}
        <Row label="Subject">{f.subject || <span className="muted">none</span>}</Row>
        <Row label="Claimed company">{f.claimedCompany ?? <span className="muted">not detected</span>}</Row>
        {f.roleTitle !== undefined && <Row label="Role">{f.roleTitle ?? <span className="muted">not detected</span>}</Row>}
        {f.compensation !== undefined && <Row label="Compensation">{f.compensation ?? <span className="muted">not detected</span>}</Row>}
        <Row label="Links">
          {f.urls.length === 0 ? (
            <span className="muted">none found</span>
          ) : (
            <>
              <p className="muted small">Shown as plain text on purpose. Copy a link to inspect it; do not open links from suspicious emails.</p>
              <ul className="links">
                {f.urls.map((url) => (
                  <li key={url}>
                    <code className="link-text">{url}</code>
                    <CopyButton text={url} label="link" />
                  </li>
                ))}
              </ul>
            </>
          )}
        </Row>
      </dl>
    </section>
  );
}

function SeverityPill({ signal }: { signal: DeterministicSignal }) {
  return (
    <span className={`pill sev sev-${signal.severity.toLowerCase()}`} title={`Weight ${signal.weight}`}>
      {signal.severity}
    </span>
  );
}

function SignalCard({ signal }: { signal: DeterministicSignal }) {
  return (
    <li className={`signal ${signal.triggered ? 'signal-on' : 'signal-off'}`} data-testid="signal" data-code={signal.code}>
      <div className="signal-head">
        <span className="signal-label">{signal.label}</span>
        <span className="signal-tags">
          <SeverityPill signal={signal} />
          <span className="muted small">weight {signal.weight}</span>
          {signal.triggered && signal.points > 0 && <span className="points">+{signal.points}</span>}
        </span>
      </div>
      {signal.evidence && <p className="evidence">{signal.evidence}</p>}
    </li>
  );
}

function SignalSection({ triggered, inactive }: { triggered: DeterministicSignal[]; inactive: DeterministicSignal[] }) {
  return (
    <section className="card" aria-label="Signals">
      <h3>
        Triggered signals <span className="count">{triggered.length}</span>
      </h3>
      {triggered.length === 0 ? (
        <p className="muted">No risk signals were triggered.</p>
      ) : (
        <ul className="signals" data-testid="triggered-signals">
          {triggered.map((s) => (
            <SignalCard key={s.code} signal={s} />
          ))}
        </ul>
      )}
      {inactive.length > 0 && (
        <details className="accordion" data-testid="inactive-checks">
          <summary>
            Passed / inactive checks <span className="count">{inactive.length}</span>
          </summary>
          <ul className="signals">
            {inactive.map((s) => (
              <SignalCard key={s.code} signal={s} />
            ))}
          </ul>
        </details>
      )}
    </section>
  );
}

const CHECKER_HELP: Record<string, string> = {
  'llm-extraction': 'AI extraction was unavailable, so scoring used the deterministic checks only.',
  'llm-summary': 'The AI summary was unavailable, so a template summary is shown.',
  rdap: 'Domain age lookup (RDAP) failed or timed out; the domain-age check could not run.',
  'header-auth': 'Header authentication checks could not run.',
  domain: 'Domain lookalike checks could not run.',
  'scam-rules': 'Text rule checks could not run.',
};

function CheckerWarnings({ errors }: { errors: RiskReportResponse['checkerErrors'] }) {
  if (errors.length === 0) return null;
  return (
    <details className="accordion muted-notice" data-testid="checker-warnings">
      <summary>
        Some checks degraded <span className="count">{errors.length}</span>
      </summary>
      <p className="small">The report above is still valid. These external checks could not complete:</p>
      <ul>
        {errors.map((e, i) => (
          <li key={`${e.checker}-${i}`}>
            <strong>{e.checker}</strong>: {CHECKER_HELP[e.checker] ?? 'This check did not complete.'}
            <div className="muted small">{e.message}</div>
          </li>
        ))}
      </ul>
    </details>
  );
}

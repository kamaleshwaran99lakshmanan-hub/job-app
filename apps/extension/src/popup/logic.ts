import { parseAtsJobUrl } from '@job-assistant/shared';
import type { PrefillReport } from '../shared/messages';

export const REVIEW_REMINDER = 'Review every field and click Submit yourself.';

export function isSupportedTab(url: string | undefined): boolean {
  return Boolean(url && /^https:\/\/(boards\.greenhouse\.io|job-boards\.greenhouse\.io|jobs\.lever\.co)\//.test(url));
}

/** Only application pages (not company listings) can be prefilled with a matched job; others still work for the form. */
export const isJobPage = (url: string | undefined): boolean => Boolean(url && parseAtsJobUrl(url));

const LABELS: Record<string, string> = {
  first_name: 'First name', last_name: 'Last name', full_name: 'Full name', email: 'Email', phone: 'Phone', linkedin: 'LinkedIn',
  github: 'GitHub', portfolio: 'Portfolio', location: 'Location', notice_period: 'Notice period', expected_ctc: 'Expected CTC', resume: 'Resume',
};

/** Human-readable lines for the popup, e.g. "Filled 5 fields: Email, Phone, …". */
export function describeReport(report: PrefillReport): string[] {
  const lines: string[] = [];
  const n = report.filled.length;
  lines.push(n === 0 ? 'No standard fields were filled.' : `Filled ${n} field${n === 1 ? '' : 's'}: ${report.filled.map((k) => LABELS[k] ?? k).join(', ')}.`);
  if (report.skipped.length > 0) lines.push(`Left ${report.skipped.length} already-filled field${report.skipped.length === 1 ? '' : 's'} alone: ${report.skipped.map((k) => LABELS[k] ?? k).join(', ')}.`);
  lines.push(report.resumeAttached ? 'Resume PDF attached.' : 'Resume not attached.');
  if (report.draftButtons > 0) lines.push(`Added ${report.draftButtons} "Draft Answer" button${report.draftButtons === 1 ? '' : 's'} next to open questions.`);
  lines.push(...report.warnings);
  return lines;
}

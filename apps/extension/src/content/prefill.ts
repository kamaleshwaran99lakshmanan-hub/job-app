import type { PrefillBundle, PrefillReport } from '../shared/messages';
import { setNativeValue, isTextInput } from './dom';
import { installDraftButtons, type DraftBridge } from './draft-buttons';
import { buildValues, classifyField } from './fields';
import { isCaptchaField, type AtsMapper } from './mapper';
import { attachResume } from './resume';

export type Bridge = DraftBridge;

/**
 * Fills what it can on the current application page and reports what it did.
 *
 * Safety contract (also enforced by tests): this code only sets text fields, one file input and adds
 * "Draft Answer" buttons. It never activates a submit control, never submits a form, never touches
 * password/one-time-code/CAPTCHA fields, and never overwrites text the user already typed.
 */
export function runPrefill(doc: Document, mapper: AtsMapper, bundle: PrefillBundle, bridge: Bridge): PrefillReport {
  const report: PrefillReport = { filled: [], skipped: [], resumeAttached: false, draftButtons: 0, jobTitle: null, warnings: [] };
  const form = mapper.findForm(doc);
  const ctxPage = mapper.jobContext(doc);
  report.jobTitle = bundle.prefill.job?.title ?? ctxPage.title;
  if (!form) {
    report.warnings.push('No application form was found on this page. Open the application form and try again.');
    return report;
  }

  const values = buildValues(bundle.prefill.profile);
  const seen = new Set<string>();
  for (const el of form.querySelectorAll('input')) {
    if (!isTextInput(el) || isCaptchaField(el) || el.disabled || el.readOnly) continue;
    const key = classifyField(el);
    if (!key || seen.has(key)) continue;
    const value = values[key];
    if (!value) continue;
    seen.add(key);
    if (el.value.trim() !== '') {
      report.skipped.push(key);
      continue;
    }
    setNativeValue(el, value);
    report.filled.push(key);
  }

  const fileInput = mapper.resumeInput(form);
  if (bundle.resume && fileInput && !fileInput.disabled) {
    report.resumeAttached = attachResume(fileInput, bundle.resume);
    if (!report.resumeAttached) report.warnings.push('The page did not accept the resume file. Attach it yourself.');
  } else if (bundle.resume && !fileInput) {
    report.warnings.push('No resume upload box was found. Attach your resume yourself.');
  } else if (!bundle.resume) {
    report.warnings.push(bundle.resumeError ? `Resume not attached: ${bundle.resumeError}` : 'No resume uploaded to your profile yet.');
  }

  const standard = new Set(Array.from(form.querySelectorAll('input')).filter((el) => classifyField(el) !== null));
  const questions = mapper.customQuestions(form).filter((el) => !standard.has(el as HTMLInputElement));
  report.draftButtons = installDraftButtons(questions, bridge, {
    ...(bundle.prefill.job ? { jobId: bundle.prefill.job.id } : {}),
    jobTitle: report.jobTitle,
    snippet: ctxPage.snippet,
  });
  return report;
}

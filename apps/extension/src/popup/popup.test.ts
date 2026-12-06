import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { describeReport, isJobPage, isSupportedTab, REVIEW_REMINDER } from './logic';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

describe('popup logic', () => {
  it('shows the prefill button only on Greenhouse and Lever pages', () => {
    expect(isSupportedTab('https://boards.greenhouse.io/acme/jobs/1')).toBe(true);
    expect(isSupportedTab('https://job-boards.greenhouse.io/acme/jobs/1')).toBe(true);
    expect(isSupportedTab('https://jobs.lever.co/acme/abc/apply')).toBe(true);
    for (const url of [undefined, '', 'https://example.com', 'http://boards.greenhouse.io/x', 'https://boards.greenhouse.io.evil.example/x']) expect(isSupportedTab(url)).toBe(false);
    expect(isJobPage('https://boards.greenhouse.io/acme/jobs/4001')).toBe(true);
    expect(isJobPage('https://boards.greenhouse.io/acme')).toBe(false);
  });

  it('describes the field-by-field fill count', () => {
    const lines = describeReport({ filled: ['email', 'first_name'], skipped: ['phone'], resumeAttached: true, draftButtons: 1, jobTitle: null, warnings: ['Heads up'] });
    expect(lines).toEqual([
      'Filled 2 fields: Email, First name.',
      'Left 1 already-filled field alone: Phone.',
      'Resume PDF attached.',
      'Added 1 "Draft Answer" button next to open questions.',
      'Heads up',
    ]);
    expect(describeReport({ filled: [], skipped: [], resumeAttached: false, draftButtons: 0, jobTitle: null, warnings: [] })).toEqual(['No standard fields were filled.', 'Resume not attached.']);
  });

  it('the popup page carries the review-and-submit-yourself reminder and the prefill button', () => {
    const html = readFileSync(path.join(root, 'popup.html'), 'utf8');
    expect(html).toContain(REVIEW_REMINDER);
    expect(html).toContain('Prefill Current Application');
    expect(html).toContain('placeholder="http://localhost:3001"');
  });
});

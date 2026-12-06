import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import type { DraftAnswerRequest, DraftAnswerResponse } from '@job-assistant/shared';
import { bytesToBase64 } from '../shared/base64';
import type { PrefillBundle } from '../shared/messages';
import { GREENHOUSE_HTML, GREENHOUSE_URL, LEVER_HTML, LEVER_URL } from '../test/fixtures';
import { DRAFT_BUTTON_ATTR } from './draft-buttons';
import { buildValues, classifyField } from './fields';
import { greenhouseMapper } from './greenhouse';
import { leverMapper } from './lever';
import { mapperFor } from './controller';
import { runPrefill } from './prefill';

const PDF = new TextEncoder().encode('%PDF-1.4\n% fake but PDF-shaped resume bytes\n%%EOF');

function bundle(over: Partial<PrefillBundle['prefill']['profile']> = {}, withResume = true): PrefillBundle {
  return {
    prefill: {
      job: { id: 'job_1', title: 'Backend Engineer', location: 'Bengaluru', url: GREENHOUSE_URL, companyId: 'c1', companyName: 'Acme', atsType: 'GREENHOUSE' },
      profile: {
        email: 'alice@example.com',
        savedAnswers: {
          first_name: 'Alice', last_name: 'Nair', phone: '+91 98765 43210', linkedin: 'https://linkedin.com/in/alice', github: 'https://github.com/alice',
          portfolio: 'https://alice.dev', location: 'Bengaluru, India', notice_period: '30 days', expected_ctc: '30 LPA',
        },
        resume: { versionId: 'v1', filename: 'alice.pdf', signedUrl: 'http://x/profile/resumes/v1/signed?a=b', expiresAt: new Date().toISOString() },
        ...over,
      },
    },
    resume: withResume ? { filename: 'alice.pdf', versionId: 'v1', base64: bytesToBase64(PDF) } : null,
  };
}

const bridge = (answer: DraftAnswerResponse = { answer: 'Drafted answer text.', source: 'LLM' }) => ({
  calls: [] as DraftAnswerRequest[],
  async draftAnswer(req: DraftAnswerRequest) {
    this.calls.push(req);
    return answer;
  },
});

const load = (html: string) => {
  document.body.innerHTML = html;
};
const val = (selector: string) => (document.querySelector(selector) as HTMLInputElement | HTMLTextAreaElement).value;

/** Records every click, submit and form.submit() so tests can prove none happened. */
function watchSubmission() {
  const clicks: Element[] = [];
  const submits: Event[] = [];
  document.addEventListener('click', (e) => clicks.push(e.target as Element), true);
  document.addEventListener('submit', (e) => submits.push(e), true);
  const submit = vi.spyOn(HTMLFormElement.prototype, 'submit').mockImplementation(() => undefined);
  const requestSubmit = vi.spyOn(HTMLFormElement.prototype, 'requestSubmit').mockImplementation(() => undefined);
  const click = vi.spyOn(HTMLElement.prototype, 'click');
  return { clicks, submits, submit, requestSubmit, click };
}

describe('URL routing', () => {
  it('picks the Greenhouse or Lever mapper by URL and ignores everything else', () => {
    expect(mapperFor(GREENHOUSE_URL)).toBe(greenhouseMapper);
    expect(mapperFor('https://job-boards.greenhouse.io/acme/jobs/4001')).toBe(greenhouseMapper);
    expect(mapperFor(LEVER_URL)).toBe(leverMapper);
    for (const url of ['https://example.com/', 'http://boards.greenhouse.io/acme/jobs/1', 'https://boards.greenhouse.io.evil.example/x', 'https://evil.example/jobs.lever.co/']) {
      expect(mapperFor(url)).toBeNull();
    }
  });
});

describe('Greenhouse form', () => {
  it('fills standard fields from the profile with input + change events, and reports field names only', () => {
    load(GREENHOUSE_HTML);
    const events: string[] = [];
    document.addEventListener('input', (e) => events.push(`input:${(e.target as Element).id}`));
    document.addEventListener('change', (e) => events.push(`change:${(e.target as Element).id}`));

    const report = runPrefill(document, greenhouseMapper, bundle(), bridge());

    expect(val('#first_name')).toBe('Alice');
    expect(val('#last_name')).toBe('Nair');
    expect(val('#email')).toBe('alice@example.com');
    expect(val('#phone')).toBe('+91 98765 43210');
    expect(val('#job_application_location')).toBe('Bengaluru, India');
    expect(val('#question_1001')).toBe('https://linkedin.com/in/alice');
    expect(val('#question_1002')).toBe('https://github.com/alice');
    expect(val('#question_1003')).toBe('https://alice.dev');
    expect(val('#question_1004')).toBe('30 days');
    expect(val('#question_1005')).toBe('30 LPA');
    expect(report.filled.sort()).toEqual(['email', 'expected_ctc', 'first_name', 'github', 'last_name', 'linkedin', 'location', 'notice_period', 'phone', 'portfolio']);
    expect(JSON.stringify(report)).not.toContain('alice@example.com');
    for (const id of ['first_name', 'email', 'question_1005']) {
      expect(events).toContain(`input:${id}`);
      expect(events).toContain(`change:${id}`);
    }
  });

  it('goes through the native value setter, so React-style value tracking sees the change', () => {
    load(GREENHOUSE_HTML);
    const proto = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!;
    const setter = vi.fn(function (this: HTMLInputElement, v: string) { proto.set!.call(this, v); });
    Object.defineProperty(HTMLInputElement.prototype, 'value', { ...proto, set: setter, configurable: true });
    try {
      runPrefill(document, greenhouseMapper, bundle(), bridge());
      expect(setter).toHaveBeenCalledWith('Alice');
    } finally {
      Object.defineProperty(HTMLInputElement.prototype, 'value', proto);
    }
  });

  it('attaches the resume PDF as a real File through DataTransfer', async () => {
    load(GREENHOUSE_HTML);
    const input = document.querySelector<HTMLInputElement>('#resume')!;
    const changed = vi.fn();
    input.addEventListener('change', changed);

    const report = runPrefill(document, greenhouseMapper, bundle(), bridge());

    expect(report.resumeAttached).toBe(true);
    expect(input.files).toHaveLength(1);
    const file = input.files![0]!;
    expect(file).toBeInstanceOf(File);
    expect(file.name).toBe('alice.pdf');
    expect(file.type).toBe('application/pdf');
    expect(file.size).toBe(PDF.length);
    const read = await new Promise<ArrayBuffer>((resolve) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result as ArrayBuffer);
      reader.readAsArrayBuffer(file);
    });
    expect(Array.from(new Uint8Array(read))).toEqual(Array.from(PDF));
    expect(changed).toHaveBeenCalledTimes(1);
  });

  it('adds "Draft Answer" buttons next to empty custom questions only', () => {
    load(GREENHOUSE_HTML);
    const report = runPrefill(document, greenhouseMapper, bundle(), bridge());
    const buttons = [...document.querySelectorAll<HTMLButtonElement>(`[${DRAFT_BUTTON_ATTR}] button`)];
    expect(report.draftButtons).toBe(1);
    expect(buttons).toHaveLength(1);
    expect(buttons[0]!.textContent).toBe('Draft Answer');
    expect(buttons[0]!.type).toBe('button'); // a default button inside a form would submit it
    expect(document.querySelector('#question_2001')!.nextElementSibling?.hasAttribute(DRAFT_BUTTON_ATTR)).toBe(true);
    expect(document.querySelector('#question_2002')!.nextElementSibling?.hasAttribute(DRAFT_BUTTON_ATTR) ?? false).toBe(false); // already has text
    expect(document.querySelector('#g-recaptcha-response')!.nextElementSibling).toBeNull(); // CAPTCHA box
  });

  it('a second run does not duplicate buttons or overwrite what the user typed', () => {
    load(GREENHOUSE_HTML);
    runPrefill(document, greenhouseMapper, bundle(), bridge());
    (document.querySelector('#first_name') as HTMLInputElement).value = 'Typed by user';
    const again = runPrefill(document, greenhouseMapper, bundle(), bridge());
    expect(val('#first_name')).toBe('Typed by user');
    expect(again.skipped).toContain('first_name');
    expect(again.draftButtons).toBe(0);
    expect(document.querySelectorAll(`[${DRAFT_BUTTON_ATTR}]`)).toHaveLength(1);
  });

  it('clicking Draft Answer asks the background for a draft and fills only that box, for review', async () => {
    load(GREENHOUSE_HTML);
    const b = bridge({ answer: 'I love robots and TypeScript.', source: 'LLM' });
    runPrefill(document, greenhouseMapper, bundle(), b);
    const watch = watchSubmission();
    const draftButton = document.querySelector<HTMLButtonElement>(`[${DRAFT_BUTTON_ATTR}] button`)!;
    draftButton.click();
    await vi.waitFor(() => expect(val('#question_2001')).toBe('I love robots and TypeScript.'));
    expect(b.calls).toEqual([{ questionText: 'Why do you want to work at Acme?', jobId: 'job_1', jobTitle: 'Backend Engineer', jobDescriptionSnippet: expect.stringContaining('robot fleet') }]);
    expect(document.querySelector('[data-ja-draft] span')!.textContent).toMatch(/Review/);
    expect(watch.clicks).toEqual([draftButton]); // the only click was the user's, on our own button
    expect(watch.submit).not.toHaveBeenCalled();
    expect(watch.submits).toHaveLength(0);
  });

  it('does not overwrite an answer typed before the draft arrived, and surfaces errors', async () => {
    load(GREENHOUSE_HTML);
    const failing = { draftAnswer: vi.fn().mockRejectedValue(new Error('Could not reach the API.')) };
    runPrefill(document, greenhouseMapper, bundle(), failing);
    document.querySelector<HTMLButtonElement>(`[${DRAFT_BUTTON_ATTR}] button`)!.click();
    await vi.waitFor(() => expect(document.querySelector('[data-ja-draft] span')!.textContent).toBe('Could not reach the API.'));
    expect(val('#question_2001')).toBe('');
  });

  it('never touches password, one-time-code or CAPTCHA fields', () => {
    load(GREENHOUSE_HTML);
    runPrefill(document, greenhouseMapper, bundle(), bridge());
    expect(val('#account_password')).toBe('');
    expect(val('#otp')).toBe('');
    expect(val('#g-recaptcha-response')).toBe('');
    expect(classifyField(document.querySelector('#otp')!)).toBeNull();
    expect(classifyField(document.querySelector('#account_password')!)).toBeNull();
  });

  it('NEVER clicks a submit control or submits the form', () => {
    load(GREENHOUSE_HTML);
    const watch = watchSubmission();
    runPrefill(document, greenhouseMapper, bundle(), bridge());
    expect(watch.clicks).toEqual([]);
    expect(watch.click).not.toHaveBeenCalled();
    expect(watch.submit).not.toHaveBeenCalled();
    expect(watch.requestSubmit).not.toHaveBeenCalled();
    expect(watch.submits).toEqual([]);
  });

  it('works without a resume (warns) and on a page with no form (no changes)', () => {
    load(GREENHOUSE_HTML);
    const noResume = runPrefill(document, greenhouseMapper, bundle({}, false), bridge());
    expect(noResume.resumeAttached).toBe(false);
    expect(noResume.warnings.join(' ')).toMatch(/resume/i);
    expect(noResume.filled.length).toBeGreaterThan(5);

    load('<div><h1>Open roles</h1><a href="/jobs/1">Backend Engineer</a></div>');
    const none = runPrefill(document, greenhouseMapper, bundle(), bridge());
    expect(none).toMatchObject({ filled: [], resumeAttached: false, draftButtons: 0 });
    expect(none.warnings[0]).toMatch(/No application form/);
  });
});

describe('Lever form', () => {
  it('fills standard fields (full name, email, phone, URLs, location, notice period, CTC)', () => {
    load(LEVER_HTML);
    const report = runPrefill(document, leverMapper, bundle(), bridge());
    expect(val('input[name="name"]')).toBe('Alice Nair');
    expect(val('input[name="email"]')).toBe('alice@example.com');
    expect(val('input[name="phone"]')).toBe('+91 98765 43210');
    expect(val('input[name="location"]')).toBe('Bengaluru, India');
    expect(val('input[name="urls[LinkedIn]"]')).toBe('https://linkedin.com/in/alice');
    expect(val('input[name="urls[GitHub]"]')).toBe('https://github.com/alice');
    expect(val('input[name="urls[Portfolio]"]')).toBe('https://alice.dev');
    expect(val('input[name="cards[7c1e][field0]"]')).toBe('30 days');
    expect(val('input[name="cards[7c1e][field1]"]')).toBe('30 LPA');
    expect(val('input[name="org"]')).toBe(''); // current company is not a profile field
    expect(report.filled).toContain('full_name');
  });

  it('attaches the PDF to #resume-upload-input', () => {
    load(LEVER_HTML);
    const report = runPrefill(document, leverMapper, bundle(), bridge());
    const input = document.querySelector<HTMLInputElement>('#resume-upload-input')!;
    expect(report.resumeAttached).toBe(true);
    expect(input.files).toHaveLength(1);
    expect(input.files![0]).toMatchObject({ name: 'alice.pdf', type: 'application/pdf', size: PDF.length });
  });

  it('adds Draft Answer buttons to open custom questions and comments, but not CAPTCHA boxes', () => {
    load(LEVER_HTML);
    const report = runPrefill(document, leverMapper, bundle(), bridge());
    expect(report.draftButtons).toBe(2);
    expect(document.querySelector('textarea[name="cards[7c1e][field2]"]')!.nextElementSibling?.hasAttribute(DRAFT_BUTTON_ATTR)).toBe(true);
    expect(document.querySelector('textarea[name="comments"]')!.nextElementSibling?.hasAttribute(DRAFT_BUTTON_ATTR)).toBe(true);
    expect(document.querySelector('textarea[name="h-captcha-response"]')!.nextElementSibling).toBeNull();
    for (const b of document.querySelectorAll<HTMLButtonElement>(`[${DRAFT_BUTTON_ATTR}] button`)) expect(b.type).toBe('button');
  });

  it('uses the question label as the draft prompt', async () => {
    load(LEVER_HTML);
    const b = bridge();
    runPrefill(document, leverMapper, bundle(), b);
    document.querySelector('textarea[name="cards[7c1e][field2]"]')!.nextElementSibling!.querySelector('button')!.click();
    await vi.waitFor(() => expect(b.calls).toHaveLength(1));
    expect(b.calls[0]!.questionText).toBe('What draws you to this role?');
  });

  it('NEVER clicks the submit button or submits the form', () => {
    load(LEVER_HTML);
    const watch = watchSubmission();
    runPrefill(document, leverMapper, bundle(), bridge());
    expect(watch.clicks).toEqual([]);
    expect(watch.click).not.toHaveBeenCalled();
    expect(watch.submit).not.toHaveBeenCalled();
    expect(watch.requestSubmit).not.toHaveBeenCalled();
    expect(watch.submits).toEqual([]);
    expect(val('textarea[name="h-captcha-response"]')).toBe('');
  });
});

describe('field classification and values', () => {
  const input = (attrs: string) => {
    document.body.innerHTML = `<input ${attrs}>`;
    return document.querySelector('input')!;
  };
  it.each([
    ['name="fname" type="text"', 'first_name'],
    ['name="surname"', 'last_name'],
    ['autocomplete="email"', 'email'],
    ['type="email" name="x"', 'email'],
    ['type="tel" name="x"', 'phone'],
    ['placeholder="Mobile number"', 'phone'],
    ['name="portfolio"', 'portfolio'],
    ['aria-label="Expected salary"', 'expected_ctc'],
  ])('%s -> %s', (attrs, key) => expect(classifyField(input(attrs))).toBe(key));

  it.each(['type="password" name="email"', 'name="otp"', 'name="captcha"', 'placeholder="Verification code"', 'type="file" name="resume"', 'type="checkbox" name="email"', 'type="hidden" name="email"'])(
    'never classifies %s',
    (attrs) => expect(classifyField(input(attrs))).toBeNull(),
  );

  it('derives names from a saved full name and omits fields it has no value for', () => {
    const v = buildValues({ email: 'a@b.co', savedAnswers: { 'Full Name': 'Priya Rao Nair', 'Notice Period': '60 days' }, resume: null });
    expect(v).toEqual({ email: 'a@b.co', first_name: 'Priya', last_name: 'Rao Nair', full_name: 'Priya Rao Nair', notice_period: '60 days' });
  });
});

describe('safety invariant (static)', () => {
  const dir = path.dirname(fileURLToPath(import.meta.url));
  const srcRoot = path.resolve(dir, '..');
  const files = (d: string): string[] =>
    readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(path.join(d, e.name)) : [path.join(d, e.name)]));
  const sources = files(srcRoot).filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts') && !f.includes(`${path.sep}test${path.sep}`));

  it('the extension source never clicks, submits, or synthesises pointer/keyboard events', () => {
    expect(sources.length).toBeGreaterThan(10);
    const forbidden = /\.click\s*\(|\.submit\s*\(|requestSubmit|new\s+(Mouse|Pointer|Keyboard|Touch)Event|\.press\s*\(|execCommand/;
    for (const file of sources) expect(readFileSync(file, 'utf8'), path.relative(srcRoot, file)).not.toMatch(forbidden);
  });

  it('content scripts only ever fill text fields, never password/OTP: the guard list covers them', () => {
    const fields = readFileSync(path.join(srcRoot, 'content/fields.ts'), 'utf8');
    for (const word of ['password', 'otp', 'captcha']) expect(fields).toContain(word);
  });
});

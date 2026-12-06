import type { TextField } from './dom';

/** What differs between ATS vendors: where the form is, where the resume goes, which boxes are custom questions. */
export interface AtsMapper {
  readonly name: 'GREENHOUSE' | 'LEVER';
  matchesUrl(url: string): boolean;
  /** The application form (or the closest container); null when the page has none (e.g. a listing). */
  findForm(doc: Document): HTMLElement | null;
  resumeInput(form: HTMLElement): HTMLInputElement | null;
  /** Free-text questions the user has to answer themselves (or ask for a draft). */
  customQuestions(form: HTMLElement): TextField[];
  /** Page text for the draft prompt. */
  jobContext(doc: Document): { title: string | null; snippet: string };
}

/** Boxes that belong to CAPTCHA widgets: never filled, never given a draft button. */
export const CAPTCHA_FIELD = /captcha|g-recaptcha-response|h-captcha-response|cf-turnstile/i;

export function isCaptchaField(el: Element): boolean {
  return CAPTCHA_FIELD.test(`${el.getAttribute('name') ?? ''} ${el.id} ${el.className}`) || el.closest('.g-recaptcha, .h-captcha, .cf-turnstile, [data-sitekey]') !== null;
}

export function visibleText(el: Element | null, max: number): string {
  return (el?.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
}

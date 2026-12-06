import { isTextInput, type TextField } from './dom';
import { isCaptchaField, visibleText, type AtsMapper } from './mapper';

export const leverMapper: AtsMapper = {
  name: 'LEVER',
  matchesUrl: (url) => /^https:\/\/jobs\.lever\.co\//.test(url),

  findForm: (doc) => doc.querySelector<HTMLElement>('form#application-form, #application-form, .application-form form, form[action*="apply"]'),

  resumeInput(form) {
    return (
      form.querySelector<HTMLInputElement>('input[type="file"]#resume-upload-input') ??
      form.querySelector<HTMLInputElement>('input[type="file"][name="resume"], .application-field input[type="file"][name*="resume" i]')
    );
  },

  customQuestions(form) {
    const found: TextField[] = [];
    // Lever's custom questions are "cards[<id>][field<n>]" boxes; the comments box is name="comments".
    for (const el of form.querySelectorAll<HTMLTextAreaElement | HTMLInputElement>('textarea, input[name^="cards["]')) {
      if (isCaptchaField(el)) continue;
      if (el instanceof HTMLTextAreaElement || isTextInput(el)) found.push(el);
    }
    return found;
  },

  jobContext: (doc) => ({
    title: visibleText(doc.querySelector('.posting-headline h2, h2'), 200) || null,
    snippet: visibleText(doc.querySelector('.section-wrapper.page-full-width, .content, [data-qa="job-description"]'), 1500),
  }),
};

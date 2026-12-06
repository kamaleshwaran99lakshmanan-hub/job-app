import { isTextInput, type TextField } from './dom';
import { isCaptchaField, visibleText, type AtsMapper } from './mapper';

export const greenhouseMapper: AtsMapper = {
  name: 'GREENHOUSE',
  matchesUrl: (url) => /^https:\/\/(boards|job-boards)\.greenhouse\.io\//.test(url),

  findForm: (doc) => doc.querySelector<HTMLElement>('#application_form, #application-form, form[action*="applications"], form#application'),

  resumeInput(form) {
    return (
      form.querySelector<HTMLInputElement>('input[type="file"]#resume') ??
      form.querySelector<HTMLInputElement>('[data-field="resume"] input[type="file"], #resume_fieldset input[type="file"], .file-upload input[type="file"][id*="resume" i], input[type="file"][name*="resume" i]')
    );
  },

  customQuestions(form) {
    const found: TextField[] = [];
    for (const el of form.querySelectorAll<HTMLTextAreaElement | HTMLInputElement>('textarea, input[id^="question_"], input[name^="job_application[answers_attributes]"]')) {
      if (isCaptchaField(el)) continue;
      if (el instanceof HTMLTextAreaElement || isTextInput(el)) found.push(el);
    }
    return found;
  },

  jobContext: (doc) => ({
    title: visibleText(doc.querySelector('.app-title, h1.section-header, h1'), 200) || null,
    snippet: visibleText(doc.querySelector('#content, .job__description, #main'), 1500),
  }),
};

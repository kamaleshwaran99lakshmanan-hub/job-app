import type { DraftAnswerRequest, DraftAnswerResponse } from '@job-assistant/shared';
import { labelTextFor, setNativeValue, type TextField } from './dom';

export const DRAFT_BUTTON_ATTR = 'data-ja-draft';

export interface DraftBridge {
  draftAnswer(req: DraftAnswerRequest): Promise<DraftAnswerResponse>;
}

export interface DraftContext {
  jobId?: string;
  jobTitle?: string | null;
  snippet?: string;
}

const NOTE: Record<DraftAnswerResponse['source'], string> = {
  LLM: 'Draft inserted. Review and edit it before you submit.',
  SAVED_ANSWER: 'Your saved answer was inserted. Review it.',
  PLACEHOLDER: 'The draft assistant is offline; a placeholder was inserted. Write your answer.',
};

/**
 * Adds a small "Draft Answer" button after each empty free-text question. The button is type="button"
 * (a plain button inside a form would submit it) and only ever fills its own field after the user clicks it.
 */
export function installDraftButtons(fields: TextField[], bridge: DraftBridge, ctx: DraftContext): number {
  let added = 0;
  for (const field of fields) {
    if (field.value.trim() !== '' || field.hasAttribute(DRAFT_BUTTON_ATTR) || field.nextElementSibling?.hasAttribute(DRAFT_BUTTON_ATTR)) continue;
    const question = labelTextFor(field);
    if (question.length < 3) continue;

    const wrap = field.ownerDocument.createElement('span');
    wrap.setAttribute(DRAFT_BUTTON_ATTR, '1');
    wrap.style.cssText = 'display:inline-flex;gap:6px;align-items:center;margin:4px 0;font:12px system-ui,sans-serif;';
    const button = field.ownerDocument.createElement('button');
    button.type = 'button';
    button.textContent = 'Draft Answer';
    button.style.cssText = 'padding:2px 8px;border:1px solid #9aa5b1;border-radius:4px;background:#f5f7fa;color:#334e68;font-size:12px;cursor:pointer;opacity:.85;';
    const note = field.ownerDocument.createElement('span');
    note.style.cssText = 'color:#52606d;';
    note.setAttribute('aria-live', 'polite');
    wrap.append(button, note);
    field.insertAdjacentElement('afterend', wrap);

    button.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      void run(field, question, button, note, bridge, ctx);
    });
    added++;
  }
  return added;
}

async function run(field: TextField, question: string, button: HTMLButtonElement, note: HTMLElement, bridge: DraftBridge, ctx: DraftContext): Promise<void> {
  if (field.value.trim() !== '') {
    note.textContent = 'This box already has text. Clear it first if you want a draft.';
    return;
  }
  button.disabled = true;
  note.textContent = 'Drafting…';
  try {
    const result = await bridge.draftAnswer({
      questionText: question.slice(0, 1000),
      ...(ctx.jobId ? { jobId: ctx.jobId } : {}),
      ...(ctx.jobTitle ? { jobTitle: ctx.jobTitle } : {}),
      ...(ctx.snippet ? { jobDescriptionSnippet: ctx.snippet } : {}),
    });
    if (field.value.trim() === '') setNativeValue(field, result.answer);
    note.textContent = NOTE[result.source];
  } catch (err) {
    note.textContent = err instanceof Error ? err.message : 'Could not draft an answer.';
  } finally {
    button.disabled = false;
  }
}

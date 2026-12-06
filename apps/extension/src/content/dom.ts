/** Small DOM helpers shared by the mappers. Nothing here activates buttons or submits forms. */

const TEXT_INPUT_TYPES = new Set(['', 'text', 'email', 'tel', 'url', 'number', 'search']);

export type TextField = HTMLInputElement | HTMLTextAreaElement;

export function isTextInput(el: Element): el is HTMLInputElement {
  return el instanceof HTMLInputElement && TEXT_INPUT_TYPES.has((el.getAttribute('type') ?? '').toLowerCase());
}

/**
 * Sets a value the way a user's typing would: through the element's native setter (so React/Vue value
 * tracking sees the change), then `input` and `change` events that bubble.
 */
export function setNativeValue(el: TextField, value: string): void {
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
  if (setter) setter.call(el, value);
  else el.value = value;
  el.dispatchEvent(new Event('input', { bubbles: true }));
  el.dispatchEvent(new Event('change', { bubbles: true }));
}

const clean = (s: string | null | undefined): string => (s ?? '').replace(/\s+/g, ' ').replace(/[*✱]/g, '').replace(/\(required\)/gi, '').trim();

/** The human label of a field: <label for>, a wrapping <label>, aria-labelledby, aria-label, then placeholder. */
export function labelTextFor(el: Element): string {
  const doc = el.ownerDocument;
  const parts: string[] = [];
  if (el.id) for (const l of doc.querySelectorAll('label[for]')) if (l.getAttribute('for') === el.id) parts.push(clean(l.textContent));
  const wrapping = el.closest('label');
  if (wrapping) parts.push(clean(wrapping.textContent));
  const labelledBy = el.getAttribute('aria-labelledby');
  if (labelledBy) for (const id of labelledBy.split(/\s+/)) parts.push(clean(doc.getElementById(id)?.textContent));
  parts.push(clean(el.getAttribute('aria-label')));
  if (parts.every((p) => !p)) {
    // Lever and Greenhouse wrap each question in a container that holds its label text.
    const container = el.closest('.application-question, .field, .application-field, li');
    const label = container?.querySelector('.application-label, label, .label');
    parts.push(clean(label?.textContent));
  }
  parts.push(clean(el.getAttribute('placeholder')));
  return parts.find((p) => p.length > 0) ?? '';
}

/** Everything that identifies a field, lowercased, for pattern matching. */
export function describe(el: Element): string {
  return [el.getAttribute('autocomplete'), el.getAttribute('name'), el.id, el.getAttribute('aria-label'), el.getAttribute('placeholder'), labelTextFor(el)]
    .filter(Boolean)
    .join(' | ')
    .toLowerCase();
}

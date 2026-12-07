import { base64ToBytes } from '../shared/base64';

/**
 * Puts the PDF into a file input the way choosing it in the file dialog would: build a File, wrap it in a
 * DataTransfer, assign `input.files` and fire `change`. Returns false if the page would not take it.
 */
export function attachResume(input: HTMLInputElement, resume: { filename: string; base64: string }): boolean {
  const bytes = base64ToBytes(resume.base64);
  const file = new File([bytes as BlobPart], resume.filename, { type: 'application/pdf' });
  const dt = new DataTransfer();
  dt.items.add(file);
  try {
    input.files = dt.files;
  } catch {
    /* handled below */
  }
  if (!(input.files?.length === 1 && input.files[0]?.name === file.name)) {
    // Some environments refuse a DataTransfer FileList; shadow the property so the page still reads our file.
    try {
      Object.defineProperty(input, 'files', { value: dt.files, configurable: true });
    } catch {
      return false;
    }
  }
  input.dispatchEvent(new Event('input', { bubbles: true }));
  input.dispatchEvent(new Event('change', { bubbles: true }));
  return input.files?.length === 1 && input.files[0]?.name === file.name;
}

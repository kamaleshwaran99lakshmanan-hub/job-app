import { extractText, getDocumentProxy } from 'unpdf';

const EXTRACT_TIMEOUT_MS = 8000;
/** Enough text for matching; the rest of a long CV adds cost, not signal. */
export const MAX_EXTRACTED_CHARS = 8000;

/** The first five bytes of every PDF. Checked on the bytes, never on the filename or Content-Type. */
export function hasPdfMagic(buffer: Buffer): boolean {
  return buffer.length >= 5 && buffer.subarray(0, 5).toString('latin1') === '%PDF-';
}

/**
 * Plain text of a PDF. Never throws: scanned, encrypted, corrupt or very slow files give an empty
 * string so the upload still succeeds and matching falls back to the target roles.
 */
export async function extractPdfText(buffer: Buffer): Promise<string> {
  let timer: NodeJS.Timeout | undefined;
  try {
    const work = (async () => {
      const doc = await getDocumentProxy(new Uint8Array(buffer), { verbosity: 0 });
      try {
        const { text } = await extractText(doc, { mergePages: true });
        return text;
      } finally {
        // Not every pdf.js build exposes destroy(); cleanup must never turn a good extraction into a failure.
        await Promise.resolve((doc as { destroy?: () => unknown }).destroy?.()).catch(() => undefined);
      }
    })();
    work.catch(() => undefined);
    const timeout = new Promise<string>((resolve) => {
      timer = setTimeout(() => resolve(''), EXTRACT_TIMEOUT_MS);
    });
    const text = await Promise.race([work, timeout]);
    return text.replace(/\s+/g, ' ').trim().slice(0, MAX_EXTRACTED_CHARS);
  } catch {
    return '';
  } finally {
    clearTimeout(timer);
  }
}

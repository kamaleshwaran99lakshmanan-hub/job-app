import { MAX_EML_BYTES } from '../api/client';

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/** Returns an error message, or null when the file may be uploaded. */
export function validateEmlFile(file: { name: string; size: number }): string | null {
  if (!/\.eml$/i.test(file.name)) return 'Only .eml files are supported.';
  if (file.size === 0) return 'The file is empty.';
  if (file.size > MAX_EML_BYTES) {
    return `This file is ${formatBytes(file.size)}; the limit is ${formatBytes(MAX_EML_BYTES)}.`;
  }
  return null;
}

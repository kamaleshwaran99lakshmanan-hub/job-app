import { describe, expect, it } from 'vitest';
import { formatBytes, validateEmlFile } from './files';

const MB = 1024 * 1024;

describe('validateEmlFile', () => {
  it('accepts an .eml under 5 MB (inclusive of exactly 5 MB)', () => {
    expect(validateEmlFile({ name: 'ok.eml', size: 1234 })).toBeNull();
    expect(validateEmlFile({ name: 'ok.EML', size: 5 * MB })).toBeNull();
  });
  it('rejects files over 5 MB before any upload', () => {
    expect(validateEmlFile({ name: 'big.eml', size: 5 * MB + 1 })).toMatch(/limit is 5\.0 MB/);
  });
  it('rejects other extensions and empty files', () => {
    expect(validateEmlFile({ name: 'doc.pdf', size: 10 })).toMatch(/\.eml/);
    expect(validateEmlFile({ name: 'a.eml', size: 0 })).toMatch(/empty/);
  });
  it('formats sizes', () => {
    expect(formatBytes(512)).toBe('512 B');
    expect(formatBytes(1536)).toBe('1.5 KB');
    expect(formatBytes(3 * MB)).toBe('3.0 MB');
  });
});

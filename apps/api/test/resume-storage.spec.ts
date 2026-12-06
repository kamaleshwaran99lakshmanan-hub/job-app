import { mkdtempSync } from 'node:fs';
import { access, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { LocalDiskResumeStorage } from '../src/profile/local-disk-resume.storage';
import { ResumeNotFoundError } from '../src/profile/resume-storage';
import { extractPdfText, hasPdfMagic } from '../src/profile/pdf-text';
import { makePdf } from './helpers';

const root = mkdtempSync(path.join(os.tmpdir(), 'ja-storage-spec-'));
afterAll(() => rm(root, { recursive: true, force: true }));

const exists = (p: string) => access(p).then(() => true, () => false);

describe('LocalDiskResumeStorage', () => {
  const storage = new LocalDiskResumeStorage(root);

  it('round-trips bytes through put/getBuffer/getStream', async () => {
    const data = makePdf('hello resume');
    await storage.put('user1/res1.pdf', data, 'application/pdf');
    expect((await storage.getBuffer('user1/res1.pdf')).equals(data)).toBe(true);
    const chunks: Buffer[] = [];
    for await (const c of await storage.getStream('user1/res1.pdf')) chunks.push(c as Buffer);
    expect(Buffer.concat(chunks).equals(data)).toBe(true);
  });

  it('delete removes the file and is idempotent', async () => {
    await storage.put('user1/res2.pdf', Buffer.from('%PDF-x'), 'application/pdf');
    expect(await exists(path.join(root, 'user1/res2.pdf'))).toBe(true);
    await storage.delete('user1/res2.pdf');
    expect(await exists(path.join(root, 'user1/res2.pdf'))).toBe(false);
    await expect(storage.delete('user1/res2.pdf')).resolves.toBeUndefined();
    await expect(storage.getBuffer('user1/res2.pdf')).rejects.toBeInstanceOf(ResumeNotFoundError);
    await expect(storage.getStream('user1/res2.pdf')).rejects.toBeInstanceOf(ResumeNotFoundError);
  });

  it.each(['../evil.pdf', '/etc/passwd', 'a/../../b.pdf', 'a\\b.pdf', '', 'a//b.pdf', 'a/b c.pdf'])('rejects unsafe key %j', async (key) => {
    await expect(storage.put(key, Buffer.from('x'), 'application/pdf')).rejects.toThrow('Invalid storage key');
    await expect(storage.getBuffer(key)).rejects.toThrow('Invalid storage key');
    await expect(storage.delete(key)).rejects.toThrow('Invalid storage key');
  });
});

describe('PDF helpers', () => {
  it('checks the %PDF- magic bytes, not the name', () => {
    expect(hasPdfMagic(makePdf('x'))).toBe(true);
    expect(hasPdfMagic(Buffer.from('MZ\x90\x00 not a pdf'))).toBe(false);
    expect(hasPdfMagic(Buffer.from(' %PDF-1.4'))).toBe(false);
    expect(hasPdfMagic(Buffer.alloc(0))).toBe(false);
  });

  it('extracts text from a real PDF and returns an empty string for an unreadable one', async () => {
    expect(await extractPdfText(makePdf('Senior Backend Engineer TypeScript'))).toContain('Backend Engineer');
    expect(await extractPdfText(Buffer.from('%PDF-1.4\ngarbage that is not a document'))).toBe('');
  });
});

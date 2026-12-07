import { createReadStream } from 'node:fs';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { Readable } from 'node:stream';
import { ResumeNotFoundError, type ResumeStorage } from './resume-storage';

/** Keys look like `<userId>/<id>.pdf`: path segments of safe characters only. */
const SAFE_KEY = /^[A-Za-z0-9_-]+(?:\/[A-Za-z0-9_-]+)*(?:\.[A-Za-z0-9]{1,8})?$/;

export class LocalDiskResumeStorage implements ResumeStorage {
  private readonly root: string;

  constructor(rootDir: string) {
    this.root = path.resolve(rootDir);
  }

  async put(key: string, buffer: Buffer, _contentType: string): Promise<void> {
    const file = this.resolve(key);
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, buffer, { mode: 0o600 });
  }

  async getBuffer(key: string): Promise<Buffer> {
    try {
      return await readFile(this.resolve(key));
    } catch (err) {
      throw notFoundOrRethrow(err, key);
    }
  }

  async getStream(key: string): Promise<Readable> {
    const file = this.resolve(key);
    try {
      await readFile(file).then(() => undefined); // surfaces ENOENT as ResumeNotFoundError before streaming
    } catch (err) {
      throw notFoundOrRethrow(err, key);
    }
    return createReadStream(file);
  }

  async delete(key: string): Promise<void> {
    await rm(this.resolve(key), { force: true });
  }

  /** Rejects anything that could leave the storage root (.., absolute paths, backslashes, odd characters). */
  private resolve(key: string): string {
    if (!SAFE_KEY.test(key) || key.includes('..')) throw new Error('Invalid storage key');
    const file = path.resolve(this.root, key);
    if (!file.startsWith(`${this.root}${path.sep}`)) throw new Error('Invalid storage key');
    return file;
  }
}

function notFoundOrRethrow(err: unknown, key: string): unknown {
  return (err as NodeJS.ErrnoException).code === 'ENOENT' ? new ResumeNotFoundError(key) : err;
}

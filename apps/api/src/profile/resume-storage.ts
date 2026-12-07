import type { Readable } from 'node:stream';

/**
 * Where resume PDFs live. The local-disk adapter is for development; the interface is what a
 * cloud adapter (Azure Blob Storage) implements later without touching callers.
 */
export interface ResumeStorage {
  put(key: string, buffer: Buffer, contentType: string): Promise<void>;
  getBuffer(key: string): Promise<Buffer>;
  getStream(key: string): Promise<Readable>;
  /** Deleting a key that does not exist is not an error. */
  delete(key: string): Promise<void>;
  /**
   * Optional: a storage-native, time-limited, read-only URL (Azure Blob SAS). When absent, callers fall
   * back to the API's own HMAC-signed download link.
   */
  createReadUrl?(key: string, ttlSeconds: number, filename: string): Promise<ReadUrl>;
}

export interface ReadUrl {
  url: string;
  expiresAt: Date;
}

export const RESUME_STORAGE = Symbol('RESUME_STORAGE');

export class ResumeNotFoundError extends Error {
  constructor(key: string) {
    super(`Stored resume not found: ${key}`);
    this.name = 'ResumeNotFoundError';
  }
}

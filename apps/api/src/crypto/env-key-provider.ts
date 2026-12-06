import type { KeyProvider, VersionedKey } from './key-provider';

const KEY_BYTES = 32;
const BASE64_RE = /^[A-Za-z0-9+/]+={0,2}$/;

/**
 * Reads TOKEN_ENCRYPTION_KEY (version 1) and optional TOKEN_ENCRYPTION_KEY_V2, _V3, ...
 * Each must be a base64-encoded 32-byte key. The highest version is the current one.
 * Validation happens in the constructor so a bad key fails application startup.
 */
export class EnvKeyProvider implements KeyProvider {
  private readonly keys = new Map<number, Buffer>();

  constructor(env: Record<string, string | undefined>) {
    for (const [name, value] of Object.entries(env)) {
      const match = /^TOKEN_ENCRYPTION_KEY(?:_V(\d+))?$/.exec(name);
      if (!match || value === undefined || value === '') continue;
      const version = match[1] ? Number(match[1]) : 1;
      if (!Number.isInteger(version) || version < 1) throw new Error(`${name}: invalid key version`);
      if (this.keys.has(version)) throw new Error(`${name}: duplicate key for version ${version}`);
      this.keys.set(version, EnvKeyProvider.decode(name, value));
    }
  }

  private static decode(name: string, value: string): Buffer {
    const key = BASE64_RE.test(value) ? Buffer.from(value, 'base64') : Buffer.alloc(0);
    if (key.length !== KEY_BYTES) {
      // Never echo the value: it is key material.
      throw new Error(`${name} must be a base64-encoded key of exactly ${KEY_BYTES} bytes`);
    }
    return key;
  }

  async getCurrentKey(): Promise<VersionedKey> {
    const version = Math.max(0, ...this.keys.keys());
    const key = this.keys.get(version);
    if (!key) throw new Error('TOKEN_ENCRYPTION_KEY is not configured');
    return { version, key };
  }

  async getKey(version: number): Promise<Buffer> {
    const key = this.keys.get(version);
    if (!key) throw new Error(`No encryption key available for version ${version}`);
    return key;
  }
}

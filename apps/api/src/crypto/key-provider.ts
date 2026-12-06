export interface VersionedKey {
  version: number;
  key: Buffer;
}

/**
 * Where encryption keys come from. The local adapter reads env vars; a Key Vault adapter
 * (Phase 5) can implement the same interface and cache keys at startup.
 */
export interface KeyProvider {
  getCurrentKey(): Promise<VersionedKey>;
  getKey(version: number): Promise<Buffer>;
}

export const KEY_PROVIDER = Symbol('KEY_PROVIDER');

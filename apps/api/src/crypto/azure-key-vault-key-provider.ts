import { DefaultAzureCredential } from '@azure/identity';
import { SecretClient } from '@azure/keyvault-secrets';
import type { KeyProvider, VersionedKey } from './key-provider';

const KEY_BYTES = 32;
const BASE64_RE = /^[A-Za-z0-9+/]+={0,2}$/;
/** An unknown version is remembered as missing for this long, so a bad token_key_version cannot hammer Key Vault. */
export const MISSING_KEY_RETRY_MS = 60_000;

/** The slice of SecretClient this adapter uses, so tests can pass a fake instead of the real SDK. */
export interface SecretsApi {
  getSecret(name: string): Promise<{ value?: string }>;
  listPropertiesOfSecrets(): AsyncIterable<{ name: string; enabled?: boolean }>;
}

/**
 * Key Vault holds one secret per key version, named `<prefix>-v<N>` with a base64 32-byte value.
 * `init()` lists the versions and fetches them all once at boot; afterwards every lookup is served from
 * memory (a miss is fetched at most once per MISSING_KEY_RETRY_MS). Rotation = add `<prefix>-v<N+1>` and
 * restart/roll the revision; old versions stay so existing ciphertext still decrypts.
 */
export class AzureKeyVaultKeyProvider implements KeyProvider {
  private readonly keys = new Map<number, Buffer>();
  private readonly missingUntil = new Map<number, number>();
  private current = 0;

  constructor(
    private readonly client: SecretsApi,
    private readonly prefix: string,
    private readonly now: () => number = Date.now,
  ) {}

  static create(vaultUri: string, prefix: string): AzureKeyVaultKeyProvider {
    return new AzureKeyVaultKeyProvider(new SecretClient(vaultUri, new DefaultAzureCredential()) as SecretsApi, prefix);
  }

  private secretName(version: number): string {
    return `${this.prefix}-v${version}`;
  }

  /** Fails startup when Key Vault is unreachable or holds no usable key. */
  async init(): Promise<void> {
    const re = new RegExp(`^${this.prefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}-v(\\d+)$`);
    const versions: number[] = [];
    for await (const props of this.client.listPropertiesOfSecrets()) {
      const m = re.exec(props.name);
      if (m && props.enabled !== false) versions.push(Number(m[1]));
    }
    if (versions.length === 0) throw new Error(`Key Vault has no enabled secret named ${this.prefix}-v<N>`);
    await Promise.all(versions.map((v) => this.load(v)));
    this.current = Math.max(...versions);
  }

  private async load(version: number): Promise<Buffer> {
    const secret = await this.client.getSecret(this.secretName(version));
    const value = secret.value?.trim() ?? '';
    const key = BASE64_RE.test(value) ? Buffer.from(value, 'base64') : Buffer.alloc(0);
    // Never echo the value: it is key material.
    if (key.length !== KEY_BYTES) throw new Error(`Key Vault secret ${this.secretName(version)} must be a base64-encoded key of exactly ${KEY_BYTES} bytes`);
    this.keys.set(version, key);
    return key;
  }

  async getCurrentKey(): Promise<VersionedKey> {
    const key = this.keys.get(this.current);
    if (!key) throw new Error('Key Vault key provider is not initialised');
    return { version: this.current, key };
  }

  async getKey(version: number): Promise<Buffer> {
    const cached = this.keys.get(version);
    if (cached) return cached;
    if ((this.missingUntil.get(version) ?? 0) > this.now()) throw new Error(`No encryption key available for version ${version}`);
    try {
      return await this.load(version);
    } catch {
      this.missingUntil.set(version, this.now() + MISSING_KEY_RETRY_MS);
      throw new Error(`No encryption key available for version ${version}`);
    }
  }
}

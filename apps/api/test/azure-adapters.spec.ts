import { describe, expect, it, vi } from 'vitest';
import { AzureKeyVaultKeyProvider, MISSING_KEY_RETRY_MS, type SecretsApi } from '../src/crypto/azure-key-vault-key-provider';
import { AzureBlobResumeStorage } from '../src/profile/azure-blob-resume.storage';
import { ResumeNotFoundError } from '../src/profile/resume-storage';
import { JsonLogger, wantsJsonLogs } from '../src/observability/json-logger';
import { startTelemetry } from '../src/observability/telemetry';
import { DB_PROBE_TIMEOUT_MS, HealthController } from '../src/health/health.controller';
import { EnvSchema } from '../src/config/env';

const key = (n: number) => Buffer.alloc(32, n).toString('base64');

function fakeVault(secrets: Record<string, string>, disabled: string[] = []) {
  const getSecret = vi.fn(async (name: string) => {
    if (!(name in secrets)) throw Object.assign(new Error('SecretNotFound'), { statusCode: 404 });
    return { value: secrets[name] };
  });
  const list = vi.fn(async function* () {
    for (const name of Object.keys(secrets)) yield { name, enabled: !disabled.includes(name) };
    yield { name: 'unrelated-secret', enabled: true };
  });
  const api: SecretsApi = { getSecret, listPropertiesOfSecrets: list };
  return { api, getSecret, list };
}

describe('AzureKeyVaultKeyProvider (mocked SDK)', () => {
  it('loads every version once at boot and serves all later lookups from memory', async () => {
    const { api, getSecret, list } = fakeVault({ 'token-encryption-key-v1': key(1), 'token-encryption-key-v2': key(2) });
    const provider = new AzureKeyVaultKeyProvider(api, 'token-encryption-key');
    await provider.init();
    expect(getSecret).toHaveBeenCalledTimes(2);

    for (let i = 0; i < 50; i++) {
      expect((await provider.getCurrentKey()).version).toBe(2);
      expect((await provider.getKey(1)).equals(Buffer.alloc(32, 1))).toBe(true);
      expect((await provider.getKey(2)).equals(Buffer.alloc(32, 2))).toBe(true);
    }
    expect(getSecret).toHaveBeenCalledTimes(2);
    expect(list).toHaveBeenCalledTimes(1);
  });

  it('skips disabled secrets and rejects malformed key material without echoing it', async () => {
    const ok = fakeVault({ 'k-v1': key(1), 'k-v2': key(2) }, ['k-v2']);
    const p = new AzureKeyVaultKeyProvider(ok.api, 'k');
    await p.init();
    expect((await p.getCurrentKey()).version).toBe(1);

    const bad = fakeVault({ 'k-v1': 'c2hvcnQ=' });
    const err = await new AzureKeyVaultKeyProvider(bad.api, 'k').init().catch((e: Error) => e);
    expect((err as Error).message).toContain('exactly 32 bytes');
    expect((err as Error).message).not.toContain('c2hvcnQ=');
    await expect(new AzureKeyVaultKeyProvider(fakeVault({}).api, 'k').init()).rejects.toThrow(/no enabled secret/);
  });

  it('fetches an unknown version at most once per retry window, then caches it', async () => {
    const { api, getSecret } = fakeVault({ 'k-v1': key(1) });
    let t = 1_000_000;
    const provider = new AzureKeyVaultKeyProvider(api, 'k', () => t);
    await provider.init();
    getSecret.mockClear();

    await expect(provider.getKey(7)).rejects.toThrow(/version 7/);
    await expect(provider.getKey(7)).rejects.toThrow(/version 7/);
    expect(getSecret).toHaveBeenCalledTimes(1);
    t += MISSING_KEY_RETRY_MS + 1;
    await expect(provider.getKey(7)).rejects.toThrow();
    expect(getSecret).toHaveBeenCalledTimes(2);
  });
});

describe('AzureBlobResumeStorage', () => {
  const CONN = `DefaultEndpointsProtocol=https;AccountName=jobacct;AccountKey=${Buffer.alloc(32, 9).toString('base64')};EndpointSuffix=core.windows.net`;

  it('issues a native 60-second read-only SAS URL', async () => {
    const storage = AzureBlobResumeStorage.fromConnectionString(CONN, 'resumes');
    const before = Date.now();
    const { url, expiresAt } = await storage.createReadUrl('user1/abc.pdf', 60, 'My Resume.pdf');
    const u = new URL(url);
    expect(u.origin + u.pathname).toBe('https://jobacct.blob.core.windows.net/resumes/user1/abc.pdf');
    expect(u.searchParams.get('sp')).toBe('r');
    expect(u.searchParams.get('sr')).toBe('b');
    expect(u.searchParams.get('sig')).toBeTruthy();
    const se = Date.parse(u.searchParams.get('se') ?? '');
    expect(se).toBeGreaterThanOrEqual(Math.floor(before / 1000) * 1000 + 59_000 - 1000);
    expect(se).toBeLessThanOrEqual(Date.now() + 61_000);
    expect(expiresAt.getTime() - before).toBeGreaterThanOrEqual(59_000);
    expect(u.searchParams.get('rscd')).toContain('My Resume.pdf');
  });

  it('rejects path traversal keys and maps 404 to ResumeNotFoundError', async () => {
    const download = vi.fn().mockRejectedValue(Object.assign(new Error('nf'), { statusCode: 404 }));
    const container = { getBlockBlobClient: vi.fn(() => ({ url: 'x', downloadToBuffer: download })), createIfNotExists: vi.fn() };
    const storage = new AzureBlobResumeStorage(container as never, async () => 'sig=1');
    await expect(storage.getBuffer('u1/a.pdf')).rejects.toBeInstanceOf(ResumeNotFoundError);
    await expect(storage.getBuffer('../etc/passwd')).rejects.toThrow('Invalid storage key');
    await expect(storage.createReadUrl('a/../b', 60, 'x.pdf')).rejects.toThrow('Invalid storage key');
  });
});

describe('observability and health', () => {
  it('writes one JSON object per line and picks JSON logs in production only', () => {
    const lines: string[] = [];
    const logger = new JsonLogger((l) => lines.push(l), () => new Date('2026-01-01T00:00:00Z'));
    logger.log('hello', 'Ctx');
    logger.error('boom', 'stack...', 'Ctx');
    expect(JSON.parse(lines[0] as string)).toEqual({ timestamp: '2026-01-01T00:00:00.000Z', severity: 'info', context: 'Ctx', message: 'hello' });
    expect(JSON.parse(lines[1] as string)).toMatchObject({ severity: 'error', stack: 'stack...' });
    expect(wantsJsonLogs({ NODE_ENV: 'production' })).toBe(true);
    expect(wantsJsonLogs({ NODE_ENV: 'production', LOG_FORMAT: 'text' })).toBe(false);
    expect(wantsJsonLogs({ NODE_ENV: 'development' })).toBe(false);
    expect(wantsJsonLogs({ LOG_FORMAT: 'json' })).toBe(true);
  });

  it('telemetry is a no-op without a connection string', async () => {
    expect(await startTelemetry(undefined)).toBe(false);
  });

  it('/health/live ignores the database; /health returns 503 when Postgres is down or slow', async () => {
    const down = new HealthController({ $queryRaw: async () => { throw new Error('ECONNREFUSED'); } } as never);
    expect(down.live().status).toBe('ok');
    await expect(down.check()).rejects.toThrow('Database unreachable');
    const slow = new HealthController({ $queryRaw: () => new Promise(() => undefined) } as never);
    vi.useFakeTimers();
    const pending = slow.ready().catch((e: Error) => e);
    await vi.advanceTimersByTimeAsync(DB_PROBE_TIMEOUT_MS + 1);
    expect(((await pending) as Error).message).toBe('Database unreachable');
    vi.useRealTimers();
    const up = new HealthController({ $queryRaw: async () => [{ '?column?': 1 }] } as never);
    expect((await up.check()).status).toBe('ok');
  });

  it('env: all Azure and verifier variables are optional, and registry URL/key must be paired', () => {
    const base = { DATABASE_URL: 'postgres://x', API_PORT: '3001', JWT_SECRET: 'x'.repeat(32) };
    expect(EnvSchema.safeParse(base).success).toBe(true);
    expect(EnvSchema.safeParse({ ...base, REGISTRY_API_URL: 'https://r.example' }).success).toBe(false);
    expect(EnvSchema.safeParse({ ...base, REGISTRY_API_URL: 'https://r.example', REGISTRY_API_KEY: 'k' }).success).toBe(true);
    expect(EnvSchema.safeParse({ ...base, KEY_VAULT_URI: 'https://kv.vault.azure.net', AZURE_STORAGE_CONTAINER: 'Bad_Name' }).success).toBe(false);
  });
});

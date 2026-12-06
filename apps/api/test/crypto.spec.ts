import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { EnvKeyProvider } from '../src/crypto/env-key-provider';
import { TokenCryptoService, type EncryptedPayload } from '../src/crypto/token-crypto.service';

const k = () => randomBytes(32).toString('base64');
const flip = (b64: string): string => {
  const buf = Buffer.from(b64, 'base64');
  buf[0] = (buf[0] ?? 0) ^ 0x01;
  return buf.toString('base64');
};

describe('EnvKeyProvider', () => {
  it('uses TOKEN_ENCRYPTION_KEY as version 1', async () => {
    const key = randomBytes(32);
    const p = new EnvKeyProvider({ TOKEN_ENCRYPTION_KEY: key.toString('base64') });
    expect((await p.getCurrentKey()).version).toBe(1);
    expect((await p.getKey(1)).equals(key)).toBe(true);
  });

  it('treats the highest TOKEN_ENCRYPTION_KEY_V<n> as current and keeps older versions readable', async () => {
    const p = new EnvKeyProvider({ TOKEN_ENCRYPTION_KEY: k(), TOKEN_ENCRYPTION_KEY_V2: k(), TOKEN_ENCRYPTION_KEY_V10: k() });
    expect((await p.getCurrentKey()).version).toBe(10);
    await expect(p.getKey(1)).resolves.toHaveLength(32);
    await expect(p.getKey(2)).resolves.toHaveLength(32);
    await expect(p.getKey(3)).rejects.toThrow(/version 3/);
  });

  it('fails at construction unless every key is exactly 32 bytes of base64', () => {
    expect(() => new EnvKeyProvider({ TOKEN_ENCRYPTION_KEY: randomBytes(31).toString('base64') })).toThrow(/exactly 32 bytes/);
    expect(() => new EnvKeyProvider({ TOKEN_ENCRYPTION_KEY: randomBytes(33).toString('base64') })).toThrow(/exactly 32 bytes/);
    expect(() => new EnvKeyProvider({ TOKEN_ENCRYPTION_KEY: 'not base64 !!' })).toThrow(/exactly 32 bytes/);
    expect(() => new EnvKeyProvider({ TOKEN_ENCRYPTION_KEY: k(), TOKEN_ENCRYPTION_KEY_V2: 'AAAA' })).toThrow(/TOKEN_ENCRYPTION_KEY_V2/);
  });

  it('never echoes key material in errors', () => {
    const bad = 'c2VjcmV0LWtleS1tYXRlcmlhbA==';
    try {
      new EnvKeyProvider({ TOKEN_ENCRYPTION_KEY: bad });
    } catch (err) {
      expect(String(err)).not.toContain(bad);
    }
  });

  it('reports a missing key only when one is needed', async () => {
    const p = new EnvKeyProvider({});
    await expect(p.getCurrentKey()).rejects.toThrow(/not configured/);
  });
});

describe('TokenCryptoService', () => {
  const key1 = k();
  const service = new TokenCryptoService(new EnvKeyProvider({ TOKEN_ENCRYPTION_KEY: key1 }));

  it('round-trips and returns base64 strings plus the key version', async () => {
    const payload = await service.encrypt('1//refresh-token-secret');
    expect(payload.keyVersion).toBe(1);
    expect(Buffer.from(payload.iv, 'base64')).toHaveLength(12);
    expect(Buffer.from(payload.tag, 'base64')).toHaveLength(16);
    expect(payload.ciphertext).not.toContain('refresh-token-secret');
    await expect(service.decrypt(payload)).resolves.toBe('1//refresh-token-secret');
  });

  it('handles empty and unicode plaintext', async () => {
    await expect(service.decrypt(await service.encrypt(''))).resolves.toBe('');
    await expect(service.decrypt(await service.encrypt('टोकन-🔐'))).resolves.toBe('टोकन-🔐');
  });

  it('uses a fresh random IV every time (same plaintext, different ciphertext)', async () => {
    const payloads = await Promise.all(Array.from({ length: 50 }, () => service.encrypt('same plaintext')));
    expect(new Set(payloads.map((p) => p.iv)).size).toBe(50);
    expect(new Set(payloads.map((p) => p.ciphertext)).size).toBe(50);
  });

  it('rejects tampering with ciphertext, IV or auth tag', async () => {
    const p = await service.encrypt('top secret');
    await expect(service.decrypt({ ...p, ciphertext: flip(p.ciphertext) })).rejects.toThrow(/tampered/);
    await expect(service.decrypt({ ...p, iv: flip(p.iv) })).rejects.toThrow(/tampered/);
    await expect(service.decrypt({ ...p, tag: flip(p.tag) })).rejects.toThrow(/tampered/);
  });

  it('rejects truncated or extended IV / tag and swapped payload parts', async () => {
    const p = await service.encrypt('top secret');
    const short = (b64: string) => Buffer.from(b64, 'base64').subarray(0, 4).toString('base64');
    await expect(service.decrypt({ ...p, tag: short(p.tag) })).rejects.toThrow(/tag length/);
    await expect(service.decrypt({ ...p, iv: short(p.iv) })).rejects.toThrow(/IV length/);
    const other = await service.encrypt('other');
    await expect(service.decrypt({ ...p, tag: other.tag })).rejects.toThrow(/tampered/);
  });

  it('rejects a payload encrypted under a different key', async () => {
    const other = new TokenCryptoService(new EnvKeyProvider({ TOKEN_ENCRYPTION_KEY: k() }));
    await expect(service.decrypt(await other.encrypt('x'))).rejects.toThrow(/tampered|wrong/);
  });

  it('supports key rotation: v1 data still decrypts after v2 becomes current', async () => {
    const v1Only = new TokenCryptoService(new EnvKeyProvider({ TOKEN_ENCRYPTION_KEY: key1 }));
    const old: EncryptedPayload = await v1Only.encrypt('written under v1');

    const rotated = new TokenCryptoService(new EnvKeyProvider({ TOKEN_ENCRYPTION_KEY: key1, TOKEN_ENCRYPTION_KEY_V2: k() }));
    await expect(rotated.decrypt(old)).resolves.toBe('written under v1');

    const fresh = await rotated.encrypt('written under v2');
    expect(fresh.keyVersion).toBe(2);
    await expect(rotated.decrypt(fresh)).resolves.toBe('written under v2');
    // The old-only service cannot read v2 data.
    await expect(v1Only.decrypt(fresh)).rejects.toThrow(/version 2/);
    // A v1 payload relabelled as v2 fails authentication.
    await expect(rotated.decrypt({ ...old, keyVersion: 2 })).rejects.toThrow(/tampered/);
  });

  it('does not leak plaintext or keys through error messages', async () => {
    const p = await service.encrypt('plaintext-should-not-appear');
    const err = await service.decrypt({ ...p, tag: flip(p.tag) }).catch((e: Error) => e.message);
    expect(err).not.toContain('plaintext-should-not-appear');
    expect(err).not.toContain(key1);
  });
});

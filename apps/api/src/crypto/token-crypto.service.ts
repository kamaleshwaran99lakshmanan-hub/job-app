import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { KEY_PROVIDER, type KeyProvider } from './key-provider';

const ALGORITHM = 'aes-256-gcm';
const IV_BYTES = 12;
const TAG_BYTES = 16;

/** Everything is base64 so it fits the users.token_* text columns. */
export interface EncryptedPayload {
  ciphertext: string;
  iv: string;
  tag: string;
  keyVersion: number;
}

@Injectable()
export class TokenCryptoService {
  constructor(@Inject(KEY_PROVIDER) private readonly keys: KeyProvider) {}

  async encrypt(plaintext: string): Promise<EncryptedPayload> {
    const { version, key } = await this.keys.getCurrentKey();
    const iv = randomBytes(IV_BYTES); // fresh IV per message: never reuse with the same key
    const cipher = createCipheriv(ALGORITHM, key, iv, { authTagLength: TAG_BYTES });
    const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
    return {
      ciphertext: ciphertext.toString('base64'),
      iv: iv.toString('base64'),
      tag: cipher.getAuthTag().toString('base64'),
      keyVersion: version,
    };
  }

  /** Throws if the ciphertext, IV, tag or key version is wrong or has been tampered with. */
  async decrypt(payload: EncryptedPayload): Promise<string> {
    const key = await this.keys.getKey(payload.keyVersion);
    const iv = Buffer.from(payload.iv, 'base64');
    const tag = Buffer.from(payload.tag, 'base64');
    if (iv.length !== IV_BYTES) throw new Error('Invalid IV length');
    if (tag.length !== TAG_BYTES) throw new Error('Invalid authentication tag length');
    try {
      const decipher = createDecipheriv(ALGORITHM, key, iv, { authTagLength: TAG_BYTES });
      decipher.setAuthTag(tag);
      const plaintext = Buffer.concat([decipher.update(Buffer.from(payload.ciphertext, 'base64')), decipher.final()]);
      return plaintext.toString('utf8');
    } catch {
      throw new Error('Token decryption failed: data was tampered with or the key is wrong');
    }
  }
}

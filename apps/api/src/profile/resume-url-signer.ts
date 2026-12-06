import { createHmac, timingSafeEqual } from 'node:crypto';
import { SIGNED_URL_TTL_SECONDS } from '@job-assistant/shared';

export interface ResumeUrlSettings {
  /** Same secret that signs sessions (JWT_SECRET); the signed payload is domain-separated from JWTs. */
  secret: string;
  /** Absolute origin that goes into returned URLs, e.g. http://localhost:3001 */
  baseUrl: string;
}
export const RESUME_URL_SETTINGS = Symbol('RESUME_URL_SETTINGS');

export type SignatureCheck = 'ok' | 'expired' | 'invalid';

/**
 * Short-lived, tamper-proof download links for resume PDFs. The link carries who (uid), until when (exp, epoch
 * seconds) and an HMAC over resume + user + expiry, so it needs no session and cannot be extended or
 * retargeted. It mirrors an Azure Blob SAS URL: swapping storage later changes only how the URL is produced.
 */
export class ResumeUrlSigner {
  constructor(
    private readonly settings: ResumeUrlSettings,
    private readonly now: () => number = Date.now,
  ) {}

  sign(versionId: string, userId: string, exp: number): string {
    return createHmac('sha256', this.settings.secret).update(`resume-download\n${versionId}\n${userId}\n${exp}`).digest('base64url');
  }

  create(versionId: string, userId: string): { url: string; expiresAt: Date } {
    const exp = Math.floor(this.now() / 1000) + SIGNED_URL_TTL_SECONDS;
    const query = new URLSearchParams({ uid: userId, exp: String(exp), sig: this.sign(versionId, userId, exp) });
    const base = this.settings.baseUrl.replace(/\/$/, '');
    return { url: `${base}/profile/resumes/${encodeURIComponent(versionId)}/signed?${query.toString()}`, expiresAt: new Date(exp * 1000) };
  }

  /** Signature is checked first (constant time), so an attacker learns nothing about expiry from a forged link. */
  verify(versionId: string, userId: string, exp: number, sig: string): SignatureCheck {
    const expected = Buffer.from(this.sign(versionId, userId, exp));
    const given = Buffer.from(sig);
    if (given.length !== expected.length || !timingSafeEqual(given, expected)) return 'invalid';
    return exp * 1000 > this.now() ? 'ok' : 'expired';
  }
}

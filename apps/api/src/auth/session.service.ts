import { Inject, Injectable, UnauthorizedException } from '@nestjs/common';
import { SignJWT, jwtVerify } from 'jose';
import { AUTH_SETTINGS, type AuthSettings } from './auth.types';

const ISSUER = 'job-assistant';

export interface IssuedSession {
  token: string;
  expiresAt: Date;
}

@Injectable()
export class SessionService {
  private readonly key: Uint8Array;

  constructor(@Inject(AUTH_SETTINGS) private readonly settings: AuthSettings) {
    this.key = new TextEncoder().encode(settings.jwtSecret);
  }

  /** `scope` narrows what the token may be used for (see ExtensionAccessible); omitted = a full web session. */
  async issue(user: { id: string; email: string }, options: { scope?: string; expiresIn?: string } = {}): Promise<IssuedSession> {
    const jwt = new SignJWT({ email: user.email, ...(options.scope ? { scope: options.scope } : {}) })
      .setProtectedHeader({ alg: 'HS256' })
      .setSubject(user.id)
      .setIssuer(ISSUER)
      .setIssuedAt()
      .setExpirationTime(options.expiresIn ?? this.settings.jwtExpiresIn);
    const token = await jwt.sign(this.key);
    const { payload } = await jwtVerify(token, this.key, { algorithms: ['HS256'], issuer: ISSUER });
    return { token, expiresAt: new Date((payload.exp ?? 0) * 1000) };
  }

  /** Returns the user id (JWT subject); throws 401 for anything invalid, expired or forged. */
  async verify(token: string): Promise<string> {
    return (await this.verifyClaims(token)).userId;
  }

  /** Like verify, plus the token's scope (undefined for a normal web session). */
  async verifyClaims(token: string): Promise<{ userId: string; scope: string | undefined }> {
    try {
      const { payload } = await jwtVerify(token, this.key, { algorithms: ['HS256'], issuer: ISSUER });
      if (!payload.sub) throw new Error('missing subject');
      return { userId: payload.sub, scope: typeof payload.scope === 'string' ? payload.scope : undefined };
    } catch {
      throw new UnauthorizedException('Invalid or expired session');
    }
  }
}

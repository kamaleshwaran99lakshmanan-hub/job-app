import { Injectable } from '@nestjs/common';
import { EXTENSION_TOKEN_SCOPE, EXTENSION_TOKEN_TTL, type AuthMeResponse, type ExtensionTokenResponse } from '@job-assistant/shared';
import { TokenCryptoService } from '../crypto/token-crypto.service';
import { Prisma } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import type { GoogleIdentity } from './google-oauth.client';
import { SessionService, type IssuedSession } from './session.service';

export const DEV_USER_EMAIL = 'dev@local.test';

const json = (v: unknown): Prisma.InputJsonValue => v as Prisma.InputJsonValue;

export interface LoginResult {
  user: { id: string; email: string };
  session: IssuedSession;
}

@Injectable()
export class AuthService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly crypto: TokenCryptoService,
    private readonly sessions: SessionService,
  ) {}

  /** A 7-day token limited to the extension's endpoints. The token itself is never logged. */
  async issueExtensionToken(user: { id: string; email: string }): Promise<ExtensionTokenResponse> {
    const { token, expiresAt } = await this.sessions.issue(user, { scope: EXTENSION_TOKEN_SCOPE, expiresIn: EXTENSION_TOKEN_TTL });
    await this.prisma.auditLog.create({
      data: { userId: user.id, action: 'EXTENSION_TOKEN_ISSUED', target: user.id, metadata: json({ scope: EXTENSION_TOKEN_SCOPE, expiresAt: expiresAt.toISOString() }) },
    });
    return { token, scope: EXTENSION_TOKEN_SCOPE, expiresAt: expiresAt.toISOString() };
  }

  /** Upserts the user, stores only the encrypted refresh token and writes the audit trail. */
  async loginWithGoogle(identity: GoogleIdentity): Promise<LoginResult> {
    const email = identity.email.toLowerCase();
    // When Google omits refresh_token (re-login), the stored encrypted token is left untouched.
    const tokenFields = identity.refreshToken
      ? await this.crypto.encrypt(identity.refreshToken).then((p) => ({
          tokenCiphertext: p.ciphertext,
          tokenIv: p.iv,
          tokenTag: p.tag,
          tokenKeyVersion: p.keyVersion,
        }))
      : {};

    const user = await this.prisma.$transaction(async (tx) => {
      const row = await tx.user.upsert({
        where: { email },
        update: tokenFields,
        create: { email, ...tokenFields },
        select: { id: true, email: true, tokenCiphertext: true },
      });
      await tx.profile.upsert({
        where: { userId: row.id },
        update: {},
        create: { userId: row.id, resumeVersions: [], savedAnswers: {}, targetRoles: [], locations: [] },
      });
      await tx.auditLog.create({
        data: {
          userId: row.id,
          action: 'OAUTH_CONNECTED',
          target: 'google',
          metadata: json({
            provider: 'google',
            scope: 'gmail.readonly',
            refreshTokenStored: row.tokenCiphertext !== null,
            refreshTokenRotated: identity.refreshToken !== null,
          }),
        },
      });
      return { id: row.id, email: row.email };
    });
    return { user, session: await this.sessions.issue(user) };
  }

  /** Local development only; the controller refuses this unless ALLOW_DEV_LOGIN is on outside production. */
  async devLogin(): Promise<LoginResult> {
    const user = await this.prisma.user.upsert({
      where: { email: DEV_USER_EMAIL },
      update: {},
      create: { email: DEV_USER_EMAIL },
      select: { id: true, email: true },
    });
    await this.prisma.profile.upsert({
      where: { userId: user.id },
      update: {},
      create: { userId: user.id, resumeVersions: [], savedAnswers: {}, targetRoles: [], locations: [] },
    });
    return { user, session: await this.sessions.issue(user) };
  }

  async me(userId: string): Promise<AuthMeResponse> {
    const u = await this.prisma.user.findUniqueOrThrow({
      where: { id: userId },
      select: { id: true, email: true, tokenCiphertext: true, consentAcceptedAt: true, consentVersion: true },
    });
    return {
      id: u.id,
      email: u.email,
      gmailConnected: u.tokenCiphertext !== null,
      consentAcceptedAt: u.consentAcceptedAt?.toISOString() ?? null,
      consentVersion: u.consentVersion,
    };
  }

  /** DPDP Act 2023: record when and which notice version the user accepted. */
  async acceptConsent(userId: string, consentVersion: string): Promise<AuthMeResponse> {
    await this.prisma.$transaction([
      this.prisma.user.update({
        where: { id: userId },
        data: { consentAcceptedAt: new Date(), consentVersion },
      }),
      this.prisma.auditLog.create({
        data: { userId, action: 'CONSENT_ACCEPTED', target: userId, metadata: json({ consentVersion }) },
      }),
    ]);
    return this.me(userId);
  }
}

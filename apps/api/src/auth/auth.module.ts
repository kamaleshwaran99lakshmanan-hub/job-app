import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Env } from '../config/env';
import { CryptoModule } from '../crypto/crypto.module';
import { AUTH_SETTINGS, GOOGLE_SETTINGS, type AuthSettings, type GoogleSettings } from './auth.types';
import { AuthController } from './auth.controller';
import { AuthService } from './auth.service';
import { GoogleOAuthClient } from './google-oauth.client';
import { JwtAuthGuard } from './jwt-auth.guard';
import { SessionService } from './session.service';

@Module({
  imports: [CryptoModule],
  controllers: [AuthController],
  providers: [
    {
      provide: AUTH_SETTINGS,
      inject: [ConfigService],
      useFactory: (config: ConfigService<Env, true>): AuthSettings => {
        const production = config.get('NODE_ENV', { infer: true }) === 'production';
        return {
          jwtSecret: config.get('JWT_SECRET', { infer: true }),
          jwtExpiresIn: config.get('JWT_EXPIRES_IN', { infer: true }),
          appWebUrl: config.get('APP_WEB_URL', { infer: true }).replace(/\/$/, ''),
          allowDevLogin: config.get('ALLOW_DEV_LOGIN', { infer: true }) && !production,
          production,
        };
      },
    },
    {
      provide: GOOGLE_SETTINGS,
      inject: [ConfigService],
      useFactory: (config: ConfigService<Env, true>): GoogleSettings => ({
        clientId: config.get('GOOGLE_CLIENT_ID', { infer: true }),
        clientSecret: config.get('GOOGLE_CLIENT_SECRET', { infer: true }),
        redirectUri: config.get('GOOGLE_REDIRECT_URI', { infer: true }),
      }),
    },
    GoogleOAuthClient,
    SessionService,
    AuthService,
    JwtAuthGuard,
  ],
  exports: [JwtAuthGuard, SessionService, AuthService, GOOGLE_SETTINGS],
})
export class AuthModule {}

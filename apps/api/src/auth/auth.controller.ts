import { randomBytes, timingSafeEqual } from 'node:crypto';
import {
  BadGatewayException,
  BadRequestException,
  Body,
  Controller,
  ForbiddenException,
  Get,
  HttpCode,
  Inject,
  NotFoundException,
  Post,
  Query,
  Redirect,
  Req,
  Res,
  ServiceUnavailableException,
  UseGuards,
} from '@nestjs/common';
import { Logger } from '@nestjs/common';
import { AcceptConsentRequestSchema, type AuthMeResponse, type ExtensionTokenResponse } from '@job-assistant/shared';
import { parse as parseCookie, serialize } from 'cookie';
import {
  AUTH_SETTINGS,
  OAUTH_STATE_COOKIE,
  SESSION_COOKIE,
  type AuthSettings,
  type AuthUser,
  type HttpRequest,
  type HttpResponse,
} from './auth.types';
import { AuthService, type LoginResult } from './auth.service';
import { GoogleOAuthClient } from './google-oauth.client';
import { CurrentUser, ExtensionAccessible, JwtAuthGuard } from './jwt-auth.guard';

const STATE_TTL_SECONDS = 600;

@Controller('auth')
export class AuthController {
  private readonly logger = new Logger(AuthController.name);

  constructor(
    private readonly auth: AuthService,
    private readonly google: GoogleOAuthClient,
    @Inject(AUTH_SETTINGS) private readonly settings: AuthSettings,
  ) {}

  @Get('google')
  @Redirect()
  startGoogle(@Res({ passthrough: true }) res: HttpResponse): { url: string; statusCode: number } {
    if (!this.google.isConfigured()) throw new ServiceUnavailableException('Google sign-in is not configured');
    const state = randomBytes(32).toString('base64url');
    // Path "/" on purpose: behind a reverse proxy that serves the API under a prefix (Vercel /api/*),
    // the browser sees /api/auth/google/callback, which a "/auth/google" cookie path would never match.
    res.setHeader(
      'Set-Cookie',
      serialize(OAUTH_STATE_COOKIE, state, {
        httpOnly: true,
        sameSite: 'lax',
        secure: this.settings.production,
        path: '/',
        maxAge: STATE_TTL_SECONDS,
      }),
    );
    return { url: this.google.buildAuthUrl(state), statusCode: 302 };
  }

  @Get('google/callback')
  @Redirect()
  async googleCallback(
    @Query('code') code: string | undefined,
    @Query('state') state: string | undefined,
    @Query('error') oauthError: string | undefined,
    @Req() req: HttpRequest,
    @Res({ passthrough: true }) res: HttpResponse,
  ): Promise<{ url: string; statusCode: number }> {
    const cookies = parseCookie(String(req.headers.cookie ?? ''));
    const expected = cookies[OAUTH_STATE_COOKIE];
    const clearState = this.cookie(OAUTH_STATE_COOKIE, '', { path: '/', maxAge: 0 });

    if (!expected || !state || !safeEqual(expected, state)) {
      res.setHeader('Set-Cookie', clearState);
      throw new BadRequestException('Invalid OAuth state');
    }
    if (oauthError) {
      res.setHeader('Set-Cookie', clearState);
      return { url: `${this.settings.appWebUrl}/?auth_error=${encodeURIComponent(oauthError.slice(0, 64))}`, statusCode: 302 };
    }
    if (!code) {
      res.setHeader('Set-Cookie', clearState);
      throw new BadRequestException('Missing authorization code');
    }

    let result: LoginResult;
    try {
      result = await this.auth.loginWithGoogle(await this.google.exchangeCode(code));
    } catch (err) {
      // Log the reason only: the message never contains the code or tokens.
      this.logger.warn(`Google sign-in failed: ${err instanceof Error ? err.message : 'unknown error'}`);
      res.setHeader('Set-Cookie', clearState);
      throw new BadGatewayException('Google sign-in failed');
    }
    res.setHeader('Set-Cookie', [clearState, this.sessionCookie(result)]);
    return { url: this.settings.appWebUrl, statusCode: 302 };
  }

  @Post('dev-login')
  @HttpCode(200)
  async devLogin(@Res({ passthrough: true }) res: HttpResponse): Promise<{ token: string }> {
    if (!this.settings.allowDevLogin || this.settings.production) throw new NotFoundException();
    const result = await this.auth.devLogin();
    res.setHeader('Set-Cookie', this.sessionCookie(result));
    return { token: result.session.token };
  }

  @Get('me')
  @UseGuards(JwtAuthGuard)
  @ExtensionAccessible()
  me(@CurrentUser() user: AuthUser): Promise<AuthMeResponse> {
    return this.auth.me(user.id);
  }

  /**
   * Hands the signed-in user a 7-day token for the browser extension. Only a full web session may mint one:
   * an extension token cannot issue another (it could otherwise renew itself forever).
   */
  @Post('extension-token')
  @HttpCode(200)
  @UseGuards(JwtAuthGuard)
  extensionToken(@CurrentUser() user: AuthUser, @Req() req: HttpRequest): Promise<ExtensionTokenResponse> {
    if (req.authScope) throw new ForbiddenException('Sign in on the web app to create an extension token');
    return this.auth.issueExtensionToken(user);
  }

  @Post('consent')
  @HttpCode(200)
  @UseGuards(JwtAuthGuard)
  consent(@CurrentUser() user: AuthUser, @Body() body: unknown): Promise<AuthMeResponse> {
    const parsed = AcceptConsentRequestSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException({
        message: 'consentVersion is required',
        issues: parsed.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
      });
    }
    return this.auth.acceptConsent(user.id, parsed.data.consentVersion);
  }

  @Post('logout')
  @HttpCode(200)
  logout(@Res({ passthrough: true }) res: HttpResponse): { loggedOut: true } {
    res.setHeader('Set-Cookie', this.cookie(SESSION_COOKIE, '', { path: '/', maxAge: 0 }));
    return { loggedOut: true };
  }

  private sessionCookie(result: LoginResult): string {
    const maxAge = Math.max(0, Math.floor((result.session.expiresAt.getTime() - Date.now()) / 1000));
    return this.cookie(SESSION_COOKIE, result.session.token, { path: '/', maxAge });
  }

  private cookie(name: string, value: string, opts: { path: string; maxAge: number }): string {
    return serialize(name, value, {
      httpOnly: true,
      sameSite: 'lax',
      secure: this.settings.production,
      path: opts.path,
      maxAge: opts.maxAge,
    });
  }
}

function safeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  return ab.length === bb.length && timingSafeEqual(ab, bb);
}

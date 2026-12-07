import {
  createParamDecorator,
  ForbiddenException,
  Injectable,
  SetMetadata,
  UnauthorizedException,
  type CanActivate,
  type ExecutionContext,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { EXTENSION_TOKEN_SCOPE } from '@job-assistant/shared';
import { parse as parseCookie } from 'cookie';
import { PrismaService } from '../prisma/prisma.service';
import { SESSION_COOKIE, type AuthUser, type HttpRequest } from './auth.types';
import { SessionService } from './session.service';

export function extractToken(req: HttpRequest): string | null {
  const header = req.headers.authorization;
  const value = Array.isArray(header) ? header[0] : header;
  if (value !== undefined) {
    const m = /^Bearer\s+(\S+)$/i.exec(value);
    // An Authorization header that is present but malformed must not fall back to the cookie.
    return m?.[1] ?? '';
  }
  const cookieHeader = req.headers.cookie;
  const raw = Array.isArray(cookieHeader) ? cookieHeader.join('; ') : cookieHeader;
  return raw ? (parseCookie(raw)[SESSION_COOKIE] ?? null) : null;
}

const EXTENSION_ACCESSIBLE = 'auth:extension-accessible';

/**
 * Marks a route (or controller) that an extension-scoped token may call. Every other route rejects
 * extension tokens with 403, so a leaked extension token cannot reach Gmail, companies, emails and so on.
 */
export const ExtensionAccessible = (): MethodDecorator & ClassDecorator => SetMetadata(EXTENSION_ACCESSIBLE, true);

/** Accepts the HttpOnly session cookie or `Authorization: Bearer <jwt>` (extension clients). */
@Injectable()
export class JwtAuthGuard implements CanActivate {
  constructor(
    private readonly sessions: SessionService,
    private readonly prisma: PrismaService,
    private readonly reflector: Reflector,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest<HttpRequest>();
    const token = extractToken(req);
    if (!token) throw new UnauthorizedException('Authentication required');
    const { userId, scope } = await this.sessions.verifyClaims(token);
    if (scope === EXTENSION_TOKEN_SCOPE && !this.reflector.getAllAndOverride<boolean>(EXTENSION_ACCESSIBLE, [context.getHandler(), context.getClass()])) {
      throw new ForbiddenException('This token is limited to the browser extension');
    }
    const user = await this.prisma.user.findUnique({ where: { id: userId }, select: { id: true, email: true } });
    if (!user) throw new UnauthorizedException('Invalid or expired session');
    req.user = user;
    req.authScope = scope;
    return true;
  }
}

export const CurrentUser = createParamDecorator((_data: unknown, ctx: ExecutionContext): AuthUser => {
  const req = ctx.switchToHttp().getRequest<HttpRequest>();
  if (!req.user) throw new UnauthorizedException('Authentication required');
  return req.user;
});

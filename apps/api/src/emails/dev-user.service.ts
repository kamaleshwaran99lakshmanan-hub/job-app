import { Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';

export const DEV_USER_EMAIL = 'dev@local.test';

/**
 * Temporary single-user stand-in. P6 replaces this one file with the authenticated
 * user from the JWT; nothing else in the emails module knows how the user is resolved.
 */
@Injectable()
export class DevUserService {
  private cachedId: string | null = null;

  constructor(private readonly prisma: PrismaService) {}

  async getUserId(): Promise<string> {
    if (this.cachedId) return this.cachedId;
    const user = await this.prisma.user.upsert({
      where: { email: DEV_USER_EMAIL },
      update: {},
      create: { email: DEV_USER_EMAIL },
      select: { id: true },
    });
    this.cachedId = user.id;
    return user.id;
  }
}

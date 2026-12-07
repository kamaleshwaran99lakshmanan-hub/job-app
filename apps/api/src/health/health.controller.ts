import { Controller, Get, ServiceUnavailableException } from '@nestjs/common';
import { HealthResponseSchema, type HealthResponse } from '@job-assistant/shared';
import { PrismaService } from '../prisma/prisma.service';

export const DB_PROBE_TIMEOUT_MS = 2000;

@Controller('health')
export class HealthController {
  constructor(private readonly prisma: PrismaService) {}

  private body(): HealthResponse {
    return HealthResponseSchema.parse({ status: 'ok', service: 'api', timestamp: new Date().toISOString() });
  }

  /** Liveness probe: the process is up and serving. Never touches the database, so a DB blip cannot restart the app. */
  @Get('live')
  live(): HealthResponse {
    return this.body();
  }

  /**
   * Readiness probe (and the existing /health): verifies Postgres connectivity within 2 s.
   * 503 takes the replica out of rotation without killing it.
   */
  @Get()
  async check(): Promise<HealthResponse> {
    let timer: NodeJS.Timeout | undefined;
    try {
      await Promise.race([
        this.prisma.$queryRaw`SELECT 1`,
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error('database probe timed out')), DB_PROBE_TIMEOUT_MS);
        }),
      ]);
    } catch {
      throw new ServiceUnavailableException('Database unreachable');
    } finally {
      clearTimeout(timer);
    }
    return this.body();
  }

  @Get('ready')
  ready(): Promise<HealthResponse> {
    return this.check();
  }
}

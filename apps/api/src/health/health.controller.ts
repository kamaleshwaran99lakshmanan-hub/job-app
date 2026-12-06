import { Controller, Get } from '@nestjs/common';
import { HealthResponseSchema, type HealthResponse } from '@job-assistant/shared';

@Controller('health')
export class HealthController {
  @Get()
  check(): HealthResponse {
    return HealthResponseSchema.parse({
      status: 'ok',
      service: 'api',
      timestamp: new Date().toISOString(),
    });
  }
}

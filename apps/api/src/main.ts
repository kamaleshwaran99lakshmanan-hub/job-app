import { NestFactory } from '@nestjs/core';
import { ConfigService } from '@nestjs/config';
import { AppModule } from './app.module';
import { corsOriginCheck } from './config/cors';
import type { Env } from './config/env';
import { JsonLogger, wantsJsonLogs } from './observability/json-logger';
import { startTelemetry } from './observability/telemetry';

async function bootstrap(): Promise<void> {
  // Optional: only does anything when APPLICATIONINSIGHTS_CONNECTION_STRING is set.
  await startTelemetry(process.env.APPLICATIONINSIGHTS_CONNECTION_STRING);
  const app = await NestFactory.create(AppModule, wantsJsonLogs(process.env) ? { logger: new JsonLogger() } : {});
  const config = app.get<ConfigService<Env, true>>(ConfigService);
  // Lets pg-boss finish in-flight jobs and close its pool on SIGTERM/SIGINT (Container Apps sends SIGTERM).
  app.enableShutdownHooks();
  app.enableCors({ origin: corsOriginCheck(config.get('CORS_ORIGIN', { infer: true })), credentials: true });
  const port = config.get('API_PORT', { infer: true });
  // 0.0.0.0 is the default for Nest/Express; stated here because the container must not bind loopback only.
  await app.listen(port, '0.0.0.0');
  const message = `API listening on port ${port}`;
  if (wantsJsonLogs(process.env)) new JsonLogger().log(message, 'Bootstrap');
  else console.log(`API listening on http://localhost:${port}`);
}

void bootstrap();

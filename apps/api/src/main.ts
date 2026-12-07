import { NestFactory } from '@nestjs/core';
import { ConfigService } from '@nestjs/config';
import { AppModule } from './app.module';
import { corsOriginCheck } from './config/cors';
import type { Env } from './config/env';

async function bootstrap(): Promise<void> {
  const app = await NestFactory.create(AppModule);
  const config = app.get<ConfigService<Env, true>>(ConfigService);
  // Lets pg-boss finish in-flight jobs and close its pool on SIGTERM/SIGINT.
  app.enableShutdownHooks();
  app.enableCors({ origin: corsOriginCheck(config.get('CORS_ORIGIN', { infer: true })), credentials: true });
  const port = config.get('API_PORT', { infer: true });
  await app.listen(port);
  console.log(`API listening on http://localhost:${port}`);
}

void bootstrap();

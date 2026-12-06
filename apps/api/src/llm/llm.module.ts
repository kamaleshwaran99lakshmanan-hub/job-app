import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import OpenAI from 'openai';
import type { Env } from '../config/env';
import { LlmService } from './llm.service';
import { OpenAiCompatibleClient } from './openai-compatible.client';
import { LLM_CLIENT, LLM_SETTINGS, type LlmSettings } from './llm.types';

export const LLM_TIMEOUT_MS = 15_000;

@Module({
  providers: [
    {
      provide: LLM_SETTINGS,
      inject: [ConfigService],
      useFactory: (config: ConfigService<Env, true>): LlmSettings => ({
        enabled: config.get('LLM_ENABLED', { infer: true }),
        model: config.get('LLM_MODEL', { infer: true }),
        timeoutMs: LLM_TIMEOUT_MS,
      }),
    },
    {
      provide: LLM_CLIENT,
      inject: [ConfigService],
      useFactory: (config: ConfigService<Env, true>) =>
        new OpenAiCompatibleClient(
          new OpenAI({
            baseURL: config.get('LLM_BASE_URL', { infer: true }),
            apiKey: config.get('LLM_API_KEY', { infer: true }),
            timeout: LLM_TIMEOUT_MS,
            maxRetries: 0,
          }),
        ),
    },
    LlmService,
  ],
  exports: [LlmService],
})
export class LlmModule {}

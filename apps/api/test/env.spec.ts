import { describe, expect, it } from 'vitest';
import { validateEnv } from '../src/config/env';

const base = { DATABASE_URL: 'postgresql://x', API_PORT: '3001' };

describe('validateEnv', () => {
  it('defaults the OpenAI-compatible LLM settings to local Ollama', () => {
    expect(validateEnv(base)).toMatchObject({
      LLM_BASE_URL: 'http://localhost:11434/v1',
      LLM_API_KEY: 'ollama',
      LLM_MODEL: 'qwen3:8b',
      LLM_ENABLED: true,
    });
  });
  it('treats blank values like unset and parses LLM_ENABLED booleans', () => {
    expect(validateEnv({ ...base, LLM_BASE_URL: '', LLM_MODEL: '', LLM_ENABLED: '' })).toMatchObject({
      LLM_BASE_URL: 'http://localhost:11434/v1',
      LLM_MODEL: 'qwen3:8b',
      LLM_ENABLED: true,
    });
    expect(validateEnv({ ...base, LLM_ENABLED: 'false' }).LLM_ENABLED).toBe(false);
    expect(validateEnv({ ...base, LLM_ENABLED: '0' }).LLM_ENABLED).toBe(false);
  });
  it('accepts Groq-style hosted settings', () => {
    expect(validateEnv({ ...base, LLM_BASE_URL: 'https://api.groq.com/openai/v1', LLM_API_KEY: 'gsk_x', LLM_MODEL: 'llama-3.3-70b-versatile' })).toMatchObject({ LLM_API_KEY: 'gsk_x' });
  });
  it('still fails fast without DATABASE_URL or API_PORT', () => {
    expect(() => validateEnv({})).toThrow(/DATABASE_URL/);
  });
});

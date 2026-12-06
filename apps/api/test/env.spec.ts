import { describe, expect, it } from 'vitest';
import { validateEnv } from '../src/config/env';

const base = { DATABASE_URL: 'postgresql://x', API_PORT: '3001', JWT_SECRET: 'j'.repeat(40) };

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
  it('defaults RESUME_STORAGE_DIR to .data/resumes and accepts an override', () => {
    expect(validateEnv(base).RESUME_STORAGE_DIR).toBe('.data/resumes');
    expect(validateEnv({ ...base, RESUME_STORAGE_DIR: '' }).RESUME_STORAGE_DIR).toBe('.data/resumes');
    expect(validateEnv({ ...base, RESUME_STORAGE_DIR: '/var/resumes' }).RESUME_STORAGE_DIR).toBe('/var/resumes');
  });
  it('still fails fast without DATABASE_URL or API_PORT', () => {
    expect(() => validateEnv({})).toThrow(/DATABASE_URL/);
  });

  it('requires a JWT_SECRET of at least 32 characters', () => {
    const { JWT_SECRET: _omit, ...withoutSecret } = base;
    expect(() => validateEnv(withoutSecret)).toThrow(/JWT_SECRET/);
    expect(() => validateEnv({ ...base, JWT_SECRET: 'short' })).toThrow(/at least 32/);
  });

  it('defaults auth settings', () => {
    expect(validateEnv(base)).toMatchObject({
      JWT_EXPIRES_IN: '7d',
      APP_WEB_URL: 'http://localhost:5173',
      GOOGLE_REDIRECT_URI: 'http://localhost:3001/auth/google/callback',
      ALLOW_DEV_LOGIN: false,
      NODE_ENV: 'development',
    });
  });

  it('rejects ALLOW_DEV_LOGIN=true in production but allows it in development', () => {
    expect(() => validateEnv({ ...base, ALLOW_DEV_LOGIN: 'true', NODE_ENV: 'production' })).toThrow(/ALLOW_DEV_LOGIN/);
    expect(validateEnv({ ...base, ALLOW_DEV_LOGIN: 'true', NODE_ENV: 'development' }).ALLOW_DEV_LOGIN).toBe(true);
  });

  it('requires Google credentials as a pair and an encryption key alongside them', () => {
    expect(() => validateEnv({ ...base, GOOGLE_CLIENT_ID: 'id' })).toThrow(/set together/);
    expect(() => validateEnv({ ...base, GOOGLE_CLIENT_ID: 'id', GOOGLE_CLIENT_SECRET: 's' })).toThrow(/TOKEN_ENCRYPTION_KEY/);
    expect(validateEnv({ ...base, GOOGLE_CLIENT_ID: 'id', GOOGLE_CLIENT_SECRET: 's', TOKEN_ENCRYPTION_KEY: 'k' }).GOOGLE_CLIENT_ID).toBe('id');
  });

  it('defaults the queue to enabled workers in the pgboss schema and validates the schema name', () => {
    expect(validateEnv(base)).toMatchObject({ QUEUE_WORKERS_ENABLED: true, QUEUE_SCHEMA: 'pgboss' });
    expect(validateEnv({ ...base, QUEUE_WORKERS_ENABLED: 'false', QUEUE_SCHEMA: '' })).toMatchObject({ QUEUE_WORKERS_ENABLED: false, QUEUE_SCHEMA: 'pgboss' });
    expect(() => validateEnv({ ...base, QUEUE_SCHEMA: 'x; drop schema public' })).toThrow(/QUEUE_SCHEMA/);
  });
});

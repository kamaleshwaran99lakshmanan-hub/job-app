import { z } from 'zod';

/** Treat `KEY=` (empty) in .env the same as unset so defaults apply. */
function blankToUndefined<T extends z.ZodType>(schema: T) {
  return z.preprocess((v) => (v === '' ? undefined : v), schema);
}

export const EnvSchema = z
  .object({
  DATABASE_URL: z.string().min(1, 'DATABASE_URL is required'),
  API_PORT: z.coerce.number().int().positive(),
  CORS_ORIGIN: z.string().min(1).default('http://localhost:5173'),
  // OpenAI-compatible LLM (local Ollama by default; Groq or any hosted open-weight API also works).
  LLM_BASE_URL: blankToUndefined(z.string().default('http://localhost:11434/v1')),
  LLM_API_KEY: blankToUndefined(z.string().default('ollama')),
  LLM_MODEL: blankToUndefined(z.string().default('qwen3:8b')),
  LLM_ENABLED: blankToUndefined(
    z
      .enum(['true', 'false', '1', '0'])
      .default('true')
      .transform((v) => v === 'true' || v === '1'),
  ),
  TOKEN_ENCRYPTION_KEY: z.string().optional(),
  NODE_ENV: blankToUndefined(z.enum(['development', 'test', 'production']).default('development')),
  // Google OAuth (read-only Gmail). All optional: the app runs without Google credentials.
  GOOGLE_CLIENT_ID: blankToUndefined(z.string().optional()),
  GOOGLE_CLIENT_SECRET: blankToUndefined(z.string().optional()),
  GOOGLE_REDIRECT_URI: blankToUndefined(z.string().default('http://localhost:3001/auth/google/callback')),
  // Sessions.
  JWT_SECRET: z.string().min(32, 'JWT_SECRET must be at least 32 characters'),
  JWT_EXPIRES_IN: blankToUndefined(z.string().default('7d')),
  APP_WEB_URL: blankToUndefined(z.string().default('http://localhost:5173')),
  // Background queue (pg-boss in its own Postgres schema; no Redis).
  QUEUE_WORKERS_ENABLED: blankToUndefined(
    z
      .enum(['true', 'false', '1', '0'])
      .default('true')
      .transform((v) => v === 'true' || v === '1'),
  ),
  QUEUE_SCHEMA: blankToUndefined(
    z
      .string()
      .regex(/^[a-z_][a-z0-9_]{0,62}$/, 'QUEUE_SCHEMA must be a lowercase SQL identifier')
      .default('pgboss'),
  ),
  // Public base URL of this API; used to build the absolute signed resume URLs handed to the extension.
  API_PUBLIC_URL: blankToUndefined(z.string().url().optional()),
  // Where uploaded resume PDFs are kept (local disk; relative paths resolve from the API's working directory).
  RESUME_STORAGE_DIR: blankToUndefined(z.string().default('.data/resumes')),
  ALLOW_DEV_LOGIN: blankToUndefined(
    z
      .enum(['true', 'false', '1', '0'])
      .default('false')
      .transform((v) => v === 'true' || v === '1'),
  ),
  })
  .superRefine((env, ctx) => {
    if (env.ALLOW_DEV_LOGIN && env.NODE_ENV === 'production') {
      ctx.addIssue({ code: 'custom', path: ['ALLOW_DEV_LOGIN'], message: 'ALLOW_DEV_LOGIN must not be enabled when NODE_ENV=production' });
    }
    if ((env.GOOGLE_CLIENT_ID || env.GOOGLE_CLIENT_SECRET) && !(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET)) {
      ctx.addIssue({ code: 'custom', path: ['GOOGLE_CLIENT_SECRET'], message: 'GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET must be set together' });
    }
    if (env.GOOGLE_CLIENT_ID && !env.TOKEN_ENCRYPTION_KEY) {
      ctx.addIssue({ code: 'custom', path: ['TOKEN_ENCRYPTION_KEY'], message: 'TOKEN_ENCRYPTION_KEY is required when Google OAuth is configured' });
    }
  });

export type Env = z.infer<typeof EnvSchema>;

export function validateEnv(config: Record<string, unknown>): Env {
  const result = EnvSchema.safeParse(config);
  if (!result.success) {
    const issues = result.error.issues
      .map((i) => `  - ${i.path.join('.') || '(root)'}: ${i.message}`)
      .join('\n');
    throw new Error(`Invalid environment configuration:\n${issues}`);
  }
  return result.data;
}

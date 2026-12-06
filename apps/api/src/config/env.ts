import { z } from 'zod';

/** Treat `KEY=` (empty) in .env the same as unset so defaults apply. */
function blankToUndefined<T extends z.ZodType>(schema: T) {
  return z.preprocess((v) => (v === '' ? undefined : v), schema);
}

export const EnvSchema = z.object({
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

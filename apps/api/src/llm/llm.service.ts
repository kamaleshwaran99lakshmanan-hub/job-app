import { Inject, Injectable } from '@nestjs/common';
import { z } from 'zod';
import {
  LLM_CLIENT,
  LLM_SETTINGS,
  LlmError,
  LlmHttpError,
  type ChatCompletionClient,
  type ChatMessage,
  type LlmSettings,
} from './llm.types';

const TEMPERATURE = 0.1;

/** Removes reasoning-model <think> blocks, then code fences, then any prose around the JSON object. */
export function extractJsonText(raw: string): string {
  let text = raw.replace(/<think>[\s\S]*?<\/think>/gi, '').replace(/^[\s\S]*<\/think>/i, '').trim();
  const fenced = /```(?:json)?\s*([\s\S]*?)\s*```/i.exec(text);
  if (fenced?.[1]) text = fenced[1].trim();
  if (!text.startsWith('{')) {
    const start = text.indexOf('{');
    const end = text.lastIndexOf('}');
    if (start !== -1 && end > start) text = text.slice(start, end + 1);
  }
  return text;
}

export function stripThinking(raw: string): string {
  return raw.replace(/<think>[\s\S]*?<\/think>/gi, '').replace(/^[\s\S]*<\/think>/i, '').trim();
}

export interface GenerateJsonInput<T extends z.ZodType> {
  system: string;
  user: string;
  schemaName: string;
  schema: T;
}

@Injectable()
export class LlmService {
  constructor(
    @Inject(LLM_CLIENT) private readonly client: ChatCompletionClient,
    @Inject(LLM_SETTINGS) private readonly settings: LlmSettings,
  ) {}

  get enabled(): boolean {
    return this.settings.enabled;
  }

  /**
   * Structured JSON with open-model resilience: json_schema first, a single json_object fallback
   * when the provider answers 400, then <think>/fence stripping and strict Zod validation.
   */
  async generateJson<T extends z.ZodType>(input: GenerateJsonInput<T>): Promise<z.infer<T>> {
    const signal = this.start();
    const jsonSchema = toJsonSchema(input.schema);

    let raw: string;
    try {
      raw = await this.call(
        [{ role: 'system', content: input.system }, { role: 'user', content: input.user }],
        { type: 'json_schema', json_schema: { name: input.schemaName, strict: true, schema: jsonSchema } },
        signal,
      );
    } catch (err) {
      if (!(err instanceof LlmError && err.reason === 'http' && err.status === 400)) throw err;
      raw = await this.call(
        [
          {
            role: 'system',
            content: `${input.system}\n\nRespond with a single JSON object that conforms exactly to this JSON Schema, with no extra text:\n${JSON.stringify(jsonSchema)}`,
          },
          { role: 'user', content: input.user },
        ],
        { type: 'json_object' },
        signal,
      );
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(extractJsonText(raw));
    } catch {
      throw new LlmError('invalid_output', 'LLM returned non-JSON output');
    }
    const result = input.schema.safeParse(parsed);
    if (!result.success) {
      throw new LlmError('invalid_output', `LLM JSON failed validation: ${result.error.issues[0]?.path.join('.') ?? 'root'}`);
    }
    return result.data;
  }

  /** Plain text completion (reasoning blocks stripped). */
  async generateText(input: { system: string; user: string }): Promise<string> {
    const signal = this.start();
    const raw = await this.call(
      [{ role: 'system', content: input.system }, { role: 'user', content: input.user }],
      undefined,
      signal,
    );
    const text = stripThinking(raw).replace(/\s+/g, ' ').trim();
    if (!text) throw new LlmError('invalid_output', 'LLM returned an empty response');
    return text;
  }

  private start(): AbortSignal {
    if (!this.settings.enabled) throw new LlmError('disabled', 'LLM is disabled (LLM_ENABLED=false)');
    return AbortSignal.timeout(this.settings.timeoutMs);
  }

  private async call(
    messages: ChatMessage[],
    response_format: Parameters<ChatCompletionClient['complete']>[0]['response_format'],
    signal: AbortSignal,
  ): Promise<string> {
    try {
      return await this.client.complete(
        { model: this.settings.model, temperature: TEMPERATURE, messages, ...(response_format ? { response_format } : {}) },
        { signal },
      );
    } catch (err) {
      if (err instanceof LlmHttpError) throw new LlmError('http', `LLM provider returned HTTP ${err.status}: ${err.message}`, err.status);
      if (signal.aborted || (err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError' || /timed? ?out/i.test(err.message)))) {
        throw new LlmError('timeout', `LLM request timed out after ${this.settings.timeoutMs}ms`);
      }
      throw new LlmError('unavailable', `LLM unreachable: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
}

function toJsonSchema(schema: z.ZodType): Record<string, unknown> {
  const { $schema: _ignored, ...rest } = z.toJSONSchema(schema) as Record<string, unknown>;
  return rest;
}

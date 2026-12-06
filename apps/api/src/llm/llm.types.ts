export interface ChatMessage {
  role: 'system' | 'user';
  content: string;
}

export type ResponseFormat =
  | { type: 'json_schema'; json_schema: { name: string; strict: true; schema: Record<string, unknown> } }
  | { type: 'json_object' };

export interface ChatRequest {
  model: string;
  temperature: number;
  messages: ChatMessage[];
  response_format?: ResponseFormat;
}

/** Thin seam over any OpenAI-compatible /v1/chat/completions endpoint. Mocked in tests. */
export interface ChatCompletionClient {
  complete(request: ChatRequest, options: { signal: AbortSignal }): Promise<string>;
}

export const LLM_CLIENT = Symbol('LLM_CLIENT');
export const LLM_SETTINGS = Symbol('LLM_SETTINGS');

export interface LlmSettings {
  enabled: boolean;
  model: string;
  timeoutMs: number;
}

/** The provider rejected the request with an HTTP status (e.g. 400 for unsupported json_schema). */
export class LlmHttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = 'LlmHttpError';
  }
}

/** The LLM could not be used (disabled, unreachable, timed out, provider error, bad output). Never fatal. */
export class LlmError extends Error {
  constructor(
    readonly reason: 'disabled' | 'unavailable' | 'timeout' | 'http' | 'invalid_output',
    message: string,
    readonly status?: number,
  ) {
    super(message);
    this.name = 'LlmError';
  }
}

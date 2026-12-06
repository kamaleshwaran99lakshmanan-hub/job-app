import OpenAI from 'openai';
import { LlmHttpError, type ChatCompletionClient, type ChatRequest } from './llm.types';

/** OpenAI SDK pointed at any OpenAI-compatible server (Ollama, Groq, vLLM, ...). */
export class OpenAiCompatibleClient implements ChatCompletionClient {
  constructor(private readonly openai: OpenAI) {}

  async complete(request: ChatRequest, options: { signal: AbortSignal }): Promise<string> {
    try {
      const res = await this.openai.chat.completions.create(
        {
          model: request.model,
          temperature: request.temperature,
          messages: request.messages,
          ...(request.response_format ? { response_format: request.response_format } : {}),
        },
        { signal: options.signal },
      );
      return res.choices[0]?.message?.content ?? '';
    } catch (err) {
      if (err instanceof OpenAI.APIError && typeof err.status === 'number') {
        throw new LlmHttpError(err.status, err.message);
      }
      throw err;
    }
  }
}

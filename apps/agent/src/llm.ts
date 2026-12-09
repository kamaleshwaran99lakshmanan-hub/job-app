import { z } from 'zod';

export interface LlmSettings {
  baseUrl: string;
  model: string;
  timeoutMs: number;
}

/** Talks to a local OpenAI-compatible server (Ollama by default). Nothing leaves this machine. */
export class LocalLlm {
  constructor(private readonly s: LlmSettings) {}

  /** Is the server up and is the model pulled? Returns a message to show the user, or null when fine. */
  async problem(): Promise<string | null> {
    try {
      const res = await fetch(`${this.s.baseUrl.replace(/\/v1\/?$/, '')}/api/tags`, { signal: AbortSignal.timeout(4000) });
      if (!res.ok) return `Local model server answered HTTP ${res.status}.`;
      const body = (await res.json()) as { models?: Array<{ name: string }> };
      const names = (body.models ?? []).map((m) => m.name);
      if (!names.some((n) => n === this.s.model || n.startsWith(`${this.s.model}:`) || this.s.model.startsWith(n))) {
        return `Model "${this.s.model}" is not downloaded. Run: ollama pull ${this.s.model}`;
      }
      return null;
    } catch {
      return 'Cannot reach the local model server. Start Ollama (open the Ollama app, or run: ollama serve).';
    }
  }

  async json<T>(schema: z.ZodType<T>, system: string, user: string): Promise<T> {
    let lastError = 'no response';
    for (let attempt = 0; attempt < 2; attempt++) {
      const res = await fetch(`${this.s.baseUrl}/chat/completions`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: 'Bearer local' },
        body: JSON.stringify({
          model: this.s.model,
          temperature: 0,
          response_format: { type: 'json_object' },
          messages: [
            { role: 'system', content: `${system}\n/no_think` },
            { role: 'user', content: user },
          ],
        }),
        signal: AbortSignal.timeout(this.s.timeoutMs),
      });
      if (!res.ok) throw new Error(`Local model returned HTTP ${res.status}`);
      const data = (await res.json()) as { choices?: Array<{ message?: { content?: string } }> };
      const content = data.choices?.[0]?.message?.content ?? '';
      const parsed = extractJson(content);
      const checked = schema.safeParse(parsed);
      if (checked.success) return checked.data;
      lastError = checked.error.message.slice(0, 200);
    }
    throw new Error(`Local model gave an unusable answer: ${lastError}`);
  }
}

/** Models sometimes wrap JSON in <think> blocks or code fences; take the first balanced object. */
export function extractJson(content: string): unknown {
  const cleaned = content.replace(/<think>[\s\S]*?<\/think>/g, '').replace(/```(?:json)?/g, '');
  const start = cleaned.indexOf('{');
  if (start < 0) return null;
  let depth = 0;
  let inString = false;
  for (let i = start; i < cleaned.length; i++) {
    const c = cleaned[i];
    if (inString) {
      if (c === '\\') i++;
      else if (c === '"') inString = false;
    } else if (c === '"') inString = true;
    else if (c === '{') depth++;
    else if (c === '}' && --depth === 0) {
      try {
        return JSON.parse(cleaned.slice(start, i + 1));
      } catch {
        return null;
      }
    }
  }
  return null;
}

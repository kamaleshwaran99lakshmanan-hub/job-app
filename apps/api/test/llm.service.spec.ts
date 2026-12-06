import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { LlmService, extractJsonText, stripThinking } from '../src/llm/llm.service';
import {
  LlmError,
  LlmHttpError,
  type ChatCompletionClient,
  type ChatRequest,
} from '../src/llm/llm.types';

const Schema = z.object({ name: z.string(), count: z.number() });
const settings = { enabled: true, model: 'qwen3:8b', timeoutMs: 15_000 };

function client(behavior: (req: ChatRequest, n: number) => string | Promise<string>) {
  const calls: ChatRequest[] = [];
  const c: ChatCompletionClient = {
    async complete(req) {
      calls.push(req);
      return behavior(req, calls.length);
    },
  };
  return { c, calls };
}
const run = (c: ChatCompletionClient, s = settings) =>
  new LlmService(c, s).generateJson({ system: 'sys', user: 'usr', schemaName: 'thing', schema: Schema });

describe('extractJsonText / stripThinking', () => {
  it('strips <think> blocks and markdown fences', () => {
    expect(JSON.parse(extractJsonText('<think>\nhmm {"x":1}\n</think>\n```json\n{"name":"a","count":2}\n```'))).toEqual({ name: 'a', count: 2 });
  });
  it('recovers JSON surrounded by prose and drops an unclosed leading think block', () => {
    expect(JSON.parse(extractJsonText('Sure! Here you go: {"name":"a","count":2} Hope that helps'))).toEqual({ name: 'a', count: 2 });
    expect(stripThinking('<think>secret</think>Answer')).toBe('Answer');
  });
});

describe('LlmService.generateJson', () => {
  it('requests strict json_schema at temperature 0.1 and validates with Zod', async () => {
    const { c, calls } = client(() => '{"name":"ok","count":3}');
    await expect(run(c)).resolves.toEqual({ name: 'ok', count: 3 });
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ model: 'qwen3:8b', temperature: 0.1 });
    const rf = calls[0]?.response_format;
    expect(rf).toMatchObject({ type: 'json_schema', json_schema: { name: 'thing', strict: true } });
    expect(JSON.stringify(rf)).toContain('"additionalProperties":false');
  });

  it('cleans <think> blocks and code fences from reasoning-model output', async () => {
    const { c } = client(() => '<think>Let me reason about {"fake":true}</think>\n```json\n{"name":"qwen","count":8}\n```');
    await expect(run(c)).resolves.toEqual({ name: 'qwen', count: 8 });
  });

  it('falls back once to json_object (schema in the system prompt) when json_schema returns HTTP 400', async () => {
    const { c, calls } = client((req) => {
      if (req.response_format?.type === 'json_schema') throw new LlmHttpError(400, 'response_format unsupported');
      return '{"name":"fallback","count":1}';
    });
    await expect(run(c)).resolves.toEqual({ name: 'fallback', count: 1 });
    expect(calls).toHaveLength(2);
    expect(calls[1]?.response_format).toEqual({ type: 'json_object' });
    expect(calls[1]?.messages[0]?.content).toContain('JSON Schema');
    expect(calls[1]?.messages[0]?.content).toContain('"count"');
  });

  it('does not retry on other HTTP errors', async () => {
    const { c, calls } = client(() => {
      throw new LlmHttpError(500, 'boom');
    });
    await expect(run(c)).rejects.toMatchObject({ reason: 'http', status: 500 });
    expect(calls).toHaveLength(1);
  });

  it('maps unreachable servers to LlmError(unavailable)', async () => {
    const { c } = client(() => {
      throw new Error('connect ECONNREFUSED 127.0.0.1:11434');
    });
    await expect(run(c)).rejects.toMatchObject({ reason: 'unavailable' });
  });

  it('enforces the timeout via AbortSignal', async () => {
    const hang: ChatCompletionClient = {
      complete: (_req, { signal }) =>
        new Promise((_resolve, reject) => signal.addEventListener('abort', () => reject(signal.reason))),
    };
    await expect(run(hang, { ...settings, timeoutMs: 40 })).rejects.toMatchObject({ reason: 'timeout' });
  });

  it('rejects non-JSON and schema-invalid output with LlmError(invalid_output)', async () => {
    await expect(run(client(() => 'not json at all').c)).rejects.toMatchObject({ reason: 'invalid_output' });
    await expect(run(client(() => '{"name":"x","count":"many"}').c)).rejects.toMatchObject({ reason: 'invalid_output' });
  });

  it('is a clean no-op error when disabled and never calls the provider', async () => {
    const { c, calls } = client(() => '{}');
    await expect(run(c, { ...settings, enabled: false })).rejects.toBeInstanceOf(LlmError);
    expect(calls).toHaveLength(0);
  });
});

describe('LlmService.generateText', () => {
  it('strips <think> blocks and collapses whitespace', async () => {
    const { c, calls } = client(() => '<think>internal</think>\n  Two   sentences here.\nDone.');
    await expect(new LlmService(c, settings).generateText({ system: 's', user: 'u' })).resolves.toBe('Two sentences here. Done.');
    expect(calls[0]?.response_format).toBeUndefined();
  });
  it('rejects an empty answer', async () => {
    await expect(new LlmService(client(() => '<think>only</think>').c, settings).generateText({ system: 's', user: 'u' })).rejects.toMatchObject({ reason: 'invalid_output' });
  });
});

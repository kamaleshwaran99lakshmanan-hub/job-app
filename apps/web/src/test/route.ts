import { vi } from 'vitest';
import { HEALTH, jsonResponse } from './fixtures';

export type Handler = (path: string, init?: RequestInit) => Response | Promise<Response>;

/**
 * Stubs global fetch with path-prefix routes ("METHOD /path" or "/path"). /health always answers.
 * A route may be a function so tests can return different answers over time.
 */
export function route(handlers: Record<string, Handler>) {
  const fn = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input).replace(/^https?:\/\/[^/]+/, '');
    if (path === '/health') return jsonResponse(HEALTH);
    const method = (init?.method ?? 'GET').toUpperCase();
    const key =
      Object.keys(handlers).find((k) => k.startsWith(`${method} `) && path.startsWith(k.slice(method.length + 1))) ??
      Object.keys(handlers).find((k) => !/^[A-Z]+ /.test(k) && path.startsWith(k));
    if (!key) throw new Error(`unrouted ${method} ${path}`);
    return (handlers[key] as Handler)(path, init);
  });
  vi.stubGlobal('fetch', fn);
  return fn;
}

export const callsTo = (fn: ReturnType<typeof route>, method: string, prefix: string) =>
  fn.mock.calls.filter(([u, i]) => String(u).replace(/^https?:\/\/[^/]+/, '').startsWith(prefix) && ((i as RequestInit | undefined)?.method ?? 'GET').toUpperCase() === method);

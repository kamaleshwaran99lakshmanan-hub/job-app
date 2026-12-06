import { useEffect, useState } from 'react';
import { HealthResponseSchema, type HealthResponse } from '@job-assistant/shared';

type State =
  | { kind: 'loading' }
  | { kind: 'ok'; data: HealthResponse }
  | { kind: 'error'; message: string };

const API_URL = import.meta.env.VITE_API_URL;

export function App() {
  const [state, setState] = useState<State>({ kind: 'loading' });

  useEffect(() => {
    const controller = new AbortController();
    (async () => {
      try {
        const res = await fetch(`${API_URL}/health`, { signal: controller.signal });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = HealthResponseSchema.parse(await res.json());
        setState({ kind: 'ok', data });
      } catch (err) {
        if (controller.signal.aborted) return;
        setState({ kind: 'error', message: err instanceof Error ? err.message : String(err) });
      }
    })();
    return () => controller.abort();
  }, []);

  return (
    <main style={{ fontFamily: 'system-ui, sans-serif', maxWidth: 480, margin: '4rem auto', padding: '0 1rem' }}>
      <h1>Job Application Assistant</h1>
      <h2>API status</h2>
      {state.kind === 'loading' && <p>Checking…</p>}
      {state.kind === 'error' && <p style={{ color: '#b00020' }}>API unreachable: {state.message}</p>}
      {state.kind === 'ok' && (
        <dl>
          <dt>Status</dt>
          <dd style={{ color: '#0a7d33' }}>{state.data.status}</dd>
          <dt>Service</dt>
          <dd>{state.data.service}</dd>
          <dt>Timestamp</dt>
          <dd>{state.data.timestamp}</dd>
        </dl>
      )}
    </main>
  );
}

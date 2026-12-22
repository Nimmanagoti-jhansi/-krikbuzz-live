import { useEffect, useState } from 'react';
import type { HealthResponse } from '@krikbuzz/shared';
import { API_URL } from './lib/config';

type ApiState = 'checking' | 'ok' | 'down';

/**
 * Phase 1 placeholder: proves the client can reach the API end to end
 * (CORS, env config, deploy wiring). Replaced by the match centre in Phase 9.
 */
export function App() {
  const [api, setApi] = useState<ApiState>('checking');

  useEffect(() => {
    const controller = new AbortController();
    fetch(`${API_URL}/api/health`, { signal: controller.signal })
      .then((r) => (r.ok ? (r.json() as Promise<HealthResponse>) : Promise.reject(new Error(String(r.status)))))
      .then((body) => setApi(body.status === 'ok' ? 'ok' : 'down'))
      .catch((err: unknown) => {
        if (controller.signal.aborted) return;
        console.error('Health check failed:', err);
        setApi('down');
      });
    return () => controller.abort();
  }, []);

  const label = { checking: 'Checking API…', ok: 'API online', down: 'API unreachable' }[api];
  const dot = { checking: 'bg-yellow-400', ok: 'bg-live', down: 'bg-red-500' }[api];

  return (
    <main className="mx-auto flex min-h-screen max-w-md flex-col items-center justify-center gap-4 p-6">
      <h1 className="text-3xl font-bold tracking-tight">Krikbuzz Live</h1>
      <p role="status" aria-live="polite" className="flex items-center gap-2 text-sm text-slate-300">
        <span className={`h-2.5 w-2.5 rounded-full ${dot}`} aria-hidden="true" />
        {label}
      </p>
    </main>
  );
}

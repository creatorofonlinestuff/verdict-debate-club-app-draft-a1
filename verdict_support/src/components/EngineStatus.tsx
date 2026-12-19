import { useEffect, useState } from 'react';

// Live health for the polyglot runtimes. TS is always available (it is the
// app); the Go and Python functions are probed directly and fall back to the
// TypeScript mirrors in local development where they are not deployed.

type EngineState = 'checking' | 'ready' | 'fallback';

async function probe(url: string): Promise<{ state: EngineState; detail: string }> {
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(2500), headers: { accept: 'application/json' } });
    if (!response.ok) return { state: 'fallback', detail: `HTTP ${response.status}` };
    const data = await response.json() as { ok?: boolean; engine?: string };
    return data?.ok ? { state: 'ready', detail: data.engine ?? 'ready' } : { state: 'fallback', detail: 'unexpected reply' };
  } catch {
    return { state: 'fallback', detail: 'not deployed here' };
  }
}

export function EngineStatus() {
  const [health, setHealth] = useState<{ go: EngineState; python: EngineState; detail: { go: string; python: string } }>({
    go: 'checking', python: 'checking', detail: { go: 'checking…', python: 'checking…' },
  });

  useEffect(() => {
    let alive = true;
    void Promise.all([probe('/api/go/ballot-engine'), probe('/api/py/debate_analyzer')]).then(([go, python]) => {
      if (!alive) return;
      setHealth({ go: go.state, python: python.state, detail: { go: go.detail, python: python.detail } });
    });
    return () => { alive = false; };
  }, []);

  const badge = (label: string, state: EngineState, detail: string) => <span className={`engine-badge ${state}`} title={detail}>
    <i aria-hidden="true" />
    {label}
    <small>{state === 'ready' ? 'live' : state === 'checking' ? 'checking' : 'TS fallback'}</small>
  </span>;

  return <div className="engine-status" aria-label="Engine health">
    <span className="engine-status-label">POLYGLOT ENGINE HEALTH</span>
    {badge('TypeScript', 'ready', 'The app itself always runs.')}
    {badge('Go ballot + fingerprint', health.go, health.detail.go)}
    {badge('Python analyzer', health.python, health.detail.python)}
  </div>;
}

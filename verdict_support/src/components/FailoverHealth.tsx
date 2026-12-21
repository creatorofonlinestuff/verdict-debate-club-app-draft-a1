import { useEffect, useMemo, useRef, useState } from 'react';
import { Activity, CloudOff, Database, RefreshCw, ShieldCheck, Zap } from 'lucide-react';
import { DualWriteFailover, MemoryQueueStorage, WriteAheadQueue, type FailoverHealth } from '../lib/failover';
import {
  GradingCache, chunkLines, decodeRubricSparse, encodeGradingStream, parseGradingStream,
  type RubricCriterion, type RubricEvaluation,
} from '../lib/grading-stream';
import { cacheCloudSession, mintOfflineToken, resolveAuthTier, type SessionCache, type SessionClaims, type TierResolution } from '../lib/auth-continuity';
import { encodeArgumentGraph, graphSummary, type ArgumentGraph, type NodeKind } from '../lib/math/argument-graph';
import { VerdictQueue, type VerdictQueueStats } from '../lib/sync/verdictQueue';
import {
  Alert, AlertDescription, AlertTitle, Badge, Card, CardContent, CardDescription, CardHeader, CardTitle, Progress,
  ScrollArea, Tabs, TabsContent, TabsList, TabsTrigger, ToastProvider, Tooltip, TooltipProvider, useToast,
} from './ui';

const DEMO_CLAIMS: SessionClaims = { sub: 'demo-student', email: 'student@verdict.local', role: 'student', displayName: 'Demo Student' };
const DEMO_MOTION = 'This House would make AI tutoring mandatory in public schools';
const SAMPLE_ARGUMENT = 'Because rural students often lack access to expert tutors, a mandatory AI tutor would close part of the opportunity gap. Even if the rollout costs more, the long-term gains outweigh the short-term spend, and the policy is reversible if the evidence turns negative.';
const RUBRIC_HASH = 'rubric-demo-v1';
const RUBRIC_IDS = ['mechanism', 'impact', 'clash', 'evidence', 'weighing', 'delivery'];

const DEMO_GRAPH: ArgumentGraph = {
  nodes: [
    { id: 'claim-1', kind: 'claim', rubricFlags: ['mechanism'], text: 'Mandatory AI tutoring closes the rural access gap.' },
    { id: 'warrant-1', kind: 'warrant', parentId: 'claim-1', rubricFlags: ['mechanism', 'impact'] },
    { id: 'ev-1', kind: 'evidence', parentId: 'warrant-1', rubricFlags: ['evidence'], citation: 'https://research.example.org/rural-tutoring' },
    { id: 'impact-1', kind: 'impact', parentId: 'warrant-1', rubricFlags: ['impact', 'weighing'] },
    { id: 'rebuttal-1', kind: 'rebuttal', parentId: 'claim-1', rubricFlags: ['clash'], citation: 'https://research.example.org/rural-tutoring' },
    { id: 'rebuttal-2', kind: 'rebuttal', parentId: 'rebuttal-1', rubricFlags: ['clash', 'unanswered'] },
    { id: 'weigh-1', kind: 'weighing', parentId: 'impact-1', rubricFlags: ['weighing', 'extension'] },
    { id: 'cross-1', kind: 'cross', parentId: 'rebuttal-2', rubricFlags: ['delivery', 'fallacy'] },
  ],
  edges: [
    { from: 'warrant-1', to: 'claim-1', relation: 'supports' },
    { from: 'ev-1', to: 'warrant-1', relation: 'cites' },
    { from: 'impact-1', to: 'warrant-1', relation: 'supports' },
    { from: 'rebuttal-1', to: 'claim-1', relation: 'attacks' },
    { from: 'rebuttal-1', to: 'ev-1', relation: 'rebuts' },
    { from: 'rebuttal-2', to: 'rebuttal-1', relation: 'attacks' },
    { from: 'weigh-1', to: 'impact-1', relation: 'supports' },
    { from: 'cross-1', to: 'rebuttal-2', relation: 'rebuts' },
  ],
};
const GRAPH_SUMMARY = graphSummary(DEMO_GRAPH);
const GRAPH_ENCODED = encodeArgumentGraph(DEMO_GRAPH);
const KIND_TONE: Record<NodeKind, 'default' | 'brand' | 'success' | 'warning' | 'danger' | 'muted' | 'outline'> = {
  claim: 'brand', warrant: 'default', impact: 'success', rebuttal: 'danger',
  evidence: 'warning', weighing: 'success', cross: 'muted', summary: 'outline',
};

const TIER_TONE: Record<TierResolution['tier'], 'success' | 'warning' | 'danger' | 'muted'> = { cloud: 'success', cache: 'warning', offline: 'danger', none: 'muted' };

function bandFor(score: number): string {
  return score >= 4 ? 'excellent' : score >= 3 ? 'secure' : 'developing';
}

const NOTES: Record<string, [weak: string, strong: string]> = {
  mechanism: ['Name the link between your policy and the outcome.', 'The warrant traces cause and effect; show where the link could break.'],
  impact: ['Quantify who is affected, how much and when.', 'The impact names a stakeholder and a bounded magnitude.'],
  clash: ['Answer the strongest opposing case, not the easiest one.', 'You engage the other bench before extending your own case.'],
  evidence: ['Say what the claim rests on and how to verify it.', 'The evidence is tied to the claim; add a source line next time.'],
  weighing: ['Compare impacts: scale, likelihood, reversibility, timeframe.', 'The comparison uses a named dimension rather than volume.'],
  delivery: ['Shorten sentences so the structure stays audible.', 'The signposting makes the structure easy to follow.'],
};

/** Deterministic local rubric so the demo grades any argument reproducibly. */
export function evaluateArgument(argument: string): RubricEvaluation {
  const text = argument.toLowerCase();
  const has = (pattern: RegExp) => pattern.test(text);
  const density = Math.min(1, Math.max(0, argument.trim().length / 700));
  const scores = [
    2.5 + (has(/because|therefore|leads to|which means|so that/) ? 1.2 : 0) + density,
    2 + (has(/(students|teachers|patients|workers|families|rural|disabled|consumers|residents)/) ? 1.2 : 0) + (has(/\d|percent|magnitude|scale/) ? 0.8 : 0),
    2 + (has(/however|although|even if|the opposition|they argue|concede/) ? 1.4 : 0) + density * 0.6,
    2 + (has(/study|data|source|evidence|survey|report/) ? 1.3 : 0) + (has(/https?:|doi:|journal/) ? 0.9 : 0),
    2 + (has(/outweigh|reversib|likelihood|short-term|long-term|on balance|compare/) ? 1.6 : 0) + density * 0.5,
    2.8 + (argument.split(/[.!?]/).filter(sentence => sentence.trim()).length > 2 ? 0.7 : 0),
  ].map(value => Math.round(Math.min(5, value) * 10) / 10);
  const criteria: RubricCriterion[] = RUBRIC_IDS.map((id, index) => ({
    id,
    score: scores[index],
    max: 5,
    band: bandFor(scores[index]),
    note: scores[index] >= 3.5 ? NOTES[id][1] : NOTES[id][0],
  }));
  const overall = Math.round((criteria.reduce((sum, criterion) => sum + criterion.score, 0) / criteria.length) * 20 * 10) / 10;
  return { rubricHash: RUBRIC_HASH, criteria, overall, confidence: Math.round((0.5 + density * 0.4) * 100) / 100 };
}

type GradingState = {
  running: boolean;
  progress: number;
  total: number;
  events: number;
  cacheHit: boolean;
  cacheMode: 'exact' | 'near' | null;
  nearDistance: number | null;
  cachedMs: number | null;
  cacheHits: number;
  nearHits: number;
  criteria: RubricCriterion[];
};

const INITIAL_GRADING: GradingState = { running: false, progress: 0, total: RUBRIC_IDS.length, events: 0, cacheHit: false, cacheMode: null, nearDistance: null, cachedMs: null, cacheHits: 0, nearHits: 0, criteria: [] };

export function FailoverHealthPanel() {
  return <ToastProvider><TooltipProvider><FailoverHealthBody /></TooltipProvider></ToastProvider>;
}

function FailoverHealthBody() {
  const { toast } = useToast();
  const outageRef = useRef(false);
  const [outage, setOutage] = useState(false);
  const [auth, setAuth] = useState<TierResolution | null>(null);
  const [health, setHealth] = useState<FailoverHealth | null>(null);
  const [lastWrite, setLastWrite] = useState('');
  const [motion, setMotion] = useState(DEMO_MOTION);
  const [argument, setArgument] = useState(SAMPLE_ARGUMENT);
  const [grading, setGrading] = useState<GradingState>(INITIAL_GRADING);
  const [wal, setWal] = useState<VerdictQueueStats | null>(null);
  const [walState, setWalState] = useState<'opening' | 'ready' | 'unavailable'>('opening');
  const walRef = useRef<VerdictQueue | null>(null);
  const walSequence = useRef(0);

  const secret = useMemo(() => {
    const bytes = new Uint8Array(32);
    if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') crypto.getRandomValues(bytes);
    else for (let index = 0; index < bytes.length; index += 1) bytes[index] = Math.floor(Math.random() * 256);
    return Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
  }, []);

  const sessionCache = useMemo<SessionCache>(() => {
    const memory = new Map<string, string>();
    const persist = (action: () => void) => { try { action(); } catch { /* storage blocked: memory only */ } };
    return {
      read: key => {
        try { return sessionStorage.getItem(key) ?? memory.get(key) ?? null; } catch { return memory.get(key) ?? null; }
      },
      write: (key, value) => {
        memory.set(key, value);
        persist(() => sessionStorage.setItem(key, value));
      },
    };
  }, []);

  const queue = useMemo(() => new WriteAheadQueue(new MemoryQueueStorage()), []);
  const adapter = useMemo(() => new DualWriteFailover({
    primary: {
      write: async operation => {
        if (outageRef.current) throw new Error('Primary database unreachable');
        return { ok: true, key: operation.idempotencyKey };
      },
    },
    replica: {
      write: async operation => {
        if (outageRef.current) throw new Error('Replica region unreachable');
        return { ok: true, key: operation.idempotencyKey };
      },
    },
  }, queue), [queue]);
  const cache = useMemo(() => new GradingCache({ maxEntries: 50, nearDuplicateDistance: 6 }), []);

  useEffect(() => {
    cacheCloudSession(sessionCache, DEMO_CLAIMS, secret);
    mintOfflineToken(sessionCache, DEMO_CLAIMS, secret);
    setAuth(resolveAuthTier({ cloudSession: DEMO_CLAIMS, cache: sessionCache, secret }));
    setHealth(adapter.health());
  }, [sessionCache, secret, adapter]);

  useEffect(() => {
    let cancelled = false;
    if (typeof indexedDB === 'undefined') {
      setWalState('unavailable');
      return;
    }
    VerdictQueue.open({ actor: 'arena-demo' })
      .then(async opened => {
        if (cancelled) { opened.close(); return; }
        walRef.current = opened;
        setWal(await opened.stats());
        setWalState('ready');
      })
      .catch(() => { if (!cancelled) setWalState('unavailable'); });
    return () => {
      cancelled = true;
      walRef.current?.close();
      walRef.current = null;
    };
  }, []);

  async function appendToWal() {
    const opened = walRef.current;
    if (!opened) return;
    walSequence.current += 1;
    const entry = await opened.append('submission', { motion: motion.trim().slice(0, 120), round: walSequence.current });
    setWal(await opened.stats());
    toast({ title: 'Round written to the WAL', description: `${entry.id.slice(0, 12)}… · idem ${entry.idempotencyKey.slice(0, 14)}…`, tone: 'success' });
  }

  async function acknowledgeOldest() {
    const opened = walRef.current;
    if (!opened) return;
    const next = (await opened.list()).find(entry => entry.status === 'pending');
    if (!next) {
      toast({ title: 'Nothing to acknowledge', description: 'The durable queue has no pending entry.', tone: 'warning' });
      return;
    }
    await opened.acknowledge(next.id);
    setWal(await opened.stats());
    toast({ title: 'Submission acknowledged', description: `${next.id.slice(0, 12)}… is terminal but stays for idempotency.`, tone: 'success' });
  }

  async function verifyWal() {
    const opened = walRef.current;
    if (!opened) return;
    const result = await opened.verify();
    setWal(await opened.stats());
    toast({
      title: result.ok ? 'Merkle root verified' : 'WAL verification failed',
      description: `${result.checked} ops checked · ${result.corrupt.length} corrupt · root ${result.root.slice(0, 12)}…`,
      tone: result.ok ? 'success' : 'danger',
    });
  }

  function toggleOutage() {
    const next = !outage;
    outageRef.current = next;
    setOutage(next);
    const resolved = resolveAuthTier({ cloudSession: next ? null : DEMO_CLAIMS, cache: sessionCache, secret });
    setAuth(resolved);
    setHealth(adapter.health());
    toast({
      title: next ? 'Providers simulated down' : 'Providers restored',
      description: next ? `Auth continues at the ${resolved.tier.toUpperCase()} tier; writes queue locally.` : 'Cloud auth and dual-write are reachable again.',
      tone: next ? 'warning' : 'success',
    });
  }

  async function submitGrade() {
    const payload = { motion: motion.trim().slice(0, 300), argument: argument.trim().slice(0, 400) };
    const result = await adapter.submit('grade', payload);
    setLastWrite(`Grade via ${result.via} · key ${result.idempotencyKey.slice(0, 14)}…`);
    setHealth(adapter.health());
    toast({
      title: result.via === 'queued' ? 'Grade queued locally' : `Grade accepted via ${result.via}`,
      description: result.via === 'queued' ? 'The write-ahead log holds it until a database answers; nothing is lost.' : `Idempotency key ${result.idempotencyKey.slice(0, 18)}…`,
      tone: result.via === 'queued' ? 'warning' : 'success',
    });
  }

  async function replayQueue() {
    const result = await adapter.flush();
    setLastWrite(`Replayed ${result.synced} write${result.synced === 1 ? '' : 's'} · ${result.remaining} still queued`);
    setHealth(adapter.health());
    toast({
      title: result.synced ? `${result.synced} write${result.synced === 1 ? '' : 's'} replayed` : 'Replay deferred',
      description: result.remaining ? `${result.remaining} still queued; the next attempt waits for the backoff window.` : 'The write-ahead queue is empty.',
      tone: result.synced ? 'success' : 'warning',
    });
  }

  async function gradeArgument() {
    if (grading.running) return;
    const text = argument.trim();
    if (text.length < 20) {
      toast({ title: 'Write a little more', description: 'At least a short argument is needed before grading.', tone: 'warning' });
      return;
    }
    const evaluation = evaluateArgument(text);
    const started = performance.now();
    const resolved = cache.resolve(text, evaluation.rubricHash);
    if (resolved) {
      const elapsed = Math.round((performance.now() - started) * 100) / 100;
      const stats = cache.stats();
      setGrading(current => ({
        ...current, running: false, cacheHit: true, cacheMode: resolved.mode,
        nearDistance: resolved.mode === 'near' ? resolved.distance : null, cachedMs: elapsed,
        cacheHits: stats.hits, nearHits: stats.nearHits, criteria: resolved.evaluation.criteria,
        progress: resolved.evaluation.criteria.length, total: resolved.evaluation.criteria.length,
      }));
      toast({
        title: resolved.mode === 'near' ? `Near-duplicate · ${resolved.distance} bit${resolved.distance === 1 ? '' : 's'}` : 'Cache hit · 0 model tokens',
        description: resolved.mode === 'near'
          ? 'SimHash matched an edited argument to a cached rubric; no model call was made.'
          : `SHA-256(normalised argument + rubric) resolved in ${elapsed}ms.`,
        tone: 'success',
      });
      return;
    }
    setGrading({ ...INITIAL_GRADING, running: true, total: evaluation.criteria.length, cacheHits: cache.stats().hits });
    const ids = evaluation.criteria.map(criterion => criterion.id);
    let updates = 0;
    let events = 0;
    for await (const event of parseGradingStream(chunkLines(encodeGradingStream(evaluation, { steps: 5 }), 36, 22))) {
      events += 1;
      if (event.type === 'update') {
        updates += 1;
        const decoded = decodeRubricSparse(event.sparse, ids);
        setGrading(current => ({ ...current, progress: decoded.criteria.length, events, criteria: decoded.criteria }));
      } else if (event.type === 'error') {
        toast({ title: 'Stream frame rejected', description: event.message, tone: 'danger' });
      }
    }
    cache.set(text, evaluation.rubricHash, evaluation);
    const stats = cache.stats();
    setGrading(current => ({ ...current, running: false, events, cacheHit: false, cacheMode: null, nearDistance: null, progress: evaluation.criteria.length, cacheHits: stats.hits, nearHits: stats.nearHits }));
    toast({ title: 'Rubric stream complete', description: `${updates} sparse delta frames · re-grade to see the cache resolve.`, tone: 'success' });
  }

  const stats = health ?? adapter.health();
  const cachePercent = grading.total > 0 ? Math.round((grading.progress / grading.total) * 100) : 0;
  return <section className="arena-panel arena-failover-panel" aria-labelledby="failoverTitle">
    <div className="surface-heading">
      <div>
        <p className="eyebrow"><ShieldCheck size={11} /> FAILOVER &amp; GRADING HEALTH</p>
        <h2 id="failoverTitle">Fast when it can, durable when it can&apos;t.</h2>
        <p>Three-tier auth, write-ahead sync and a streaming rubric grader - degraded modes stay visible instead of failing silently.</p>
      </div>
      <Badge tone={outage ? 'warning' : 'success'}>{outage ? 'SIMULATED OUTAGE' : 'HEALTHY'}</Badge>
    </div>
    <Tabs defaultValue="sync">
      <TabsList className="arena-failover-tabs" aria-label="Failover sections">
        <TabsTrigger value="sync"><Database size={12} />Auth &amp; sync</TabsTrigger>
        <TabsTrigger value="grading"><Zap size={12} />Grade argument</TabsTrigger>
      </TabsList>

      <TabsContent value="sync">
        <div className="failover-grid">
          <Card>
            <CardHeader>
              <CardTitle>Auth tier</CardTitle>
              <Badge tone={auth ? TIER_TONE[auth.tier] : 'muted'}>{(auth?.tier ?? 'none').toUpperCase()}</Badge>
            </CardHeader>
            <CardContent>
              <p>{auth?.reason ?? 'Resolving the session…'}</p>
              {auth?.readOnly && <Alert tone="warning">
                <AlertTitle>Offline session</AlertTitle>
                <AlertDescription>Read-only: submissions wait in the write-ahead queue until the provider returns.</AlertDescription>
              </Alert>}
              {auth?.tier === 'cache' && <Alert tone="info">
                <AlertTitle>Signed local session</AlertTitle>
                <AlertDescription>Cloud auth is unreachable; the cached JWT keeps you signed in and writable.</AlertDescription>
              </Alert>}
              {auth?.canPromote && <small>Cloud recovery will promote and refresh this session.</small>}
            </CardContent>
          </Card>
          <Card>
            <CardHeader>
              <CardTitle>Database mode</CardTitle>
              <Badge tone={stats.mode === 'primary' ? 'success' : stats.mode === 'queued' ? 'danger' : 'warning'}>{stats.mode.toUpperCase()}</Badge>
            </CardHeader>
            <CardContent>
              <p>{stats.pending} queued · {stats.dead} dead · {stats.replays} replayed</p>
              <Tooltip label={`Sparse Merkle root ${stats.merkleRoot}`}>
                <small className="failover-hash" tabIndex={0}>Merkle {stats.merkleRoot.slice(0, 16)}…</small>
              </Tooltip>
              {stats.nextRetryAt !== null && <small>Next retry in {Math.max(0, Math.ceil((stats.nextRetryAt - Date.now()) / 1000))}s</small>}
            </CardContent>
          </Card>
        </div>
        <Card>
          <CardHeader>
            <CardTitle>Fault controls</CardTitle>
            <CardDescription>Toggle the upstream providers, submit a grade, then replay the queue.</CardDescription>
          </CardHeader>
          <CardContent>
            <div className="ri-actions">
              <button type="button" className="button secondary" onClick={toggleOutage}><CloudOff size={14} />{outage ? 'Restore providers' : 'Simulate outage'}</button>
              <button type="button" className="button secondary" onClick={() => void submitGrade()}><Database size={14} />Submit a grade</button>
              <button type="button" className="button secondary" onClick={() => void replayQueue()}><RefreshCw size={14} />Replay queue</button>
            </div>
            {lastWrite && <p className="ri-note" role="status">{lastWrite}</p>}
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle>IndexedDB WAL</CardTitle>
            <Badge tone={walState === 'ready' ? 'success' : walState === 'opening' ? 'muted' : 'danger'}>{walState.toUpperCase()}</Badge>
          </CardHeader>
          <CardContent>
            {wal ? <>
              <p>{wal.total} {wal.total === 1 ? 'entry' : 'entries'} · {wal.pending} pending · {wal.dead} dead · Lamport {wal.lamport}</p>
              <Tooltip label={wal.merkleRoot ? `Sparse Merkle root ${wal.merkleRoot}` : 'The empty queue has no Merkle root yet'}>
                <small className="failover-hash" tabIndex={0}>{wal.merkleRoot ? `Merkle ${wal.merkleRoot.slice(0, 16)}…` : 'Merkle root empty'}</small>
              </Tooltip>
              <small>Delta-CRDT LWW registers · actor {wal.actor.slice(0, 18)}…</small>
            </> : <p>{walState === 'unavailable' ? 'IndexedDB is blocked in this context; the in-memory queue still holds writes.' : 'Opening the write-ahead log…'}</p>}
            {walState === 'ready' && <div className="ri-actions">
              <button type="button" className="button secondary" onClick={() => void appendToWal()}>Queue a round</button>
              <button type="button" className="button secondary" onClick={() => void acknowledgeOldest()}>Acknowledge oldest</button>
              <button type="button" className="button secondary" onClick={() => void verifyWal()}>Verify Merkle</button>
            </div>}
          </CardContent>
        </Card>
      </TabsContent>

      <TabsContent value="grading">
        <Card>
          <CardHeader>
            <CardTitle>Debate submission</CardTitle>
            <CardDescription>One motion, one argument. The grader streams a rubric back as sparse deltas.</CardDescription>
          </CardHeader>
          <CardContent>
            <label className="failover-field">Motion
              <input value={motion} onChange={event => setMotion(event.target.value)} maxLength={300} />
            </label>
            <label className="failover-field">Argument
              <textarea value={argument} onChange={event => setArgument(event.target.value)} rows={4} maxLength={12000} />
            </label>
            <div className="ri-actions">
              <button type="button" className="button primary" disabled={grading.running} onClick={() => void gradeArgument()}><Activity size={14} />{grading.running ? 'Streaming rubric…' : 'Grade argument'}</button>
              <button type="button" className="button secondary" disabled={grading.running} onClick={() => void submitGrade()}><Database size={14} />Submit to grading queue</button>
            </div>
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle>Live grading status</CardTitle>
            <Badge tone={grading.running ? 'brand' : grading.cacheHit ? 'success' : 'muted'}>{grading.running ? 'STREAMING' : grading.cacheHit ? 'CACHED' : 'IDLE'}</Badge>
          </CardHeader>
          <CardContent>
            <Progress value={grading.progress} max={grading.total} label="Grading stream progress" />
            <div className="failover-badges">
              <Badge tone="muted">{grading.progress}/{grading.total} rubric slots · {cachePercent}%</Badge>
              <Badge tone="muted">{grading.events} stream events</Badge>
              <Badge tone="brand">{grading.cacheHits} exact hits</Badge>
              <Badge tone="brand">{grading.nearHits} near hits</Badge>
              {grading.cacheMode === 'near' && grading.nearDistance !== null && <Badge tone="warning">SimHash Δ {grading.nearDistance} bits</Badge>}
              {grading.cacheHit && grading.cachedMs !== null && <Badge tone="success">cached in {grading.cachedMs}ms</Badge>}
            </div>
            {grading.criteria.length > 0
              ? <ScrollArea maxHeight={240}>
                <ul className="failover-criteria" aria-live="polite">
                  {grading.criteria.map(criterion => <li key={criterion.id}>
                    <div>
                      <b>{criterion.id}</b>
                      <Badge tone={criterion.score >= 4 ? 'success' : criterion.score >= 3 ? 'warning' : 'danger'}>{criterion.band ?? bandFor(criterion.score)}</Badge>
                      <span>{criterion.score.toFixed(1)}/5</span>
                    </div>
                    {criterion.note && <p>{criterion.note}</p>}
                  </li>)}
                </ul>
              </ScrollArea>
              : <p className="ri-note">Identical arguments resolve from the SHA-256 keyed cache with zero model tokens; a minor edit resolves through the 64-bit SimHash index. Each frame carries only changed rubric slots.</p>}
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle>Argument graph compression</CardTitle>
            <Badge tone="success">{GRAPH_SUMMARY.saving}% smaller</Badge>
          </CardHeader>
          <CardContent>
            <div className="failover-badges">
              <Badge tone="muted">{GRAPH_SUMMARY.nodes} nodes</Badge>
              <Badge tone="muted">{GRAPH_SUMMARY.edges} edges</Badge>
              <Badge tone="muted">{GRAPH_SUMMARY.citations} citations</Badge>
              <Badge tone="muted">{GRAPH_SUMMARY.flags} rubric flags</Badge>
              <Badge tone="brand">{GRAPH_SUMMARY.encodedBytes} B vs {GRAPH_SUMMARY.naiveBytes} B</Badge>
            </div>
            <ScrollArea maxHeight={180} className="failover-graph-list">
              {DEMO_GRAPH.nodes.map(node => <div key={node.id} className="failover-graph-node">
                <b>{node.id}</b>
                <Badge tone={KIND_TONE[node.kind]}>{node.kind}</Badge>
                {(node.rubricFlags ?? []).map(flag => <Badge key={flag} tone="outline">{flag}</Badge>)}
                {node.citation && <Tooltip label={node.citation}><Badge tone="warning">citation</Badge></Tooltip>}
              </div>)}
            </ScrollArea>
            <small className="failover-hash">CSR degree [{GRAPH_SUMMARY.degree.join(', ')}] · offsets {GRAPH_ENCODED.r.slice(0, 5).join('/')}…</small>
          </CardContent>
        </Card>
      </TabsContent>
    </Tabs>
  </section>;
}

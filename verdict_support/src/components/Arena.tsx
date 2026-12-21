import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import {
  Bell, BellOff, BellRing, ClipboardCopy, ClipboardList, LogOut, Mic, MicOff, Pause, Play, Plus, RotateCcw, Scale, Share2, ShieldCheck,
  SkipBack, SkipForward, Timer, Trash2, Trophy, Users, Wifi, WifiOff,
} from 'lucide-react';
import { sideOfSegment } from '../lib/flow';
import {
  ARENA_FORMAT_IDS, arenaFormats, arenaStandings, bellsBetween, formatClock, getArenaFormat, isProtectedWindow,
  protectedSecondsLeft, roomCodeFromPath, totalFloorSeconds, updateArenaRatings, type ArenaResult, type ArenaSegment,
  type BellKind,
} from '../lib/arena';
import { argumentStatuses, groundedExtension, normalizeFramework, preferredExtensions } from '../lib/dung';
import { ResilientStorage } from '../lib/resilientStorage';
import { RoundIntelligence } from './RoundIntelligence';
import { SparringRoom } from './SparringRoom';
import { FailoverHealthPanel } from './FailoverHealth';
import { ArgumentMathPanel } from './ArgumentMathPanel';
import { DEFAULT_AUDIENCES, analyseForAudience, normalizeVaf } from '../lib/models/vaf';
import { expectedUtility, sanitizeChain } from '../lib/models/impact';
import { CalcPopover } from './CalcPopover';
import { Badge, Table, TableBody, TableCell, TableHead, TableHeader, TableRow, Tabs, TabsList, TabsTrigger, Tooltip, TooltipProvider } from './ui';
import { CHAMBER_ORDER, chamberCssVars, chamberForRole, readChamberRole, roleLabel, writeChamberRole, type ChamberRole } from '../lib/chamber-theme';

type GraphArgument = { id: string; side: 'proposition' | 'opposition' | 'neutral'; speech?: number };
type ArenaTeam = { id: string; name: string };
type PersistedArena = {
  formatId: string;
  customSegments: ArenaSegment[];
  teams: ArenaTeam[];
  results: ArenaResult[];
  graphArguments: GraphArgument[];
  attacks: [string, string][];
  transcript: string;
  motion: string;
};

type SpeechRecognitionLike = {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  onresult: ((event: { resultIndex: number; results: ArrayLike<ArrayLike<{ transcript: string }> & { isFinal: boolean }> }) => void) | null;
  onerror: (() => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
};

type SpeechRecognitionConstructor = new () => SpeechRecognitionLike;

function recognitionConstructor(): SpeechRecognitionConstructor | null {
  const scope = window as unknown as { SpeechRecognition?: SpeechRecognitionConstructor; webkitSpeechRecognition?: SpeechRecognitionConstructor };
  return scope.SpeechRecognition ?? scope.webkitSpeechRecognition ?? null;
}

const defaultTeams: ArenaTeam[] = [
  { id: 'government', name: 'Government' },
  { id: 'opposition', name: 'Opposition' },
];

const defaultGraph: GraphArgument[] = [
  { id: 'Mandate protects the vulnerable', side: 'proposition' },
  { id: 'Costs fall on small actors', side: 'opposition' },
  { id: 'Enforcement is uneven', side: 'opposition' },
];

const storage = new ResilientStorage({ namespace: 'verdict-arena', schemaVersion: 1 });
const demoRoomFallback = 'DEMO-ROOM';
const ARENA_OFFLINE_KEY = 'verdict-arena-offline';

function readOfflineMode(): boolean {
  try {
    return localStorage.getItem(ARENA_OFFLINE_KEY) === '1';
  } catch {
    return false;
  }
}

function wrapNodeLabel(label: string, maxChars: number, maxLines: number): string[] {
  const words = String(label ?? '').split(/\s+/).filter(Boolean);
  const lines: string[] = [];
  let index = 0;
  while (index < words.length && lines.length < maxLines) {
    let line = words[index];
    index += 1;
    while (index < words.length && `${line} ${words[index]}`.length <= maxChars) {
      line = `${line} ${words[index]}`;
      index += 1;
    }
    lines.push(line.length > maxChars ? `${line.slice(0, maxChars - 1)}…` : line);
  }
  if (index < words.length && lines.length) {
    const last = lines[lines.length - 1].replace(/…$/, '');
    lines[lines.length - 1] = `${last.slice(0, Math.max(1, maxChars - 1))}…`;
  }
  return lines.length ? lines : [''];
}

function ellipsePoints(count: number, cx: number, cy: number, rx: number, ry: number): { x: number; y: number }[] {
  if (count <= 0) return [];
  const samples = 720;
  const lengths: number[] = [0];
  let previous = { x: cx + rx, y: cy };
  for (let step = 1; step <= samples; step += 1) {
    const angle = (step / samples) * Math.PI * 2;
    const point = { x: cx + Math.cos(angle) * rx, y: cy + Math.sin(angle) * ry };
    lengths.push(lengths[step - 1] + Math.hypot(point.x - previous.x, point.y - previous.y));
    previous = point;
  }
  const perimeter = lengths[samples];
  return Array.from({ length: count }, (_, index) => {
    const target = ((index / count) * perimeter + perimeter * 0.75) % perimeter;
    let step = 1;
    while (step < samples && lengths[step] < target) step += 1;
    const ratio = (target - lengths[step - 1]) / Math.max(1e-6, lengths[step] - lengths[step - 1]);
    const angle = (((step - 1) + ratio) / samples) * Math.PI * 2;
    return { x: cx + Math.cos(angle) * rx, y: cy + Math.sin(angle) * ry };
  });
}

function initialRoomCode(): string {
  return roomCodeFromPath(window.location.pathname) ?? demoRoomFallback;
}

export function Arena() {
  const roomCode = useMemo(initialRoomCode, []);
  const [formatId, setFormatId] = useState('wsdc');
  const [customSegments, setCustomSegments] = useState<ArenaSegment[]>(getArenaFormat('custom').segments);
  const [segmentIndex, setSegmentIndex] = useState(0);
  const [remaining, setRemaining] = useState(() => getArenaFormat('wsdc').segments[0].durationSeconds);
  const [running, setRunning] = useState(false);
  const [poiName, setPoiName] = useState('');
  const [pois, setPois] = useState<{ id: string; name: string; at: number }[]>([]);
  const [acceptedPoi, setAcceptedPoi] = useState('');
  const [transcript, setTranscript] = useState('');
  const [motion, setMotion] = useState('');
  const [interim, setInterim] = useState('');
  const [listening, setListening] = useState(false);
  const [speechError, setSpeechError] = useState('');
  const [graphArguments, setGraphArguments] = useState<GraphArgument[]>(defaultGraph);
  const [attacks, setAttacks] = useState<[string, string][]>([['Costs fall on small actors', 'Mandate protects the vulnerable']]);
  const [newArgument, setNewArgument] = useState('');
  const [newArgumentSide, setNewArgumentSide] = useState<GraphArgument['side']>('proposition');
  const [newArgumentSpeech, setNewArgumentSpeech] = useState(-1);
  const [selectedArgument, setSelectedArgument] = useState<string | null>(null);
  const [judgeLens, setJudgeLens] = useState('objective');
  const [attackFrom, setAttackFrom] = useState('');
  const [attackTo, setAttackTo] = useState('');
  const [teams, setTeams] = useState<ArenaTeam[]>(defaultTeams);
  const [teamName, setTeamName] = useState('');
  const [resultTeamA, setResultTeamA] = useState('government');
  const [resultTeamB, setResultTeamB] = useState('opposition');
  const [resultWinner, setResultWinner] = useState<'A' | 'B' | 'draw'>('A');
  const [results, setResults] = useState<ArenaResult[]>([]);
  const [copied, setCopied] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [graphNarrow, setGraphNarrow] = useState(false);
  const [chamberRole, setChamberRole] = useState<ChamberRole>(() => readChamberRole(sessionStorage));
  const [offlineMode, setOfflineMode] = useState(readOfflineMode);
  const chamber = chamberForRole(chamberRole);

  const recognitionRef = useRef<SpeechRecognitionLike | null>(null);
  const audioRef = useRef<AudioContext | null>(null);
  const remainingRef = useRef(remaining);
  const segmentIndexRef = useRef(segmentIndex);
  const segmentsRef = useRef<ArenaSegment[]>([]);

  const activeFormat = useMemo(() => {
    const base = getArenaFormat(formatId);
    return formatId === 'custom' ? { ...base, segments: customSegments } : base;
  }, [formatId, customSegments]);
  const segments = activeFormat.segments;
  const segment = segments[Math.min(segmentIndex, segments.length - 1)];
  const poiOpen = Boolean(segment?.poiAllowed) && !isProtectedWindow(segment, remaining) && remaining > (segment?.poiCloseBeforeEndSeconds ?? 0);

  const framework = useMemo(() => normalizeFramework({ arguments: graphArguments.map(item => item.id), attacks }), [graphArguments, attacks]);
  const preferred = useMemo(() => preferredExtensions(framework), [framework]);
  const grounded = useMemo(() => groundedExtension(framework), [framework]);
  const vaf = useMemo(() => normalizeVaf({
    framework,
    argumentValues: Object.fromEntries(graphArguments.map(item => [item.id, item.side === 'opposition' ? 'security' : item.side === 'neutral' ? 'dignity' : 'equity'])),
    audiences: DEFAULT_AUDIENCES,
  }), [framework, graphArguments]);
  const lensAnalysis = useMemo(() => judgeLens === 'objective' ? null : analyseForAudience(vaf, judgeLens), [vaf, judgeLens]);
  const effectiveFramework = useMemo(() => lensAnalysis ? { arguments: framework.arguments, attacks: lensAnalysis.defeats } : framework, [lensAnalysis, framework]);
  const statuses = useMemo(() => argumentStatuses(effectiveFramework), [effectiveFramework]);
  const lensPreferred = lensAnalysis?.preferred ?? preferred;
  const highlighted = useMemo(() => {
    if (!selectedArgument) return new Set<string>();
    const reachable = new Set<string>([selectedArgument]);
    let changed = true;
    while (changed) {
      changed = false;
      for (const [from, to] of attacks) {
        if (reachable.has(to) && !reachable.has(from)) { reachable.add(from); changed = true; }
        if (reachable.has(from) && !reachable.has(to)) { reachable.add(to); changed = true; }
      }
    }
    return reachable;
  }, [selectedArgument, attacks]);
  const selectedImpact = useMemo(() => {
    if (!selectedArgument) return null;
    const state = statuses[selectedArgument] ?? 'undecided';
    const incoming = framework.attacks.filter(([, to]) => to === selectedArgument).length;
    const outgoing = framework.attacks.filter(([from]) => from === selectedArgument).length;
    const chain = sanitizeChain({ link: 1 / (1 + incoming), internalLink: state === 'in' ? 0.85 : state === 'out' ? 0.4 : 0.6, brink: state === 'in' ? 0.9 : 0.5, magnitude: 60 + outgoing * 8, timeframeYears: 5 });
    return { chain, utility: expectedUtility(chain), incoming, outgoing, state };
  }, [selectedArgument, statuses, framework]);

  const ratings = useMemo(() => updateArenaRatings({}, results), [results]);
  const standings = useMemo(() => arenaStandings(teams, results, ratings), [teams, results, ratings]);

  const graphGeometry = useMemo(() => {
    const count = graphArguments.length;
    if (graphNarrow) {
      const ry = Math.min(340, Math.max(200, count * 17));
      return { cx: 180, cy: ry + 60, rx: 118, ry, width: 360, height: ry * 2 + 120 };
    }
    const ry = Math.min(300, Math.max(130, count * 11));
    return { cx: 280, cy: ry + 60, rx: 180, ry, width: 560, height: ry * 2 + 120 };
  }, [graphArguments.length, graphNarrow]);
  const graphPositions = useMemo(() => {
    const points = ellipsePoints(graphArguments.length, graphGeometry.cx, graphGeometry.cy, graphGeometry.rx, graphGeometry.ry);
    return graphArguments.map((argument, index) => ({ ...argument, ...(points[index] ?? { x: graphGeometry.cx, y: graphGeometry.cy }) }));
  }, [graphArguments, graphGeometry]);

  useEffect(() => {
    const query = window.matchMedia('(max-width: 640px)');
    const sync = () => setGraphNarrow(query.matches);
    sync();
    query.addEventListener('change', sync);
    return () => query.removeEventListener('change', sync);
  }, []);

  useEffect(() => { writeChamberRole(sessionStorage, chamberRole); }, [chamberRole]);
  useEffect(() => {
    try { localStorage.setItem(ARENA_OFFLINE_KEY, offlineMode ? '1' : '0'); } catch { /* storage blocked */ }
  }, [offlineMode]);

  useEffect(() => { remainingRef.current = remaining; }, [remaining]);
  useEffect(() => { segmentIndexRef.current = segmentIndex; }, [segmentIndex]);
  useEffect(() => { segmentsRef.current = segments; }, [segments]);

  // Restore a saved room, then keep it saved.
  useEffect(() => {
    const saved = storage.read<Partial<PersistedArena>>(roomCode, {}).data;
    if (saved.formatId && ARENA_FORMAT_IDS.includes(saved.formatId as typeof ARENA_FORMAT_IDS[number])) {
      setFormatId(saved.formatId);
      const restoredSegments = saved.formatId === 'custom' && Array.isArray(saved.customSegments) && saved.customSegments.length
        ? saved.customSegments
        : getArenaFormat(saved.formatId).segments;
      setRemaining(restoredSegments[0]?.durationSeconds ?? 300);
      setSegmentIndex(0);
    }
    if (Array.isArray(saved.customSegments) && saved.customSegments.length) setCustomSegments(saved.customSegments.filter(item => item && typeof item.name === 'string' && Number(item.durationSeconds) > 0));
    if (Array.isArray(saved.teams) && saved.teams.length) setTeams(saved.teams.filter(item => item && typeof item.id === 'string' && typeof item.name === 'string').slice(0, 12));
    if (Array.isArray(saved.results)) setResults(saved.results.filter(item => item && typeof item.teamA === 'string' && typeof item.teamB === 'string').slice(0, 60));
    if (Array.isArray(saved.graphArguments) && saved.graphArguments.length) setGraphArguments(saved.graphArguments.filter(item => item && typeof item.id === 'string').slice(0, 40));
    if (Array.isArray(saved.attacks)) setAttacks(saved.attacks.filter(pair => Array.isArray(pair) && pair.length === 2).slice(0, 160));
    if (typeof saved.transcript === 'string') setTranscript(saved.transcript.slice(0, 100_000));
    if (typeof saved.motion === 'string') setMotion(saved.motion.slice(0, 300));
    setLoaded(true);
  }, [roomCode]);

  useEffect(() => {
    if (!loaded) return;
    const payload: PersistedArena = { formatId, customSegments, teams, results, graphArguments, attacks, transcript, motion };
    storage.write(roomCode, payload);
  }, [loaded, roomCode, formatId, customSegments, teams, results, graphArguments, attacks, transcript, motion]);

  const ring = useCallback((kind: BellKind) => {
    try {
      const Constructor = window.AudioContext;
      if (!Constructor) return;
      const context = audioRef.current ?? new Constructor();
      audioRef.current = context;
      if (context.state === 'suspended') void context.resume();
      const count = kind === 'one-minute' ? 2 : kind === 'time' ? 3 : 1;
      const frequency = kind === 'grace' ? 340 : kind === 'protected-end' ? 660 : 880;
      for (let index = 0; index < count; index += 1) {
        const start = context.currentTime + index * 0.3;
        const oscillator = context.createOscillator();
        const gain = context.createGain();
        oscillator.type = 'sine';
        oscillator.frequency.value = frequency;
        gain.gain.setValueAtTime(0.0001, start);
        gain.gain.exponentialRampToValueAtTime(0.24, start + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.26);
        oscillator.connect(gain);
        gain.connect(context.destination);
        oscillator.start(start);
        oscillator.stop(start + 0.28);
      }
    } catch { /* audio is a nice-to-have */ }
  }, []);

  // One-second floor clock. Refs keep the interval stable and the bell side
  // effects out of the state updater (StrictMode-safe).
  useEffect(() => {
    if (!running) return;
    const id = window.setInterval(() => {
      const previous = remainingRef.current;
      const next = previous - 1;
      const activeSegment = segmentsRef.current[segmentIndexRef.current];
      if (activeSegment) for (const bell of bellsBetween(activeSegment, previous, next)) ring(bell);
      remainingRef.current = next;
      setRemaining(next);
      if (next <= -60) setRunning(false);
    }, 1000);
    return () => window.clearInterval(id);
  }, [running, ring]);

  useEffect(() => () => {
    try { recognitionRef.current?.stop(); } catch { /* already stopped */ }
  }, []);

  function selectSegment(index: number) {
    const next = Math.max(0, Math.min(segments.length - 1, index));
    setSegmentIndex(next);
    setRemaining(segments[next]?.durationSeconds ?? 300);
    setRunning(false);
  }

  function resetSegment() {
    setRemaining(segment?.durationSeconds ?? 300);
    setRunning(false);
  }

  function raisePoi() {
    const name = poiName.trim().slice(0, 60);
    if (!name) return;
    setPois(current => [...current, { id: `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`, name, at: Date.now() }]);
    setPoiName('');
    ring('protected-end');
  }

  function buzz() {
    ring('time');
  }

  function startListening() {
    setSpeechError('');
    if (listening) { recognitionRef.current?.stop(); setListening(false); return; }
    const Constructor = recognitionConstructor();
    if (!Constructor) { setSpeechError('Live transcription needs a browser with the Web Speech API (Chrome or Edge).'); return; }
    const recognition = new Constructor();
    recognition.continuous = true;
    recognition.interimResults = true;
    recognition.lang = 'en-US';
    recognition.onresult = event => {
      let finalText = '';
      let interimText = '';
      for (let index = event.resultIndex; index < event.results.length; index += 1) {
        const result = event.results[index];
        const text = result[0]?.transcript ?? '';
        if (result.isFinal) finalText += text;
        else interimText += text;
      }
      if (finalText) setTranscript(current => `${current}${current ? ' ' : ''}${finalText.trim()}`.slice(-100_000));
      setInterim(interimText);
    };
    recognition.onerror = () => { setSpeechError('The microphone could not be used. Check browser permission and try again.'); setListening(false); };
    recognition.onend = () => { setListening(false); setInterim(''); };
    recognitionRef.current = recognition;
    try { recognition.start(); setListening(true); } catch { setSpeechError('Transcription could not start. Try again in a moment.'); }
  }

  function addGraphArgument() {
    const id = newArgument.trim().slice(0, 120);
    if (!id || graphArguments.some(item => item.id === id)) return;
    setGraphArguments(current => [...current, { id, side: newArgumentSide, speech: newArgumentSpeech >= 0 ? newArgumentSpeech : undefined }]);
    setNewArgument('');
  }

  function addAttack() {
    if (!attackFrom || !attackTo || attackFrom === attackTo) return;
    setAttacks(current => current.some(([from, to]) => from === attackFrom && to === attackTo) ? current : [...current, [attackFrom, attackTo]]);
  }

  function absorbExtracted(points: { id: string; side: 'proposition' | 'opposition' | 'neutral'; speech: number }[]) {
    const known = new Set(graphArguments.map(item => item.id));
    const added: GraphArgument[] = points.filter(point => !known.has(point.id)).map(point => ({ id: point.id, side: point.side, speech: point.speech }));
    if (!added.length) return;
    setGraphArguments(current => [...current, ...added].slice(-40));
    setAttacks(current => {
      const pairs = new Set(current.map(([from, to]) => `${from}->${to}`));
      const next = [...current];
      for (const point of added) {
        const opponent = [...graphArguments, ...added].find(item => item.id !== point.id && item.side !== point.side && item.side !== 'neutral');
        if (opponent && !pairs.has(`${point.id}->${opponent.id}`)) { next.push([point.id, opponent.id]); pairs.add(`${point.id}->${opponent.id}`); }
      }
      return next.slice(-160);
    });
  }

  function addTeam() {
    const name = teamName.trim().slice(0, 60);
    if (!name) return;
    const id = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || `team-${teams.length + 1}`;
    if (teams.some(team => team.id === id)) return;
    setTeams(current => [...current, { id, name }]);
    setTeamName('');
  }

  function addResult() {
    if (!resultTeamA || !resultTeamB || resultTeamA === resultTeamB) return;
    setResults(current => [...current, { round: current.length + 1, teamA: resultTeamA, teamB: resultTeamB, winner: resultWinner }]);
  }

  async function copyRoomLink() {
    const link = `${window.location.origin}/arena/${roomCode}`;
    try { await navigator.clipboard?.writeText(link); setCopied(true); window.setTimeout(() => setCopied(false), 1800); } catch { setCopied(false); }
  }

  async function signOutOfArena() {
    try {
      const { signOutEverywhere } = await import('../lib/auth');
      await signOutEverywhere();
    } catch {
      // Offline or unconfigured auth still leaves the local context below.
    }
    try {
      for (const key of ['verdict-chamber-role', 'verdict-oauth-role', 'verdict-preview-role', 'verdict-local-role']) sessionStorage.removeItem(key);
    } catch { /* storage blocked */ }
    window.location.assign('/');
  }

  const nodeRadius = 30;
  const edge = (from: { x: number; y: number }, to: { x: number; y: number }) => {
    const angle = Math.atan2(to.y - from.y, to.x - from.x);
    return {
      x1: from.x + Math.cos(angle) * nodeRadius, y1: from.y + Math.sin(angle) * nodeRadius,
      x2: to.x - Math.cos(angle) * (nodeRadius + 8), y2: to.y - Math.sin(angle) * (nodeRadius + 8),
    };
  };

  return <TooltipProvider><div
    className="arena-shell"
    data-chamber={chamber.id}
    data-role={chamber.role}
    data-offline={offlineMode ? 'true' : undefined}
    style={chamberCssVars(chamber) as CSSProperties}
  >
    <header className="arena-topbar">
      <a className="arena-brand" href="/"><span className="mini-glyph">V</span><span>Verdict Arena<small>ROOM {roomCode}</small></span></a>
      <div className="arena-topbar-actions">
        <label className="filter-control"><span>Format</span><select value={formatId} onChange={event => { const next = event.target.value; setFormatId(next); setSegmentIndex(0); const nextSegments = next === 'custom' ? customSegments : getArenaFormat(next).segments; setRemaining(nextSegments[0]?.durationSeconds ?? 300); setRunning(false); }}>{arenaFormats().map(format => <option key={format.id} value={format.id}>{format.name}</option>)}</select></label>
        <Tooltip label={copied ? 'Room link on your clipboard' : `Share ${window.location.origin}/arena/${roomCode}`}>
          <button className="button secondary" onClick={() => void copyRoomLink()}>{copied ? <ClipboardCopy size={14} /> : <Share2 size={14} />}{copied ? 'Link copied' : 'Copy room link'}</button>
        </Tooltip>
      </div>
      <div className="arena-context-row">
        <span className="chamber-mode-pill arena-chamber-pill" aria-live="polite" title={chamber.summary}><i aria-hidden="true" />{chamber.badge}</span>
        <div className="arena-role-switch" role="group" aria-label="Arena role context">
          {CHAMBER_ORDER.map(role => <button
            key={role}
            type="button"
            aria-pressed={chamberRole === role}
            onClick={() => setChamberRole(role)}
          >{roleLabel(role)}</button>)}
        </div>
        <button type="button" className={`arena-offline-toggle ${offlineMode ? 'active' : ''}`} aria-pressed={offlineMode} onClick={() => setOfflineMode(current => !current)}>
          {offlineMode ? <WifiOff size={12} /> : <Wifi size={12} />}{offlineMode ? 'Offline mode' : 'Online'}
        </button>
        <button type="button" className="quiet-link arena-signout" onClick={() => void signOutOfArena()}><LogOut size={13} />Sign out</button>
      </div>
    </header>

    <main className="arena-main">
      <section className="arena-hero">
        <div>
          <p className="eyebrow">LIVE DEBATE ARENA</p>
          <h1>{activeFormat.name}</h1>
          <p>{activeFormat.description} · {segments.length} speeches · {formatClock(totalFloorSeconds(activeFormat))} floor time.</p>
        </div>
        <div className="arena-hero-badges">
          <Badge tone="brand">Room {roomCode}</Badge>
          <Badge><Users size={11} /> {activeFormat.teams} teams</Badge>
          <Badge><Mic size={11} /> {activeFormat.speakersPerTeam} speakers a side</Badge>
          <Badge tone="success"><ShieldCheck size={11} /> Saved locally</Badge>
        </div>
      </section>
      <label className="field arena-motion-field">Round motion
        <input value={motion} onChange={event => setMotion(event.target.value)} maxLength={300} placeholder="This House would…" />
      </label>

      <div className="arena-grid">
        <section className="arena-panel arena-clock-panel" aria-labelledby="arenaClockTitle">
          <div className="surface-heading"><div><p className="eyebrow"><Timer size={11} /> FLOOR TIMER</p><h2 id="arenaClockTitle">{segmentIndex + 1} of {segments.length} · {segment?.name}</h2><p>{segment?.description}</p></div>
            <span className={`arena-phase ${running ? 'live' : 'paused'}`}>{running ? 'LIVE' : 'PAUSED'}</span>
          </div>
          <div className={`arena-clock ${remaining <= 0 ? 'overtime' : isProtectedWindow(segment, remaining) ? 'protected' : ''}`}>
            <b>{formatClock(remaining)}</b>
            <div className="arena-clock-bar" aria-hidden="true"><i style={{ width: `${Math.min(100, Math.max(0, (1 - remaining / Math.max(1, segment?.durationSeconds ?? 1)) * 100))}%` }} /></div>
            <div className="arena-clock-meta">
              <span>{remaining > 0 ? `${formatClock(remaining)} left` : `${formatClock(-remaining)} over time`}</span>
              {segment?.poiAllowed && <span className={poiOpen ? 'open' : 'closed'}>{poiOpen ? 'Points of information open' : 'Protected / closed for POIs'}</span>}
              {Boolean(segment?.protectedTimeSeconds) && <span>Protected: {protectedSecondsLeft(segment, remaining)}s</span>}
            </div>
          </div>
          <div className="arena-clock-controls">
            <button className="button primary" onClick={() => setRunning(value => !value)}>{running ? <Pause size={14} /> : <Play size={14} />}{running ? 'Pause floor' : 'Start floor'}</button>
            <button className="button secondary" onClick={resetSegment}><RotateCcw size={14} />Reset speech</button>
            <button className="button secondary" onClick={() => selectSegment(segmentIndex + 1)} disabled={segmentIndex >= segments.length - 1}><SkipForward size={14} />Next speech</button>
            <button className="quiet-link" onClick={() => selectSegment(segmentIndex - 1)} disabled={segmentIndex === 0}><SkipBack size={12} />Previous</button>
          </div>
          <Tabs value={String(segmentIndex)} onValueChange={value => selectSegment(Number(value))}>
            <TabsList className="arena-segment-strip" aria-label="Speeches">
              {segments.map((item, index) => <TabsTrigger key={`${item.name}-${index}`} value={String(index)} className="arena-segment-tab" title={item.name}>
                <span>{index + 1}</span>
                <small>{formatClock(item.durationSeconds)}</small>
                {item.poiAllowed
                  ? index === segmentIndex && poiOpen
                    ? <BellRing size={11} className="poi-bell ringing" aria-label="POIs open" />
                    : <Bell size={11} className="poi-bell" aria-label="POIs allowed" />
                  : <BellOff size={11} className="poi-bell muted" aria-label="No POIs" />}
              </TabsTrigger>)}
            </TabsList>
          </Tabs>
        </section>

        <section className="arena-panel arena-poi-panel" aria-labelledby="arenaPoiTitle">
          <div className="surface-heading"><div><p className="eyebrow">POI &amp; CROSSFIRE</p><h2 id="arenaPoiTitle">Raise-hand buzzer</h2><p>{poiOpen ? 'A point of information may be offered now.' : 'Hands wait until protected time ends.'}</p></div>
            <Tooltip label="Sound the crossfire bell">
              <button className="arena-buzz" onClick={buzz} aria-label="Sound the crossfire buzzer"><BellRing size={18} />Buzz</button>
            </Tooltip>
          </div>
          <form className="arena-inline-form" onSubmit={event => { event.preventDefault(); raisePoi(); }}>
            <input value={poiName} onChange={event => setPoiName(event.target.value)} placeholder="Speaker offering a POI" maxLength={60} aria-label="Speaker offering a point of information" />
            <button className="button secondary" type="submit" disabled={!poiName.trim() || !poiOpen}><Bell size={14} />Raise hand</button>
          </form>
          {acceptedPoi && <div className="arena-accepted-poi"><Badge tone="success">Accepted</Badge><b>{acceptedPoi}</b><button className="quiet-link" onClick={() => setAcceptedPoi('')}>Clear</button></div>}
          <div className="arena-poi-list">
            {pois.length ? pois.map(poi => <article key={poi.id}>
              <div><b>{poi.name}</b><small>{new Date(poi.at).toLocaleTimeString()}</small></div>
              <div className="arena-poi-actions"><button className="button secondary" onClick={() => { setAcceptedPoi(poi.name); setPois(current => current.filter(item => item.id !== poi.id)); }}>Accept</button><button className="quiet-link" onClick={() => setPois(current => current.filter(item => item.id !== poi.id))}>Decline</button></div>
            </article>) : <p className="arena-empty">No hands raised.</p>}
          </div>
        </section>

        <section className="arena-panel arena-transcript-panel" aria-labelledby="arenaTranscriptTitle">
          <div className="surface-heading"><div><p className="eyebrow">WEB SPEECH TRANSCRIPTION</p><h2 id="arenaTranscriptTitle">Live transcript</h2><p>Speech-to-text runs in your browser. Nothing is uploaded.</p></div>
            <button className={`button ${listening ? 'secondary' : 'primary'}`} onClick={startListening}>{listening ? <MicOff size={14} /> : <Mic size={14} />}{listening ? 'Stop listening' : 'Start listening'}</button>
          </div>
          {speechError && <div className="notice-message info" role="status">{speechError}</div>}
          <textarea className="arena-transcript" value={transcript} onChange={event => setTranscript(event.target.value)} rows={7} placeholder="The transcript appears here as you speak, and you can edit it." aria-label="Live transcript" />
          {interim && <p className="arena-interim"><i>{interim}</i></p>}
          <div className="arena-transcript-footer"><span>{transcript.trim() ? `${transcript.trim().split(/\s+/).length} words` : 'No words yet'}</span>{transcript && <button className="quiet-link" onClick={() => setTranscript('')}>Clear transcript</button>}</div>
        </section>

        <section className="arena-panel arena-graph-panel" aria-labelledby="arenaGraphTitle">
          <div className="surface-heading"><div><p className="eyebrow">DUNG ARGUMENTATION GRAPH</p><h2 id="arenaGraphTitle">Argument map</h2><p>Objective grounded extension: {grounded.length ? grounded.join(', ') : 'none (every argument is contested)'} · {preferred.length} preferred extension{preferred.length === 1 ? '' : 's'}.</p></div></div>
          <div className="arena-lens" role="group" aria-label="Judge value lens">
            <span className="arena-lens-label"><Scale size={12} /> Judge lens</span>
            <button type="button" className={judgeLens === 'objective' ? 'selected' : ''} aria-pressed={judgeLens === 'objective'} onClick={() => setJudgeLens('objective')}>Objective</button>
            {DEFAULT_AUDIENCES.map(audience => <button type="button" key={audience.id} className={judgeLens === audience.id ? 'selected' : ''} aria-pressed={judgeLens === audience.id} onClick={() => setJudgeLens(audience.id)}>{audience.name}</button>)}
          </div>
          {lensAnalysis && <p className="arena-lens-note">{lensAnalysis.audience.values.join(' › ')} - {lensAnalysis.surviving.length} survive, {lensAnalysis.defeated.length} defeated under this lens.</p>}
          <div className="arena-graph-canvas">
            <svg viewBox={`0 0 ${graphGeometry.width} ${graphGeometry.height}`} role="img" aria-label="Argumentation graph">
              <defs><marker id="arena-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M 0 0 L 10 5 L 0 10 z" /></marker></defs>
              {attacks.map(([from, to]) => {
                const source = graphPositions.find(item => item.id === from);
                const target = graphPositions.find(item => item.id === to);
                if (!source || !target) return null;
                const line = edge(source, target);
                return <line key={`${from}->${to}`} x1={line.x1} y1={line.y1} x2={line.x2} y2={line.y2} markerEnd="url(#arena-arrow)" className={`arena-attack-line ${selectedArgument && highlighted.has(from) && highlighted.has(to) ? 'chain' : ''}`} />;
              })}
              {graphPositions.map(node => {
                const labelLines = wrapNodeLabel(node.id, 12, 3);
                const lineHeight = 9.5;
                const labelTop = -((labelLines.length - 1) * lineHeight) / 2 - 2;
                return <g key={node.id} role="button" tabIndex={0} aria-label={`${node.id}, ${statuses[node.id] ?? 'undecided'}`} className={`arena-node ${statuses[node.id] ?? 'undecided'} ${node.side} ${selectedArgument === node.id ? 'selected' : ''} ${selectedArgument && highlighted.has(node.id) ? 'chain' : ''}`} transform={`translate(${node.x} ${node.y})`} onClick={() => setSelectedArgument(current => current === node.id ? null : node.id)} onKeyDown={event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); setSelectedArgument(current => current === node.id ? null : node.id); } }}>
                  <title>{node.id} - {statuses[node.id] ?? 'undecided'}</title>
                  <circle r={nodeRadius} />
                  <text textAnchor="middle" className="arena-node-label">{labelLines.map((line, lineIndex) => <tspan key={lineIndex} x="0" y={labelTop + lineIndex * lineHeight}>{line}</tspan>)}</text>
                  <text textAnchor="middle" y={nodeRadius + 8} className="arena-node-status">{(statuses[node.id] ?? 'undecided').toUpperCase()}</text>
                </g>;
              })}
            </svg>
          </div>
          <div className="arena-graph-legend">
            <Badge tone="success">IN · survives</Badge>
            <Badge tone="danger">OUT · defeated</Badge>
            <Badge tone="warning">UNDEC · contested</Badge>
            <span className="arena-graph-hint">Select a node to trace its attack chain.</span>
          </div>
          {selectedArgument && selectedImpact && <aside className="arena-node-detail" aria-live="polite">
            <header>
              <b>{selectedArgument}</b>
              <Badge tone={selectedImpact.state === 'in' ? 'success' : selectedImpact.state === 'out' ? 'danger' : 'warning'}>{selectedImpact.state === 'in' ? 'IN · survives' : selectedImpact.state === 'out' ? 'OUT · defeated' : 'UNDEC · contested'}</Badge>
              <button type="button" className="quiet-link" onClick={() => setSelectedArgument(null)} aria-label="Close argument details">×</button>
            </header>
            <p>
              {(() => { const speech = graphArguments.find(item => item.id === selectedArgument)?.speech; return speech === undefined ? 'No speech assigned' : `Speech ${speech + 1}: ${segments[speech]?.name ?? 'unknown'}`; })()}
              {' · '}attacked by {selectedImpact.incoming} · attacks {selectedImpact.outgoing}
              {' · '}grounded: {grounded.includes(selectedArgument) ? 'yes' : 'no'}
              {' · '}preferred: {lensPreferred.filter(extension => extension.includes(selectedArgument)).length}/{lensPreferred.length}
            </p>
            <div className="arena-node-impact">
              <span>Bayesian impact score</span>
              <b>{selectedImpact.utility}</b>
              <small>P(chain) {Math.round(selectedImpact.chain.link * selectedImpact.chain.internalLink * selectedImpact.chain.brink * 100)}% · magnitude {selectedImpact.chain.magnitude} · {selectedImpact.chain.timeframeYears}y</small>
            </div>
            <CalcPopover formula="U = P_link · P_internal · P_brink · M / √T" title="How the impact score is calculated">Incoming attacks lower the link probability, the judge-lens status sets brink and internal-link confidence, and arguments that attack many others carry a larger magnitude. It ranks structural importance, never the truth of the argument.</CalcPopover>
          </aside>}
          <div className="arena-graph-forms">
            <form className="arena-inline-form" onSubmit={event => { event.preventDefault(); addGraphArgument(); }}>
              <input value={newArgument} onChange={event => setNewArgument(event.target.value)} placeholder="New argument" maxLength={120} aria-label="New argument" />
              <select value={newArgumentSide} onChange={event => setNewArgumentSide(event.target.value as GraphArgument['side'])} aria-label="Argument side"><option value="proposition">Proposition</option><option value="opposition">Opposition</option><option value="neutral">Neutral</option></select>
              <select value={newArgumentSpeech} onChange={event => setNewArgumentSpeech(Number(event.target.value))} aria-label="Speech source"><option value={-1}>No speech</option>{segments.map((item, index) => <option key={index} value={index}>{index + 1}. {item.name}</option>)}</select>
              <button className="button secondary" type="submit" disabled={!newArgument.trim()}>Add</button>
            </form>
            <form className="arena-inline-form" onSubmit={event => { event.preventDefault(); addAttack(); }}>
              <select value={attackFrom} onChange={event => setAttackFrom(event.target.value)} aria-label="Attacking argument"><option value="">Attacks from…</option>{graphArguments.map(item => <option key={item.id} value={item.id}>{item.id}</option>)}</select>
              <select value={attackTo} onChange={event => setAttackTo(event.target.value)} aria-label="Attacked argument"><option value="">Attacks…</option>{graphArguments.map(item => <option key={item.id} value={item.id}>{item.id}</option>)}</select>
              <button className="button secondary" type="submit" disabled={!attackFrom || !attackTo || attackFrom === attackTo}>Add attack</button>
            </form>
          </div>
          {attacks.length > 0 && <div className="arena-attack-list">{attacks.map(([from, to]) => <span key={`${from}->${to}`}>{from} → {to}<button type="button" onClick={() => setAttacks(current => current.filter(pair => !(pair[0] === from && pair[1] === to)))} aria-label={`Remove attack ${from} to ${to}`}><Trash2 size={11} /></button></span>)}</div>}
        </section>

        <ArgumentMathPanel framework={framework} standings={standings} teams={teams} results={results} />

        <RoundIntelligence motion={motion} side="proposition" transcript={transcript} elapsedSeconds={Math.max(0, (segment?.durationSeconds ?? 0) - remaining)} framework={framework} speechNames={segments.map(item => item.name)} onExtractArguments={absorbExtracted} poiOpen={poiOpen} />

        <SparringRoom motion={motion} side="proposition" />

        <FailoverHealthPanel />

        <section className="arena-panel arena-standings-panel" aria-labelledby="arenaStandingsTitle">
          <div className="surface-heading"><div><p className="eyebrow"><Trophy size={11} /> GLICKO-2 TOURNAMENT STANDINGS</p><h2 id="arenaStandingsTitle">Room standings</h2><p>Ratings update after every result; deviations shrink as evidence accumulates.</p></div></div>
          <Table aria-label="Standings">
            <TableHeader><TableRow><TableHead>Team</TableHead><TableHead className="numeric">P</TableHead><TableHead className="numeric">W-D-L</TableHead><TableHead className="numeric">Pts</TableHead><TableHead className="numeric">Rating ± RD</TableHead></TableRow></TableHeader>
            <TableBody>{standings.map(row => <TableRow key={row.team}><TableCell>{row.name}</TableCell><TableCell className="numeric">{row.played}</TableCell><TableCell className="numeric">{row.wins}-{row.draws}-{row.losses}</TableCell><TableCell className="numeric">{row.points}</TableCell><TableCell className="numeric">{Math.round(row.rating)} ± {Math.round(row.deviation)}</TableCell></TableRow>)}</TableBody>
          </Table>
          <form className="arena-result-form" onSubmit={event => { event.preventDefault(); addResult(); }}>
            <select value={resultTeamA} onChange={event => setResultTeamA(event.target.value)} aria-label="First team">{teams.map(team => <option key={team.id} value={team.id}>{team.name}</option>)}</select>
            <select value={resultWinner} onChange={event => setResultWinner(event.target.value as typeof resultWinner)} aria-label="Winner"><option value="A">First team wins</option><option value="B">Second team wins</option><option value="draw">Draw</option></select>
            <select value={resultTeamB} onChange={event => setResultTeamB(event.target.value)} aria-label="Second team">{teams.map(team => <option key={team.id} value={team.id}>{team.name}</option>)}</select>
            <button className="button secondary" type="submit" disabled={resultTeamA === resultTeamB}>Record result</button>
          </form>
          {results.length > 0 && <div className="arena-result-list">{results.map((result, index) => <span key={`${result.round}-${index}`}>R{result.round}: {result.teamA} vs {result.teamB} · {result.winner === 'draw' ? 'draw' : `${result.winner === 'A' ? result.teamA : result.teamB} won`}<button type="button" onClick={() => setResults(current => current.filter((_, position) => position !== index))} aria-label="Remove result">×</button></span>)}</div>}
          <form className="arena-inline-form" onSubmit={event => { event.preventDefault(); addTeam(); }}>
            <input value={teamName} onChange={event => setTeamName(event.target.value)} placeholder="Add a team name" maxLength={60} aria-label="New team name" />
            <button className="button secondary" type="submit" disabled={!teamName.trim()}>Add team</button>
          </form>
        </section>

        <section className="arena-panel arena-grading-panel" aria-labelledby="arenaGradingTitle">
          <div className="surface-heading"><div><p className="eyebrow"><ClipboardList size={11} /> GRADING GUIDE</p><h2 id="arenaGradingTitle">Speaker roles &amp; what judges weigh</h2><p>Every role in {activeFormat.name} with its side, clock and grading focus - full names, never truncated.</p></div><Badge tone="muted">{segments.length} speeches</Badge></div>
          <Table aria-label="Grading guide">
            <TableHeader><TableRow><TableHead className="role-column">Speaker role</TableHead><TableHead>Side</TableHead><TableHead className="numeric">Clock</TableHead><TableHead className="numeric">Protected</TableHead><TableHead>Grading focus</TableHead></TableRow></TableHeader>
            <TableBody>{segments.map((item, index) => {
              const itemSide = sideOfSegment(item.name);
              return <TableRow key={`${item.name}-${index}`}>
                <TableCell className="role-cell">{item.name}</TableCell>
                <TableCell><Badge tone={itemSide === 'proposition' ? 'brand' : itemSide === 'opposition' ? 'warning' : 'muted'}>{itemSide === 'neutral' ? 'floor' : itemSide === 'proposition' ? 'prop' : 'opp'}</Badge></TableCell>
                <TableCell className="numeric">{formatClock(item.durationSeconds)}</TableCell>
                <TableCell className="numeric">{item.protectedTimeSeconds ? `${item.protectedTimeSeconds}s` : '–'}</TableCell>
                <TableCell>{item.description}</TableCell>
              </TableRow>;
            })}</TableBody>
          </Table>
        </section>

        {formatId === 'custom' && <section className="arena-panel arena-setup-panel" aria-labelledby="arenaSetupTitle">
          <div className="surface-heading"><div><p className="eyebrow">CUSTOM FORMAT</p><h2 id="arenaSetupTitle">Your speech line-up</h2><p>Name each speech and set its length in seconds. Protected time keeps the opening POI-free.</p></div></div>
          <div className="arena-custom-segments">
            {customSegments.map((item, index) => <div className="arena-custom-segment" key={index}>
              <input value={item.name} onChange={event => setCustomSegments(current => current.map((entry, position) => position === index ? { ...entry, name: event.target.value } : entry))} aria-label={`Speech ${index + 1} name`} />
              <input type="number" min={30} max={7200} value={item.durationSeconds} onChange={event => setCustomSegments(current => current.map((entry, position) => position === index ? { ...entry, durationSeconds: Math.max(30, Number(event.target.value) || 30) } : entry))} aria-label={`Speech ${index + 1} seconds`} />
              <input type="number" min={0} max={600} value={item.protectedTimeSeconds} onChange={event => setCustomSegments(current => current.map((entry, position) => position === index ? { ...entry, protectedTimeSeconds: Math.max(0, Number(event.target.value) || 0) } : entry))} aria-label={`Speech ${index + 1} protected seconds`} />
              <label className="arena-check"><input type="checkbox" checked={item.poiAllowed} onChange={event => setCustomSegments(current => current.map((entry, position) => position === index ? { ...entry, poiAllowed: event.target.checked } : entry))} />POIs</label>
              <button type="button" className="quiet-link" disabled={customSegments.length <= 1} onClick={() => setCustomSegments(current => current.filter((_, position) => position !== index))}>Remove</button>
            </div>)}
          </div>
          <button className="button secondary" onClick={() => setCustomSegments(current => [...current, { name: `Speech ${current.length + 1}`, durationSeconds: 300, protectedTimeSeconds: 0, poiAllowed: false, poiCloseBeforeEndSeconds: 0 }])}><Plus size={14} />Add speech</button>
        </section>}
      </div>

      <footer className="arena-footer"><span>Room {roomCode} · saved in this browser</span><span>Verdict Arena · timer, POI, transcript, Dung graph and Glicko-2 in one room</span></footer>
    </main>
  </div></TooltipProvider>;
}

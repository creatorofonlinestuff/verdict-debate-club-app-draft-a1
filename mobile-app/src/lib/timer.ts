// Offline-first speaker timer.
//
// The clock is stored as an absolute `endsAt` timestamp, never as a decremented
// counter: backgrounding the app, locking the phone or losing the network cannot
// drift the speech clock. Every field is plain JSON so the whole state can live
// in AsyncStorage and survive a cold start.
//
// Bells are edge-triggered thresholds (protected time ends, one minute left,
// time, grace, POI window) recorded in `rung` so a re-render or a reload never
// rings the same bell twice. `tick` is a pure function of (state, now), which is
// what makes the timer testable without a device.

export type TimerSegment = {
  name: string;
  durationSeconds: number;
  /** Protected time at the start of the speech (POIs blocked). */
  protectedTimeSeconds: number;
  poiAllowed: boolean;
  /** POIs close this many seconds before the speech ends. */
  poiCloseBeforeEndSeconds: number;
};

export type BellKind = 'protected-end' | 'one-minute' | 'time' | 'grace' | 'poi-open' | 'poi-closed';

export type BellEvent = { kind: BellKind; at: number; segment: number };

export type TimerState = {
  segments: TimerSegment[];
  segmentIndex: number;
  running: boolean;
  /** Epoch ms at which the clock hits zero while running. */
  endsAt: number | null;
  /** Seconds left when paused or freshly created. */
  remainingSeconds: number;
  updatedAt: number;
  /** Threshold keys already rung for this segment. */
  rung: string[];
  bells: BellEvent[];
  /** Last observed values, used to detect threshold crossings. */
  lastRemaining: number;
  lastOverrun: number;
};

export type TimerPhase = 'protected' | 'open' | 'closing' | 'overrun' | 'done';

export type TimerSnapshot = {
  remainingSeconds: number;
  overrunSeconds: number;
  finished: boolean;
  phase: TimerPhase;
  poiWindow: 'open' | 'closed' | 'none';
  progress: number;
};

export const GRACE_SECONDS = 15;

const clamp = (value: number, low: number, high: number): number => Math.min(high, Math.max(low, value));

export function createTimer(segments: TimerSegment[], now = Date.now()): TimerState {
  const clean = (Array.isArray(segments) ? segments : []).filter(segment => segment && segment.durationSeconds > 0).map(segment => ({
    name: String(segment.name || 'Speech'),
    durationSeconds: Math.max(1, Math.round(segment.durationSeconds)),
    protectedTimeSeconds: clamp(Math.round(segment.protectedTimeSeconds || 0), 0, segment.durationSeconds),
    poiAllowed: Boolean(segment.poiAllowed),
    poiCloseBeforeEndSeconds: clamp(Math.round(segment.poiCloseBeforeEndSeconds || 0), 0, segment.durationSeconds),
  }));
  if (!clean.length) throw new Error('A timer needs at least one segment.');
  return {
    segments: clean,
    segmentIndex: 0,
    running: false,
    endsAt: null,
    remainingSeconds: clean[0].durationSeconds,
    updatedAt: now,
    rung: [],
    bells: [],
    lastRemaining: clean[0].durationSeconds,
    lastOverrun: 0,
  };
}

export function currentSegment(state: TimerState): TimerSegment {
  return state.segments[clamp(state.segmentIndex, 0, state.segments.length - 1)];
}

export function snapshot(state: TimerState, now = Date.now()): TimerSnapshot {
  const segment = currentSegment(state);
  const raw = state.running && state.endsAt !== null ? (state.endsAt - now) / 1000 : state.remainingSeconds;
  const remainingSeconds = Math.max(0, raw);
  const overrunSeconds = Math.max(0, -raw);
  const elapsed = segment.durationSeconds - remainingSeconds;
  const finished = raw <= 0 && overrunSeconds >= GRACE_SECONDS;
  const poiOpenAt = Math.max(segment.protectedTimeSeconds, Math.min(60, segment.durationSeconds - segment.poiCloseBeforeEndSeconds - 1));
  const poiWindow: TimerSnapshot['poiWindow'] = !segment.poiAllowed
    ? 'none'
    : raw > 0 && elapsed >= poiOpenAt && remainingSeconds > segment.poiCloseBeforeEndSeconds
      ? 'open'
      : 'closed';
  const phase: TimerPhase = finished
    ? 'done'
    : raw <= 0
      ? 'overrun'
      : elapsed < segment.protectedTimeSeconds
        ? 'protected'
        : remainingSeconds <= segment.poiCloseBeforeEndSeconds
          ? 'closing'
          : 'open';
  return {
    remainingSeconds,
    overrunSeconds,
    finished,
    phase,
    poiWindow,
    progress: clamp(1 - remainingSeconds / segment.durationSeconds, 0, 1),
  };
}

export function startTimer(state: TimerState, now = Date.now()): TimerState {
  if (state.running) return state;
  const remaining = snapshot(state, now).remainingSeconds;
  return { ...state, running: true, endsAt: now + remaining * 1000, updatedAt: now };
}

export function pauseTimer(state: TimerState, now = Date.now()): TimerState {
  if (!state.running) return state;
  const view = snapshot(state, now);
  return {
    ...state,
    running: false,
    endsAt: null,
    remainingSeconds: view.remainingSeconds,
    lastRemaining: view.remainingSeconds,
    lastOverrun: view.overrunSeconds,
    updatedAt: now,
  };
}

export function resetTimer(state: TimerState, now = Date.now()): TimerState {
  const segment = currentSegment(state);
  return {
    ...state,
    running: false,
    endsAt: null,
    remainingSeconds: segment.durationSeconds,
    rung: [],
    lastRemaining: segment.durationSeconds,
    lastOverrun: 0,
    updatedAt: now,
  };
}

export function goToSegment(state: TimerState, index: number, now = Date.now()): TimerState {
  const next = clamp(Math.round(index), 0, state.segments.length - 1);
  const segment = state.segments[next];
  return {
    ...state,
    segmentIndex: next,
    running: false,
    endsAt: null,
    remainingSeconds: segment.durationSeconds,
    rung: [],
    lastRemaining: segment.durationSeconds,
    lastOverrun: 0,
    updatedAt: now,
  };
}

export const nextSegment = (state: TimerState, now = Date.now()): TimerState => goToSegment(state, state.segmentIndex + 1, now);
export const previousSegment = (state: TimerState, now = Date.now()): TimerState => goToSegment(state, state.segmentIndex - 1, now);

export function addTime(state: TimerState, seconds: number, now = Date.now()): TimerState {
  const delta = Number(seconds) || 0;
  if (!state.running || state.endsAt === null) {
    return { ...state, remainingSeconds: Math.max(0, state.remainingSeconds + delta), updatedAt: now };
  }
  return { ...state, endsAt: Math.max(now, state.endsAt + delta * 1000), updatedAt: now };
}

/**
 * Advance the clock to `now`, returning the next state and the bells that just
 * became due. Call it on an interval; it is idempotent between thresholds.
 */
export function tick(state: TimerState, now = Date.now()): { state: TimerState; bells: BellKind[] } {
  if (!state.running) return { state, bells: [] };
  const segment = currentSegment(state);
  const view = snapshot(state, now);
  const previousRemaining = state.lastRemaining;
  const previousOverrun = state.lastOverrun;
  const rung = new Set(state.rung);
  const due: BellKind[] = [];
  const fire = (kind: BellKind, reached: boolean): void => {
    const key = `${kind}:${state.segmentIndex}`;
    if (!reached || rung.has(key)) return;
    rung.add(key);
    due.push(kind);
  };

  const protectedThreshold = segment.durationSeconds - segment.protectedTimeSeconds;
  fire('protected-end', segment.protectedTimeSeconds > 0 && previousRemaining > protectedThreshold && view.remainingSeconds <= protectedThreshold && view.remainingSeconds > 0);
  fire('one-minute', segment.durationSeconds > 60 && previousRemaining > 60 && view.remainingSeconds <= 60 && view.remainingSeconds > 0);
  fire('time', previousRemaining > 0 && view.remainingSeconds <= 0);
  fire('grace', previousOverrun < GRACE_SECONDS && view.overrunSeconds >= GRACE_SECONDS);

  const poiOpenAt = Math.max(segment.protectedTimeSeconds, Math.min(60, segment.durationSeconds - segment.poiCloseBeforeEndSeconds - 1));
  const previousElapsed = segment.durationSeconds - previousRemaining;
  const nextElapsed = segment.durationSeconds - view.remainingSeconds;
  fire('poi-open', segment.poiAllowed && previousElapsed < poiOpenAt && nextElapsed >= poiOpenAt && view.remainingSeconds > segment.poiCloseBeforeEndSeconds);
  fire('poi-closed', segment.poiAllowed && previousRemaining > segment.poiCloseBeforeEndSeconds && view.remainingSeconds <= segment.poiCloseBeforeEndSeconds && view.remainingSeconds > 0);

  const finished = view.finished;
  const next: TimerState = {
    ...state,
    running: finished ? false : state.running,
    endsAt: finished ? null : state.endsAt,
    remainingSeconds: finished ? 0 : state.remainingSeconds,
    lastRemaining: view.remainingSeconds,
    lastOverrun: view.overrunSeconds,
    rung: [...rung],
    bells: due.length ? [...state.bells, ...due.map(kind => ({ kind, at: now, segment: state.segmentIndex }))].slice(-60) : state.bells,
    updatedAt: now,
  };
  return { state: next, bells: due };
}

/** mm:ss for a clock, or +mm:ss once a speech is in grace/overrun. */
export function formatClock(seconds: number, overrun = 0): string {
  const total = Math.max(0, Math.round(overrun > 0 ? overrun : seconds));
  const minutes = Math.floor(total / 60);
  const rest = total % 60;
  return `${overrun > 0 ? '+' : ''}${String(minutes).padStart(2, '0')}:${String(rest).padStart(2, '0')}`;
}

export const BELL_LABELS: Record<BellKind, string> = {
  'protected-end': 'Protected time over',
  'one-minute': 'One minute left',
  time: 'Time',
  grace: 'Grace expired',
  'poi-open': 'POIs open',
  'poi-closed': 'POIs closed',
};

// Monotonic speaker clock.
//
// Wall clocks disagree across devices (a laptop can be seconds ahead of a
// phone), and `Date.now()` can jump backwards when the OS corrects itself. A
// debate timer therefore anchors on server time once, then advances with
// `performance.now()`, which is monotonic for the lifetime of the page.
//
// Pure and clock-injected: the UI passes performance.now(), tests pass a
// counter.

export type TimerAnchor = {
  /** Server clock (ms) when the anchor was taken. */
  anchorServerMs: number;
  /** Elapsed speaking time already banked at the anchor. */
  elapsedAtAnchorMs: number;
  running: boolean;
  speakerId: string;
  maxSeconds: number;
};

export type AnchoredTimer = { anchor: TimerAnchor; monoAtAnchorMs: number };

export type ClockSample = {
  /** Local wall clock when the ping left. */
  sentAtMs: number;
  /** Local wall clock when the reply arrived. */
  receivedAtMs: number;
  /** The server's clock in the reply (X-Server-Time). */
  serverMs: number;
};

const finite = (value: unknown, fallback = 0): number => (Number.isFinite(Number(value)) ? Number(value) : fallback);

/** Speaking time at a monotonic instant. It can never go backwards. */
export function elapsedWithMonotonic(timer: AnchoredTimer, monotonicNowMs: number): number {
  const anchor = timer?.anchor;
  if (!anchor) return 0;
  const delta = anchor.running ? Math.max(0, finite(monotonicNowMs) - finite(timer.monoAtAnchorMs)) : 0;
  return Math.max(0, finite(anchor.elapsedAtAnchorMs) + delta);
}

/** Remaining time, clamped at zero (overtime is the caller's concern). */
export function remainingWithMonotonic(timer: AnchoredTimer, monotonicNowMs: number): number {
  return Math.max(0, Math.round(finite(timer?.anchor?.maxSeconds) * 1000 - elapsedWithMonotonic(timer, monotonicNowMs)));
}

/** Re-anchor after a server snapshot or a local transition. */
export function rebase(_timer: AnchoredTimer, anchor: TimerAnchor, monotonicNowMs: number): AnchoredTimer {
  return { anchor: { ...anchor, elapsedAtAnchorMs: Math.max(0, finite(anchor.elapsedAtAnchorMs)) }, monoAtAnchorMs: Math.max(0, finite(monotonicNowMs)) };
}

/** Freeze the banked elapsed time and stop the clock without losing a millisecond. */
export function pauseTimer(timer: AnchoredTimer, monotonicNowMs: number, serverNowMs: number): AnchoredTimer {
  return rebase(timer, { ...timer.anchor, anchorServerMs: finite(serverNowMs), elapsedAtAnchorMs: elapsedWithMonotonic(timer, monotonicNowMs), running: false }, monotonicNowMs);
}

/** Resume from the banked time; the monotonic delta starts at zero again. */
export function resumeTimer(timer: AnchoredTimer, monotonicNowMs: number, serverNowMs: number): AnchoredTimer {
  return rebase(timer, { ...timer.anchor, anchorServerMs: finite(serverNowMs), elapsedAtAnchorMs: elapsedWithMonotonic(timer, monotonicNowMs), running: true }, monotonicNowMs);
}

/** Start a fresh speech anchored to the server clock. */
export function startTimer(input: { serverNowMs: number; speakerId: string; maxSeconds: number; monotonicNowMs: number }): AnchoredTimer {
  return {
    anchor: { anchorServerMs: finite(input.serverNowMs), elapsedAtAnchorMs: 0, running: true, speakerId: String(input.speakerId ?? ''), maxSeconds: Math.max(0, finite(input.maxSeconds)) },
    monoAtAnchorMs: finite(input.monotonicNowMs),
  };
}

/**
 * NTP-style offset estimate from ping samples.
 *
 * Each sample gives `offset = server - midpoint(sent, received)` and an RTT.
 * The lowest-RTT sample is the least distorted by queueing; the median of the
 * best half of the samples keeps one lucky packet from moving the clock.
 * Returns `{ offsetMs, rttMs }`; no samples is a neutral zero offset.
 */
export function estimateServerOffset(samples: ClockSample[]): { offsetMs: number; rttMs: number } {
  const clean = (Array.isArray(samples) ? samples : [])
    .map(sample => {
      const sent = finite(sample?.sentAtMs, Number.NaN);
      const received = finite(sample?.receivedAtMs, Number.NaN);
      const server = finite(sample?.serverMs, Number.NaN);
      if (!Number.isFinite(sent) || !Number.isFinite(received) || !Number.isFinite(server)) return null;
      const rtt = Math.max(0, received - sent);
      return { offset: server - (sent + received) / 2, rtt };
    })
    .filter((entry): entry is { offset: number; rtt: number } => entry !== null)
    .sort((left, right) => left.rtt - right.rtt);
  if (!clean.length) return { offsetMs: 0, rttMs: 0 };
  const best = clean.slice(0, Math.max(1, Math.ceil(clean.length / 2)));
  const offsets = best.map(entry => entry.offset).sort((left, right) => left - right);
  const middle = Math.floor(offsets.length / 2);
  const offsetMs = offsets.length % 2 ? offsets[middle] : (offsets[middle - 1] + offsets[middle]) / 2;
  return { offsetMs: Math.round(offsetMs * 100) / 100, rttMs: Math.round(clean[0].rtt) };
}

/** Server time from a monotonic reading once the offset is known. */
export function serverTimeAt(monotonicNowMs: number, anchorMonoMs: number, anchorServerMs: number): number {
  return finite(anchorServerMs) + Math.max(0, finite(monotonicNowMs) - finite(anchorMonoMs));
}

/** The countdown second both devices show for the same anchor. */
export function displaySecond(timer: AnchoredTimer, monotonicNowMs: number): number {
  return Math.ceil(remainingWithMonotonic(timer, monotonicNowMs) / 1000);
}

/**
 * Remaining seconds for a replicated anchor.
 *
 * `clockOffsetMs` maps this page's monotonic clock onto server time
 * (`serverNow = monotonicNow + clockOffsetMs`). Two devices with a five-second
 * wall-clock skew therefore agree to the second: the anchor is server time and
 * the delta is monotonic.
 */
export function computeRemainingSeconds(anchor: TimerAnchor | null | undefined, monotonicNowMs: number, clockOffsetMs: number): number {
  if (!anchor) return 0;
  const serverNowMs = finite(monotonicNowMs) + finite(clockOffsetMs);
  const elapsedMs = anchor.running
    ? finite(anchor.elapsedAtAnchorMs) + Math.max(0, serverNowMs - finite(anchor.anchorServerMs))
    : finite(anchor.elapsedAtAnchorMs);
  return Math.max(0, Math.ceil((finite(anchor.maxSeconds) * 1000 - elapsedMs) / 1000));
}

/** Elapsed milliseconds for the same anchor; overtime is intentionally unbounded. */
export function computeElapsedMs(anchor: TimerAnchor | null | undefined, monotonicNowMs: number, clockOffsetMs: number): number {
  if (!anchor) return 0;
  const serverNowMs = finite(monotonicNowMs) + finite(clockOffsetMs);
  return Math.max(0, anchor.running
    ? finite(anchor.elapsedAtAnchorMs) + Math.max(0, serverNowMs - finite(anchor.anchorServerMs))
    : finite(anchor.elapsedAtAnchorMs));
}

export type PoiWindowInput = {
  anchor: TimerAnchor | null | undefined;
  /** Seconds at the start of the speech where POIs are protected. */
  protectedTimeSeconds?: number;
  /** Seconds before the end where POIs close again. */
  closeBeforeEndSeconds?: number;
  poiAllowed?: boolean;
  monotonicNowMs: number;
  clockOffsetMs: number;
};

export type PoiWindow = {
  open: boolean;
  elapsedMs: number;
  remainingMs: number;
  opensInMs: number;
  closesInMs: number;
  reason: 'open' | 'not-allowed' | 'protected-start' | 'protected-end' | 'finished';
};

/**
 * The single POI-window decision every client can make locally: same anchor,
 * same monotonic clock mapping, same millisecond answer.
 */
export function poiWindow(input: PoiWindowInput): PoiWindow {
  const elapsedMs = computeElapsedMs(input?.anchor, input?.monotonicNowMs ?? 0, input?.clockOffsetMs ?? 0);
  const durationMs = Math.max(0, finite(input?.anchor?.maxSeconds) * 1000);
  const protectedMs = Math.max(0, finite(input?.protectedTimeSeconds) * 1000);
  const closeMs = Math.max(0, durationMs - Math.max(0, finite(input?.closeBeforeEndSeconds) * 1000));
  const allowed = input?.poiAllowed !== false;
  const opensInMs = Math.max(0, protectedMs - elapsedMs);
  const closesInMs = Math.max(0, closeMs - elapsedMs);
  if (!allowed) return { open: false, elapsedMs, remainingMs: Math.max(0, durationMs - elapsedMs), opensInMs, closesInMs, reason: 'not-allowed' };
  if (elapsedMs < protectedMs) return { open: false, elapsedMs, remainingMs: Math.max(0, durationMs - elapsedMs), opensInMs, closesInMs, reason: 'protected-start' };
  if (durationMs > 0 && elapsedMs >= closeMs) {
    return { open: false, elapsedMs, remainingMs: Math.max(0, durationMs - elapsedMs), opensInMs: 0, closesInMs: 0, reason: elapsedMs >= durationMs ? 'finished' : 'protected-end' };
  }
  return { open: true, elapsedMs, remainingMs: Math.max(0, durationMs - elapsedMs), opensInMs: 0, closesInMs, reason: 'open' };
}

/** Convenience boolean wrapper around poiWindow. */
export function isPoiOpen(input: PoiWindowInput): boolean {
  return poiWindow(input).open;
}

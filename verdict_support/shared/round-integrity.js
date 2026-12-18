export const INTEGRITY_MODES = Object.freeze(['OPEN', 'SOFT_LOCK_DETERRENT', 'STRICT_PROCTOR']);
export const INTEGRITY_EVENTS = Object.freeze(['tab_hidden', 'window_blur', 'fullscreen_exit', 'external_paste']);
export const DEFAULT_INTEGRITY_MODE = 'SOFT_LOCK_DETERRENT';

const STRIKE_LIMITS = Object.freeze({ OPEN: null, SOFT_LOCK_DETERRENT: 2, STRICT_PROCTOR: 1 });

function integrityError(message, status = 400) {
  const error = new Error(message);
  error.status = status;
  return error;
}

export function strikeLimitFor(mode) {
  return Object.prototype.hasOwnProperty.call(STRIKE_LIMITS, mode) ? STRIKE_LIMITS[mode] : undefined;
}

export function createIntegrityState(mode = DEFAULT_INTEGRITY_MODE) {
  if (!INTEGRITY_MODES.includes(mode)) throw integrityError(`Choose an integrity mode: ${INTEGRITY_MODES.join(', ')}.`);
  return { mode, strikes: 0, locked: false, lockedAt: null, lastEvent: null, updatedAt: 0 };
}

export function applyIntegrityEvent(state, event, nowMs) {
  const type = String(event ?? '');
  if (!INTEGRITY_EVENTS.includes(type)) throw integrityError(`Unknown integrity event. Allowed: ${INTEGRITY_EVENTS.join(', ')}.`);
  const next = { ...state, strikes: state.strikes + 1, lastEvent: type, updatedAt: nowMs };
  const limit = strikeLimitFor(next.mode);
  if (limit !== null && limit !== undefined && !next.locked && next.strikes >= limit) {
    next.locked = true;
    next.lockedAt = nowMs;
  }
  return next;
}

export function setIntegrityMode(state, mode, nowMs) {
  if (!INTEGRITY_MODES.includes(mode)) throw integrityError(`Choose an integrity mode: ${INTEGRITY_MODES.join(', ')}.`);
  const next = { ...state, mode, updatedAt: nowMs };
  if (mode === 'OPEN') {
    next.locked = false;
    next.lockedAt = null;
  }
  return next;
}

export function unlockIntegrityState(state, nowMs) {
  return { ...state, locked: false, lockedAt: null, updatedAt: nowMs };
}

export function parseIntegrityState(raw, mode = DEFAULT_INTEGRITY_MODE) {
  let parsed;
  try { parsed = typeof raw === 'string' ? JSON.parse(raw) : raw; } catch { return createIntegrityState(mode); }
  if (!parsed || typeof parsed !== 'object' || !INTEGRITY_MODES.includes(parsed.mode)) return createIntegrityState(mode);
  if (!Number.isInteger(parsed.strikes) || parsed.strikes < 0 || typeof parsed.locked !== 'boolean') return createIntegrityState(mode);
  return {
    mode: parsed.mode,
    strikes: parsed.strikes,
    locked: parsed.locked,
    lockedAt: Number.isFinite(parsed.lockedAt) ? parsed.lockedAt : null,
    lastEvent: INTEGRITY_EVENTS.includes(parsed.lastEvent) ? parsed.lastEvent : null,
    updatedAt: Number.isFinite(parsed.updatedAt) ? parsed.updatedAt : 0,
  };
}

export function integritySnapshot(state) {
  return { ...state, strikeLimit: strikeLimitFor(state.mode) };
}

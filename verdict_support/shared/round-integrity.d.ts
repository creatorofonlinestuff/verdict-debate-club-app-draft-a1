export type IntegrityMode = 'OPEN' | 'SOFT_LOCK_DETERRENT' | 'STRICT_PROCTOR';
export type IntegrityEvent = 'tab_hidden' | 'window_blur' | 'fullscreen_exit' | 'external_paste';

export interface IntegrityState {
  mode: IntegrityMode;
  strikes: number;
  locked: boolean;
  lockedAt: number | null;
  lastEvent: IntegrityEvent | null;
  updatedAt: number;
}

export interface IntegritySnapshot extends IntegrityState {
  strikeLimit: number | null;
}

export const INTEGRITY_MODES: readonly IntegrityMode[];
export const INTEGRITY_EVENTS: readonly IntegrityEvent[];
export const DEFAULT_INTEGRITY_MODE: IntegrityMode;
export function strikeLimitFor(mode: string): number | null | undefined;
export function createIntegrityState(mode?: IntegrityMode): IntegrityState;
export function applyIntegrityEvent(state: IntegrityState, event: string, nowMs: number): IntegrityState;
export function setIntegrityMode(state: IntegrityState, mode: IntegrityMode, nowMs: number): IntegrityState;
export function unlockIntegrityState(state: IntegrityState, nowMs: number): IntegrityState;
export function parseIntegrityState(raw: string | IntegrityState | null | undefined, mode?: IntegrityMode): IntegrityState;
export function integritySnapshot(state: IntegrityState): IntegritySnapshot;

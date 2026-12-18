export type ClockPhase = 'idle' | 'running' | 'paused' | 'finished';

export interface SpeechSegment {
  name: string;
  durationSeconds: number;
  protectedTimeSeconds: number;
  poiAllowed: boolean;
  poiCloseBeforeEndSeconds: number;
  description: string;
}

export interface DebateFormatConfig {
  id: string;
  name: string;
  description: string;
  speechLengthSeconds: number;
  replySpeechSeconds: number;
  prepTimeSeconds: number;
  poiAllowed: boolean;
  teams: number;
  speakersPerTeam: number;
  segments: SpeechSegment[];
}

export interface ClockState {
  phase: ClockPhase;
  elapsedMs: number;
  runningSince: number | null;
}

export interface RoomTimerState {
  formatId: string;
  segmentIndex: number;
  timer: ClockState;
  prep: ClockState;
  updatedAt: number;
}

export interface PrepSnapshot {
  phase: ClockPhase;
  durationSeconds: number;
  elapsedMs: number;
  remainingMs: number;
  overtimeMs: number;
}

export interface TimerSnapshot {
  formatId: string;
  formatName: string;
  segmentIndex: number;
  segmentCount: number;
  segmentName: string;
  segmentDescription: string;
  phase: ClockPhase;
  durationSeconds: number;
  elapsedMs: number;
  remainingMs: number;
  overtimeMs: number;
  protectedRemainingMs: number;
  poiAllowed: boolean;
  poiWindowOpen: boolean;
  prep: PrepSnapshot;
  serverTime: number;
}

export const DEBATE_FORMATS: Record<string, DebateFormatConfig>;
export function normalizeFormatId(format: string | null | undefined): string;
export function getFormatConfig(format: string | null | undefined): DebateFormatConfig;
export function createRoomTimerState(formatId?: string): RoomTimerState;
export function parseRoomTimerState(raw: string | RoomTimerState | null | undefined, formatId: string): RoomTimerState;
export function prepSnapshot(prep: ClockState, prepTimeSeconds: number, nowMs: number): PrepSnapshot;
export function timerSnapshot(state: RoomTimerState, nowMs: number): TimerSnapshot;
export function isTimerAction(action: string | null | undefined): boolean;
export function applyRoomAction(state: RoomTimerState, action: string, nowMs: number): RoomTimerState;

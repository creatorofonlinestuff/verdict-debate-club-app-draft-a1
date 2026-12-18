import { DEBATE_FORMATS } from '../../shared/debate-formats.js';

export type {
  ClockPhase,
  DebateFormatConfig,
  PrepSnapshot,
  RoomTimerState,
  SpeechSegment,
  TimerSnapshot,
} from '../../shared/debate-formats.js';

export {
  applyRoomAction,
  createRoomTimerState,
  DEBATE_FORMATS,
  getFormatConfig,
  isTimerAction,
  normalizeFormatId,
  parseRoomTimerState,
  prepSnapshot,
  timerSnapshot,
} from '../../shared/debate-formats.js';

export const WSDC_FORMAT = DEBATE_FORMATS.wsdc;
export const BP_FORMAT = DEBATE_FORMATS.bp;
export const LD_FORMAT = DEBATE_FORMATS.ld;
export const PF_FORMAT = DEBATE_FORMATS.pf;
export const CLASSROOM_FORMAT = DEBATE_FORMATS.classroom;

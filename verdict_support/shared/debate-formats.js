export const DEBATE_FORMATS = Object.freeze({
  wsdc: {
    id: 'wsdc',
    name: 'World Schools',
    description: '8 speeches, 8-minute constructive, 4-minute reply, POIs after the first minute',
    speechLengthSeconds: 480,
    replySpeechSeconds: 240,
    prepTimeSeconds: 600,
    poiAllowed: true,
    teams: 2,
    speakersPerTeam: 3,
    segments: [
      { name: 'Opening Constructive (Prop 1)', durationSeconds: 480, protectedTimeSeconds: 60, poiAllowed: true, poiCloseBeforeEndSeconds: 60, description: 'First proposition speaker - define the motion, present the case' },
      { name: 'Opening Constructive (Opp 1)', durationSeconds: 480, protectedTimeSeconds: 60, poiAllowed: true, poiCloseBeforeEndSeconds: 60, description: 'First opposition speaker - respond, present counter-case' },
      { name: 'Substantive (Prop 2)', durationSeconds: 480, protectedTimeSeconds: 60, poiAllowed: true, poiCloseBeforeEndSeconds: 60, description: 'Second proposition - rebuild, extend' },
      { name: 'Substantive (Opp 2)', durationSeconds: 480, protectedTimeSeconds: 60, poiAllowed: true, poiCloseBeforeEndSeconds: 60, description: 'Second opposition - clash, extend' },
      { name: 'Substantive (Prop 3)', durationSeconds: 480, protectedTimeSeconds: 60, poiAllowed: true, poiCloseBeforeEndSeconds: 60, description: 'Third proposition - rebuttal focus' },
      { name: 'Substantive (Opp 3)', durationSeconds: 480, protectedTimeSeconds: 60, poiAllowed: true, poiCloseBeforeEndSeconds: 60, description: 'Third opposition - rebuttal focus' },
      { name: 'Reply (Opposition)', durationSeconds: 240, protectedTimeSeconds: 0, poiAllowed: false, poiCloseBeforeEndSeconds: 0, description: 'Opposition reply - biased summary, no new arguments' },
      { name: 'Reply (Proposition)', durationSeconds: 240, protectedTimeSeconds: 0, poiAllowed: false, poiCloseBeforeEndSeconds: 0, description: 'Proposition reply - biased summary, no new arguments' },
    ],
  },
  bp: {
    id: 'bp',
    name: 'British Parliamentary',
    description: '4 teams, 7-minute speeches, no reply speeches, POIs between 1:00 and 6:00',
    speechLengthSeconds: 420,
    replySpeechSeconds: 0,
    prepTimeSeconds: 900,
    poiAllowed: true,
    teams: 4,
    speakersPerTeam: 2,
    segments: [
      { name: 'Opening Government (PM)', durationSeconds: 420, protectedTimeSeconds: 60, poiAllowed: true, poiCloseBeforeEndSeconds: 60, description: 'Prime Minister - define motion, present case' },
      { name: 'Opening Opposition (LO)', durationSeconds: 420, protectedTimeSeconds: 60, poiAllowed: true, poiCloseBeforeEndSeconds: 60, description: 'Leader of Opposition - respond, counter-case' },
      { name: 'Closing Government (DPM)', durationSeconds: 420, protectedTimeSeconds: 60, poiAllowed: true, poiCloseBeforeEndSeconds: 60, description: 'Deputy Prime Minister - extend, new argument' },
      { name: 'Closing Opposition (DLO)', durationSeconds: 420, protectedTimeSeconds: 60, poiAllowed: true, poiCloseBeforeEndSeconds: 60, description: 'Deputy Leader of Opposition - extend, clash' },
      { name: 'Government Whip', durationSeconds: 420, protectedTimeSeconds: 60, poiAllowed: true, poiCloseBeforeEndSeconds: 60, description: 'Government Whip - rebuttal summary' },
      { name: 'Opposition Whip', durationSeconds: 420, protectedTimeSeconds: 60, poiAllowed: true, poiCloseBeforeEndSeconds: 60, description: 'Opposition Whip - rebuttal summary' },
    ],
  },
  ld: {
    id: 'ld',
    name: 'Lincoln-Douglas',
    description: '1v1, value/criterion debate, 6-minute constructive, cross-examination',
    speechLengthSeconds: 360,
    replySpeechSeconds: 180,
    prepTimeSeconds: 300,
    poiAllowed: false,
    teams: 2,
    speakersPerTeam: 1,
    segments: [
      { name: 'Affirmative Constructive', durationSeconds: 360, protectedTimeSeconds: 0, poiAllowed: false, poiCloseBeforeEndSeconds: 0, description: '6-minute AC - value, criterion, contentions' },
      { name: 'Cross-Examination (Neg questions Aff)', durationSeconds: 180, protectedTimeSeconds: 0, poiAllowed: false, poiCloseBeforeEndSeconds: 0, description: '3-minute cross-ex' },
      { name: 'Negative Constructive', durationSeconds: 360, protectedTimeSeconds: 0, poiAllowed: false, poiCloseBeforeEndSeconds: 0, description: '6-minute NC - case + rebuttal' },
      { name: 'Cross-Examination (Aff questions Neg)', durationSeconds: 180, protectedTimeSeconds: 0, poiAllowed: false, poiCloseBeforeEndSeconds: 0, description: '3-minute cross-ex' },
      { name: 'Affirmative Rebuttal', durationSeconds: 240, protectedTimeSeconds: 0, poiAllowed: false, poiCloseBeforeEndSeconds: 0, description: '4-minute rebuttal' },
      { name: 'Negative Rebuttal', durationSeconds: 360, protectedTimeSeconds: 0, poiAllowed: false, poiCloseBeforeEndSeconds: 0, description: '6-minute rebuttal' },
      { name: 'Affirmative Reply', durationSeconds: 180, protectedTimeSeconds: 0, poiAllowed: false, poiCloseBeforeEndSeconds: 0, description: '3-minute final reply' },
    ],
  },
  pf: {
    id: 'pf',
    name: 'Public Forum',
    description: '2v2, 4-minute constructive, summary, final focus, grand crossfire',
    speechLengthSeconds: 240,
    replySpeechSeconds: 120,
    prepTimeSeconds: 180,
    poiAllowed: false,
    teams: 2,
    speakersPerTeam: 2,
    segments: [
      { name: 'Constructive 1 (Pro)', durationSeconds: 240, protectedTimeSeconds: 0, poiAllowed: false, poiCloseBeforeEndSeconds: 0, description: '4-minute opening constructive' },
      { name: 'Constructive 1 (Con)', durationSeconds: 240, protectedTimeSeconds: 0, poiAllowed: false, poiCloseBeforeEndSeconds: 0, description: '4-minute opening constructive' },
      { name: 'Crossfire 1', durationSeconds: 180, protectedTimeSeconds: 0, poiAllowed: false, poiCloseBeforeEndSeconds: 0, description: '3-minute crossfire' },
      { name: 'Rebuttal 1 (Pro)', durationSeconds: 240, protectedTimeSeconds: 0, poiAllowed: false, poiCloseBeforeEndSeconds: 0, description: '4-minute rebuttal' },
      { name: 'Rebuttal 1 (Con)', durationSeconds: 240, protectedTimeSeconds: 0, poiAllowed: false, poiCloseBeforeEndSeconds: 0, description: '4-minute rebuttal' },
      { name: 'Crossfire 2', durationSeconds: 180, protectedTimeSeconds: 0, poiAllowed: false, poiCloseBeforeEndSeconds: 0, description: '3-minute crossfire' },
      { name: 'Summary (Pro)', durationSeconds: 180, protectedTimeSeconds: 0, poiAllowed: false, poiCloseBeforeEndSeconds: 0, description: '2-minute summary' },
      { name: 'Summary (Con)', durationSeconds: 180, protectedTimeSeconds: 0, poiAllowed: false, poiCloseBeforeEndSeconds: 0, description: '2-minute summary' },
      { name: 'Grand Crossfire', durationSeconds: 180, protectedTimeSeconds: 0, poiAllowed: false, poiCloseBeforeEndSeconds: 0, description: '3-minute grand crossfire' },
      { name: 'Final Focus (Pro)', durationSeconds: 120, protectedTimeSeconds: 0, poiAllowed: false, poiCloseBeforeEndSeconds: 0, description: '2-minute final focus' },
      { name: 'Final Focus (Con)', durationSeconds: 120, protectedTimeSeconds: 0, poiAllowed: false, poiCloseBeforeEndSeconds: 0, description: '2-minute final focus' },
    ],
  },
  classroom: {
    id: 'classroom',
    name: 'Classroom Practice',
    description: 'Flexible - choose your own speech length',
    speechLengthSeconds: 300,
    replySpeechSeconds: 120,
    prepTimeSeconds: 300,
    poiAllowed: false,
    teams: 2,
    speakersPerTeam: 1,
    segments: [
      { name: 'Constructive', durationSeconds: 300, protectedTimeSeconds: 0, poiAllowed: false, poiCloseBeforeEndSeconds: 0, description: 'Opening speech' },
      { name: 'Rebuttal', durationSeconds: 180, protectedTimeSeconds: 0, poiAllowed: false, poiCloseBeforeEndSeconds: 0, description: 'Response to opposition' },
      { name: 'Reply', durationSeconds: 120, protectedTimeSeconds: 0, poiAllowed: false, poiCloseBeforeEndSeconds: 0, description: 'Closing reply' },
    ],
  },
  wsc: {
    id: 'wsc',
    name: "World Scholar's Cup",
    description: 'Team Debate - short constructives and rebuttals, check your round guide',
    speechLengthSeconds: 240,
    replySpeechSeconds: 120,
    prepTimeSeconds: 240,
    poiAllowed: false,
    teams: 2,
    speakersPerTeam: 3,
    segments: [
      { name: 'Proposition Constructive', durationSeconds: 240, protectedTimeSeconds: 0, poiAllowed: false, poiCloseBeforeEndSeconds: 0, description: 'Team case for the motion' },
      { name: 'Opposition Constructive', durationSeconds: 240, protectedTimeSeconds: 0, poiAllowed: false, poiCloseBeforeEndSeconds: 0, description: 'Team case against the motion' },
      { name: 'Proposition Rebuttal', durationSeconds: 120, protectedTimeSeconds: 0, poiAllowed: false, poiCloseBeforeEndSeconds: 0, description: 'Respond and weigh' },
      { name: 'Opposition Rebuttal', durationSeconds: 120, protectedTimeSeconds: 0, poiAllowed: false, poiCloseBeforeEndSeconds: 0, description: 'Respond and weigh' },
    ],
  },
  mun: {
    id: 'mun',
    name: 'Model United Nations',
    description: 'Committee style - speakers list, moderated and unmoderated caucus',
    speechLengthSeconds: 300,
    replySpeechSeconds: 0,
    prepTimeSeconds: 600,
    poiAllowed: false,
    teams: 1,
    speakersPerTeam: 1,
    segments: [
      { name: 'Speakers List (General Debate)', durationSeconds: 300, protectedTimeSeconds: 0, poiAllowed: false, poiCloseBeforeEndSeconds: 0, description: 'Opening statement as your delegation' },
      { name: 'Moderated Caucus', durationSeconds: 600, protectedTimeSeconds: 0, poiAllowed: false, poiCloseBeforeEndSeconds: 0, description: 'Short focused speeches on one subtopic' },
      { name: 'Unmoderated Caucus', durationSeconds: 600, protectedTimeSeconds: 0, poiAllowed: false, poiCloseBeforeEndSeconds: 0, description: 'Negotiate blocs and draft resolutions' },
      { name: 'Draft Resolution Debate', durationSeconds: 420, protectedTimeSeconds: 0, poiAllowed: false, poiCloseBeforeEndSeconds: 0, description: 'Present, defend and vote on a draft' },
    ],
  },
  'indian-parliament': {
    id: 'indian-parliament',
    name: 'Indian Parliamentary',
    description: 'Lok Sabha style - treasury bench against the opposition',
    speechLengthSeconds: 420,
    replySpeechSeconds: 180,
    prepTimeSeconds: 600,
    poiAllowed: true,
    teams: 2,
    speakersPerTeam: 2,
    segments: [
      { name: 'Treasury Bench (Government)', durationSeconds: 420, protectedTimeSeconds: 60, poiAllowed: true, poiCloseBeforeEndSeconds: 60, description: 'Lead speaker for the government' },
      { name: 'Opposition Bench', durationSeconds: 420, protectedTimeSeconds: 60, poiAllowed: true, poiCloseBeforeEndSeconds: 60, description: 'Lead speaker for the opposition' },
      { name: 'Government Rebuttal', durationSeconds: 300, protectedTimeSeconds: 0, poiAllowed: true, poiCloseBeforeEndSeconds: 30, description: 'Defend and rebuild' },
      { name: 'Opposition Rebuttal', durationSeconds: 300, protectedTimeSeconds: 0, poiAllowed: true, poiCloseBeforeEndSeconds: 30, description: 'Clash and weigh' },
      { name: 'Government Summary', durationSeconds: 180, protectedTimeSeconds: 0, poiAllowed: false, poiCloseBeforeEndSeconds: 0, description: 'Weigh the round' },
      { name: 'Opposition Summary', durationSeconds: 180, protectedTimeSeconds: 0, poiAllowed: false, poiCloseBeforeEndSeconds: 0, description: 'Weigh the round' },
    ],
  },
});

const FORMAT_ALIASES = Object.freeze({
  wsdc: 'wsdc',
  worldschool: 'wsdc',
  worldschools: 'wsdc',
  worldschoolsdebate: 'wsdc',
  wsd: 'wsdc',
  bp: 'bp',
  britishparliamentary: 'bp',
  parliamentary: 'bp',
  pf: 'pf',
  publicforum: 'pf',
  ld: 'ld',
  lincolndouglas: 'ld',
  classroom: 'classroom',
  practice: 'classroom',
  wsc: 'wsc',
  worldscholarscup: 'wsc',
  scholarscup: 'wsc',
  mun: 'mun',
  modelun: 'mun',
  modelunitednations: 'mun',
  indianparliament: 'indian-parliament',
  parliamentindia: 'indian-parliament',
  lokasabha: 'indian-parliament',
  india: 'indian-parliament',
});

export function normalizeFormatId(format) {
  const key = String(format ?? '').toLowerCase().replace(/[^a-z]/g, '');
  return FORMAT_ALIASES[key] ?? 'classroom';
}

export function getFormatConfig(format) {
  return DEBATE_FORMATS[normalizeFormatId(format)];
}

function actionError(message, status = 400) {
  const error = new Error(message);
  error.status = status;
  return error;
}

export function createRoomTimerState(formatId = 'wsdc') {
  return {
    formatId: normalizeFormatId(formatId),
    segmentIndex: 0,
    timer: { phase: 'idle', elapsedMs: 0, runningSince: null },
    prep: { phase: 'idle', elapsedMs: 0, runningSince: null },
    updatedAt: 0,
  };
}

function validClock(clock) {
  return Boolean(clock)
    && ['idle', 'running', 'paused', 'finished'].includes(clock.phase)
    && Number.isFinite(clock.elapsedMs) && clock.elapsedMs >= 0
    && (clock.runningSince === null || Number.isFinite(clock.runningSince));
}

export function parseRoomTimerState(raw, formatId) {
  const fallback = createRoomTimerState(formatId);
  let parsed;
  try { parsed = typeof raw === 'string' ? JSON.parse(raw) : raw; } catch { return fallback; }
  if (!parsed || typeof parsed !== 'object') return fallback;
  const format = DEBATE_FORMATS[normalizeFormatId(parsed.formatId)];
  if (!format || format.id !== normalizeFormatId(formatId)) return fallback;
  if (!Number.isInteger(parsed.segmentIndex) || parsed.segmentIndex < 0 || parsed.segmentIndex >= format.segments.length) return fallback;
  if (!validClock(parsed.timer) || !validClock(parsed.prep)) return fallback;
  return {
    formatId: format.id,
    segmentIndex: parsed.segmentIndex,
    timer: { phase: parsed.timer.phase, elapsedMs: parsed.timer.elapsedMs, runningSince: parsed.timer.runningSince },
    prep: { phase: parsed.prep.phase, elapsedMs: parsed.prep.elapsedMs, runningSince: parsed.prep.runningSince },
    updatedAt: Number.isFinite(parsed.updatedAt) ? parsed.updatedAt : 0,
  };
}

function clockElapsed(clock, nowMs) {
  const running = clock.phase === 'running' && Number.isFinite(clock.runningSince) ? Math.max(0, nowMs - clock.runningSince) : 0;
  return Math.max(0, clock.elapsedMs + running);
}

export function prepSnapshot(prep, prepTimeSeconds, nowMs) {
  const durationMs = prepTimeSeconds * 1000;
  const elapsedMs = clockElapsed(prep, nowMs);
  return {
    phase: prep.phase,
    durationSeconds: prepTimeSeconds,
    elapsedMs,
    remainingMs: Math.max(0, durationMs - elapsedMs),
    overtimeMs: Math.max(0, elapsedMs - durationMs),
  };
}

export function timerSnapshot(state, nowMs) {
  const format = DEBATE_FORMATS[state.formatId] ?? DEBATE_FORMATS.classroom;
  const segmentIndex = Math.min(state.segmentIndex, format.segments.length - 1);
  const segment = format.segments[segmentIndex];
  const durationMs = segment.durationSeconds * 1000;
  const elapsedMs = clockElapsed(state.timer, nowMs);
  const protectedMs = segment.protectedTimeSeconds * 1000;
  const poiCloseMs = durationMs - segment.poiCloseBeforeEndSeconds * 1000;
  return {
    formatId: format.id,
    formatName: format.name,
    segmentIndex,
    segmentCount: format.segments.length,
    segmentName: segment.name,
    segmentDescription: segment.description,
    phase: state.timer.phase,
    durationSeconds: segment.durationSeconds,
    elapsedMs,
    remainingMs: Math.max(0, durationMs - elapsedMs),
    overtimeMs: Math.max(0, elapsedMs - durationMs),
    protectedRemainingMs: Math.max(0, protectedMs - elapsedMs),
    poiAllowed: Boolean(segment.poiAllowed),
    poiWindowOpen: Boolean(segment.poiAllowed) && state.timer.phase === 'running' && elapsedMs >= protectedMs && elapsedMs < poiCloseMs,
    prep: prepSnapshot(state.prep, format.prepTimeSeconds, nowMs),
    serverTime: nowMs,
  };
}

const TIMER_ACTIONS = new Set(['start', 'pause', 'resume', 'next', 'previous', 'finish', 'reset']);
const PREP_ACTIONS = new Set(['prep-start', 'prep-pause', 'prep-resume', 'prep-reset']);

export function isTimerAction(action) {
  const value = String(action ?? '');
  return TIMER_ACTIONS.has(value) || PREP_ACTIONS.has(value);
}

export function applyRoomAction(state, action, nowMs) {
  const format = DEBATE_FORMATS[state.formatId] ?? DEBATE_FORMATS.classroom;
  const next = { ...state, timer: { ...state.timer }, prep: { ...state.prep }, updatedAt: nowMs };
  switch (String(action ?? '')) {
    case 'start':
      if (next.timer.phase === 'running') throw actionError('The speaker timer is already running.', 409);
      if (next.timer.phase === 'finished') throw actionError('The round is finished. Reset it to start again.', 409);
      next.timer.phase = 'running';
      next.timer.runningSince = nowMs;
      break;
    case 'pause':
      if (next.timer.phase !== 'running') throw actionError('The speaker timer is not running.', 409);
      next.timer.elapsedMs = clockElapsed(state.timer, nowMs);
      next.timer.runningSince = null;
      next.timer.phase = 'paused';
      break;
    case 'resume':
      if (next.timer.phase !== 'paused') throw actionError('The speaker timer is not paused.', 409);
      next.timer.phase = 'running';
      next.timer.runningSince = nowMs;
      break;
    case 'next':
      if (next.segmentIndex >= format.segments.length - 1) throw actionError('This is the last speech of the round.', 409);
      next.segmentIndex += 1;
      next.timer = { phase: 'idle', elapsedMs: 0, runningSince: null };
      break;
    case 'previous':
      if (next.segmentIndex <= 0) throw actionError('This is the first speech of the round.', 409);
      next.segmentIndex -= 1;
      next.timer = { phase: 'idle', elapsedMs: 0, runningSince: null };
      break;
    case 'finish':
      if (next.timer.phase === 'finished') throw actionError('The round is already finished.', 409);
      next.timer.elapsedMs = clockElapsed(state.timer, nowMs);
      next.timer.runningSince = null;
      next.timer.phase = 'finished';
      break;
    case 'reset':
      next.segmentIndex = 0;
      next.timer = { phase: 'idle', elapsedMs: 0, runningSince: null };
      next.prep = { phase: 'idle', elapsedMs: 0, runningSince: null };
      break;
    case 'prep-start':
      if (next.prep.phase === 'running') throw actionError('Prep time is already running.', 409);
      next.prep.phase = 'running';
      next.prep.runningSince = nowMs;
      break;
    case 'prep-pause':
      if (next.prep.phase !== 'running') throw actionError('Prep time is not running.', 409);
      next.prep.elapsedMs = clockElapsed(state.prep, nowMs);
      next.prep.runningSince = null;
      next.prep.phase = 'paused';
      break;
    case 'prep-resume':
      if (next.prep.phase !== 'paused') throw actionError('Prep time is not paused.', 409);
      next.prep.phase = 'running';
      next.prep.runningSince = nowMs;
      break;
    case 'prep-reset':
      next.prep = { phase: 'idle', elapsedMs: 0, runningSince: null };
      break;
    default:
      throw actionError('Unknown timer action.', 400);
  }
  return next;
}

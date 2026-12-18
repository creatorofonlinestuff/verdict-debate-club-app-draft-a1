// Format & workflow constraints: debate format timers and speech structures.
// An app feels personal when it molds itself around the user's exact rules,
// timers, and constraints — not a generic 3-minute timer.

export type SpeechSegment = {
  name: string;
  durationSeconds: number;
  protectedTimeSeconds: number; // time before POIs/interruptions allowed
  description: string;
};

export type DebateFormatConfig = {
  id: string;
  name: string;
  description: string;
  speechLengthSeconds: number; // default constructive speech length
  replySpeechSeconds: number;
  prepTimeSeconds: number;
  segments: SpeechSegment[];
  poiAllowed: boolean; // Points of Information
  teams: number; // teams per debate (2 for LD/PF, 4 for BP)
  speakersPerTeam: number;
};

// World Schools Debate Championship (WSDC) format
export const WSDC_FORMAT: DebateFormatConfig = {
  id: 'wsdc',
  name: 'World Schools',
  description: '8 speeches, 8 minutes constructive, 4-minute reply, POIs after first minute',
  speechLengthSeconds: 480,
  replySpeechSeconds: 240,
  prepTimeSeconds: 600, // 10 minutes impromptu prep
  segments: [
    { name: 'Opening Constructive (Prop 1)', durationSeconds: 480, protectedTimeSeconds: 60, description: 'First proposition speaker — define the motion, present the case' },
    { name: 'Opening Constructive (Opp 1)', durationSeconds: 480, protectedTimeSeconds: 60, description: 'First opposition speaker — respond, present counter-case' },
    { name: 'Substantive (Prop 2)', durationSeconds: 480, protectedTimeSeconds: 60, description: 'Second proposition — rebuild, extend' },
    { name: 'Substantive (Opp 2)', durationSeconds: 480, protectedTimeSeconds: 60, description: 'Second opposition — clash, extend' },
    { name: 'Substantive (Prop 3)', durationSeconds: 480, protectedTimeSeconds: 60, description: 'Third proposition — rebuttal focus' },
    { name: 'Substantive (Opp 3)', durationSeconds: 480, protectedTimeSeconds: 60, description: 'Third opposition — rebuttal focus' },
    { name: 'Reply (Opposition)', durationSeconds: 240, protectedTimeSeconds: 0, description: 'Opposition reply — biased summary, no new arguments' },
    { name: 'Reply (Proposition)', durationSeconds: 240, protectedTimeSeconds: 0, description: 'Proposition reply — biased summary, no new arguments' },
  ],
  poiAllowed: true,
  teams: 2,
  speakersPerTeam: 3,
};

// British Parliamentary format
export const BP_FORMAT: DebateFormatConfig = {
  id: 'bp',
  name: 'British Parliamentary',
  description: '4 teams, 7 minutes constructive, no reply speeches, POIs after first minute',
  speechLengthSeconds: 420,
  replySpeechSeconds: 0,
  prepTimeSeconds: 900, // 15 minutes impromptu prep
  segments: [
    { name: 'Opening Government (PM)', durationSeconds: 420, protectedTimeSeconds: 60, description: 'Prime Minister — define motion, present case' },
    { name: 'Opening Opposition (LO)', durationSeconds: 420, protectedTimeSeconds: 60, description: 'Leader of Opposition — respond, counter-case' },
    { name: 'Closing Government (DGM)', durationSeconds: 420, protectedTimeSeconds: 60, description: 'Deputy PM — extend, new argument' },
    { name: 'Closing Opposition (DLO)', durationSeconds: 420, protectedTimeSeconds: 60, description: 'Deputy LO — extend, clash' },
    { name: 'Government Whip', durationSeconds: 420, protectedTimeSeconds: 60, description: 'Government Whip — rebuttal summary' },
    { name: 'Opposition Whip', durationSeconds: 420, protectedTimeSeconds: 60, description: 'Opposition Whip — rebuttal summary' },
  ],
  poiAllowed: true,
  teams: 4,
  speakersPerTeam: 2,
};

// Lincoln-Douglas format
export const LD_FORMAT: DebateFormatConfig = {
  id: 'ld',
  name: 'Lincoln-Douglas',
  description: '1v1, value/criterion debate, 6-minute constructive, cross-examination',
  speechLengthSeconds: 360,
  replySpeechSeconds: 180, // 3-minute AR/NR
  prepTimeSeconds: 300, // 5 minutes prep
  segments: [
    { name: 'Affirmative Constructive', durationSeconds: 360, protectedTimeSeconds: 0, description: '6-minute AC — value, criterion, contentions' },
    { name: 'Cross-Examination (Neg questions Aff)', durationSeconds: 180, protectedTimeSeconds: 0, description: '3-minute cross-ex' },
    { name: 'Negative Constructive', durationSeconds: 360, protectedTimeSeconds: 0, description: '6-minute NC — case + rebuttal' },
    { name: 'Cross-Examination (Aff questions Neg)', durationSeconds: 180, protectedTimeSeconds: 0, description: '3-minute cross-ex' },
    { name: 'Affirmative Rebuttal', durationSeconds: 240, protectedTimeSeconds: 0, description: '4-minute rebuttal' },
    { name: 'Negative Rebuttal', durationSeconds: 360, protectedTimeSeconds: 0, description: '6-minute rebuttal' },
    { name: 'Affirmative Reply', durationSeconds: 180, protectedTimeSeconds: 0, description: '3-minute final reply' },
  ],
  poiAllowed: false,
  teams: 2,
  speakersPerTeam: 1,
};

// Public Forum format
export const PF_FORMAT: DebateFormatConfig = {
  id: 'pf',
  name: 'Public Forum',
  description: '2v2, 4-minute constructive, summary, final focus, grand crossfire',
  speechLengthSeconds: 240,
  replySpeechSeconds: 120, // 2-minute final focus
  prepTimeSeconds: 180, // 3 minutes prep
  segments: [
    { name: 'Constructive 1 (Pro)', durationSeconds: 240, protectedTimeSeconds: 0, description: '4-minute opening constructive' },
    { name: 'Constructive 1 (Con)', durationSeconds: 240, protectedTimeSeconds: 0, description: '4-minute opening constructive' },
    { name: 'Crossfire 1', durationSeconds: 180, protectedTimeSeconds: 0, description: '3-minute crossfire' },
    { name: 'Rebuttal 1 (Pro)', durationSeconds: 240, protectedTimeSeconds: 0, description: '4-minute rebuttal' },
    { name: 'Rebuttal 1 (Con)', durationSeconds: 240, protectedTimeSeconds: 0, description: '4-minute rebuttal' },
    { name: 'Crossfire 2', durationSeconds: 180, protectedTimeSeconds: 0, description: '3-minute crossfire' },
    { name: 'Summary (Pro)', durationSeconds: 180, protectedTimeSeconds: 0, description: '2-minute summary' },
    { name: 'Summary (Con)', durationSeconds: 180, protectedTimeSeconds: 0, description: '2-minute summary' },
    { name: 'Grand Crossfire', durationSeconds: 180, protectedTimeSeconds: 0, description: '3-minute grand crossfire' },
    { name: 'Final Focus (Pro)', durationSeconds: 120, protectedTimeSeconds: 0, description: '2-minute final focus' },
    { name: 'Final Focus (Con)', durationSeconds: 120, protectedTimeSeconds: 0, description: '2-minute final focus' },
  ],
  poiAllowed: false,
  teams: 2,
  speakersPerTeam: 2,
};

export const DEBATE_FORMATS: Record<string, DebateFormatConfig> = {
  wsdc: WSDC_FORMAT,
  bp: BP_FORMAT,
  ld: LD_FORMAT,
  pf: PF_FORMAT,
  classroom: {
    id: 'classroom',
    name: 'Classroom Practice',
    description: 'Flexible — choose your own speech length',
    speechLengthSeconds: 300,
    replySpeechSeconds: 120,
    prepTimeSeconds: 300,
    segments: [
      { name: 'Constructive', durationSeconds: 300, protectedTimeSeconds: 0, description: 'Opening speech' },
      { name: 'Rebuttal', durationSeconds: 180, protectedTimeSeconds: 0, description: 'Response to opposition' },
      { name: 'Reply', durationSeconds: 120, protectedTimeSeconds: 0, description: 'Closing reply' },
    ],
    poiAllowed: false,
    teams: 2,
    speakersPerTeam: 1,
  },
};

export function getFormatConfig(format: string | null): DebateFormatConfig {
  if (!format) return DEBATE_FORMATS.classroom;
  const key = format.trim().toLowerCase().replace(/\s+/g, '');
  return DEBATE_FORMATS[key] ?? DEBATE_FORMATS.classroom;
}

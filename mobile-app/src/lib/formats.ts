import type { TimerSegment } from './timer';

export type TimerFormat = { id: string; name: string; note: string; segments: TimerSegment[] };

const speech = (name: string, minutes: number, options: Partial<TimerSegment> = {}): TimerSegment => ({
  name,
  durationSeconds: Math.round(minutes * 60),
  protectedTimeSeconds: options.protectedTimeSeconds ?? 60,
  poiAllowed: options.poiAllowed ?? true,
  poiCloseBeforeEndSeconds: options.poiCloseBeforeEndSeconds ?? 60,
});

export const TIMER_FORMATS: TimerFormat[] = [
  {
    id: 'wsdc',
    name: 'WSDC',
    note: '8-minute speeches · 1 min protected · POIs from minute 1 to minute 7',
    segments: [
      speech('Prime Minister', 8), speech('Leader of Opposition', 8),
      speech('Deputy Prime Minister', 8), speech('Deputy Leader of Opposition', 8),
      speech('Government Whip', 8), speech('Opposition Whip', 8),
      speech('Government Reply', 4, { protectedTimeSeconds: 0, poiAllowed: false }),
      speech('Opposition Reply', 4, { protectedTimeSeconds: 0, poiAllowed: false }),
    ],
  },
  {
    id: 'bp',
    name: 'British Parliamentary',
    note: '7-minute speeches · POIs after the first minute',
    segments: ['Prime Minister', 'Leader of Opposition', 'Deputy Prime Minister', 'Deputy Leader of Opposition', 'Member of Government', 'Member of Opposition', 'Government Whip', 'Opposition Whip']
      .map(name => speech(name, 7)),
  },
  {
    id: 'pf',
    name: 'Public Forum',
    note: 'Constructive 4 · rebuttal 4 · summary 3 · final focus 2',
    segments: [
      speech('Team A Constructive', 4, { protectedTimeSeconds: 60 }),
      speech('Team B Constructive', 4, { protectedTimeSeconds: 60 }),
      speech('Team A Rebuttal', 4),
      speech('Team B Rebuttal', 4),
      speech('Team A Summary', 3),
      speech('Team B Summary', 3),
      speech('Team A Final Focus', 2, { poiAllowed: false }),
      speech('Team B Final Focus', 2, { poiAllowed: false }),
    ],
  },
];

export const DEFAULT_FORMAT = TIMER_FORMATS[0];

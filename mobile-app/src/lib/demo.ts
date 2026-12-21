// A small, deterministic demo room so every screen is useful before a server
// round is joined. The fairness maths running over it is the shared web core.

import type { JudgeProfile } from '../core';

export type DemoSchool = { id: string; name: string };

export const DEMO_TEAMS = [
  { id: 'team-cathedral', name: 'Cathedral A', side: 'prop' as const },
  { id: 'team-hillview', name: 'Hillview B', side: 'opp' as const },
];

export const DEMO_SPEAKERS = [
  { id: 'spk-aarav', name: 'Aarav Mehta', school: 'Cathedral', teamId: 'team-cathedral', role: '1st Proposition', wins: 7, losses: 1 },
  { id: 'spk-sofia', name: 'Sofia Okafor', school: 'Cathedral', teamId: 'team-cathedral', role: '2nd Proposition', wins: 7, losses: 1 },
  { id: 'spk-lea', name: 'Léa Nguyen', school: 'Hillview', teamId: 'team-hillview', role: '1st Opposition', wins: 5, losses: 3 },
  { id: 'spk-ibrahim', name: 'Ibrahim Yusuf', school: 'Hillview', teamId: 'team-hillview', role: '2nd Opposition', wins: 5, losses: 3 },
];

export const DEMO_JUDGES: JudgeProfile[] = [
  { id: 'judge-harsh', name: 'Judge Harsh (original)', school: 'Riverside', club: 'Northside', reliability: 0.9 },
  { id: 'judge-lena', name: 'Lena Park', school: 'Hillview', reliability: 0.84 },
  { id: 'judge-omar', name: 'Omar Haddad', school: 'Lakeview', reliability: 0.76 },
  { id: 'judge-priya', name: 'Priya Raman', school: 'Westgate', reliability: 0.64 },
  { id: 'judge-friend', name: 'Friend of appellant', school: 'Cathedral', reliability: 0.95 },
  { id: 'judge-coach', name: 'Team coach', club: 'Cathedral', reliability: 0.9, coached: ['team-cathedral'] },
  { id: 'judge-prior', name: 'Previous round judge', school: 'Eastfield', reliability: 0.8, judgedTeams: ['team-cathedral'] },
];

export const DEMO_APPELLANT = 'team-cathedral';
export const BLIND_SECRET = 'verdict-mobile-demo-secret-2026';

/** Rubric responses from three judges with deliberately different severity. */
export const DEMO_RUBRIC_RESPONSES = DEMO_JUDGES.slice(0, 4).flatMap((judge, judgeIndex) =>
  DEMO_SPEAKERS.flatMap((speaker, speakerIndex) =>
    ['matter', 'manner', 'method'].map((criterion, criterionIndex) => ({
      speaker: speaker.id,
      judge: judge.id,
      criterion,
      side: speakerIndex % 2 ? 'opp' as const : 'prop' as const,
      score: Math.max(0, Math.min(10, Math.round(6.4 + (speakerIndex - 1.5) * 0.7 - judgeIndex * 0.45 - criterionIndex * 0.2))),
    })),
  ),
);

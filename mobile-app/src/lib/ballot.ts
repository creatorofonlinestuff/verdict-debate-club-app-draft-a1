// Pure ballot-draft model for the mobile judge flow.

export type BallotDraft = {
  roundId: string;
  judge: string;
  /** Speaker aliases, best first. */
  rankings: string[];
  speakerPoints: Record<string, number>;
  rubric: Record<string, number>;
  submittedAt: string | null;
};

export const RUBRIC_CRITERIA = [
  { id: 'matter', label: 'Matter', hint: 'Claims, evidence and impact comparison', max: 30 },
  { id: 'manner', label: 'Manner', hint: 'Delivery, structure and presence', max: 30 },
  { id: 'method', label: 'Method', hint: 'Role fulfilment and strategic choices', max: 30 },
] as const;

export function createBallot(roundId: string, judge: string, aliases: string[]): BallotDraft {
  const clean = [...new Set(aliases.filter(Boolean))];
  return {
    roundId: String(roundId || 'round'),
    judge: String(judge || 'Judge'),
    rankings: clean,
    speakerPoints: Object.fromEntries(clean.map(alias => [alias, 75])),
    rubric: Object.fromEntries(RUBRIC_CRITERIA.map(criterion => [criterion.id, Math.round(criterion.max * 0.7)])),
    submittedAt: null,
  };
}

export function moveRanking(ballot: BallotDraft, alias: string, delta: number): BallotDraft {
  const index = ballot.rankings.indexOf(alias);
  if (index < 0) return ballot;
  const target = Math.max(0, Math.min(ballot.rankings.length - 1, index + Math.sign(delta)));
  if (target === index) return ballot;
  const rankings = [...ballot.rankings];
  [rankings[index], rankings[target]] = [rankings[target], rankings[index]];
  return { ...ballot, rankings };
}

export function setSpeakerPoint(ballot: BallotDraft, alias: string, value: number): BallotDraft {
  if (!ballot.rankings.includes(alias)) return ballot;
  return { ...ballot, speakerPoints: { ...ballot.speakerPoints, [alias]: Math.max(0, Math.min(100, Math.round(value * 2) / 2)) } };
}

export function setRubricScore(ballot: BallotDraft, criterion: string, value: number): BallotDraft {
  const max = RUBRIC_CRITERIA.find(row => row.id === criterion)?.max ?? 30;
  return { ...ballot, rubric: { ...ballot.rubric, [criterion]: Math.max(0, Math.min(max, Math.round(value))) } };
}

export function ballotTotal(ballot: BallotDraft): number {
  return RUBRIC_CRITERIA.reduce((total, criterion) => total + (ballot.rubric[criterion.id] ?? 0), 0);
}

export function ballotValid(ballot: BallotDraft): { ok: boolean; errors: string[] } {
  const errors: string[] = [];
  if (!ballot.rankings.length) errors.push('Rank at least one speaker.');
  if (new Set(ballot.rankings).size !== ballot.rankings.length) errors.push('A speaker is ranked twice.');
  if (Object.values(ballot.speakerPoints).some(value => !Number.isFinite(value) || value < 0 || value > 100)) errors.push('Speaker points must be 0-100.');
  if (ballot.submittedAt) errors.push('This ballot is already locked.');
  return { ok: errors.length === 0, errors };
}

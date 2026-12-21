// Formal student appeal and independent peer review.
//
// A contested ballot is not re-decided by the judge who wrote it. The appeal
// cites the rubric, the conflict-of-interest screen removes anyone tied to the
// appellant (same school or club, their coach, a judge who already saw them, a
// declared conflict), and the remaining three judges rank the remedies:
//
//   uphold      keep the original result
//   recalibrate replace the outlier score with the panel's calibrated score
//   rejudge     send the round back for a fresh panel
//
// Their votes are weighted by Dawid-Skene reliability (a judge whose labels
// disagree systematically with the latent truth loses influence) and combined
// with the Schulze beatpath method, so a Condorcet winner is respected and a
// cycle is reported as a Smith set instead of being silently broken.

import { dawidSkene, robustPanelAggregate, type JudgeLabel } from './dawidSkene';
import { schulzeRank } from './socialChoice';

export type AppealGround = 'scoring' | 'procedure' | 'bias' | 'evidence';
export type AppealOutcome = 'uphold' | 'recalibrate' | 'rejudge';

export const APPEAL_OUTCOMES: AppealOutcome[] = ['uphold', 'recalibrate', 'rejudge'];

export type RubricCitation = {
  criterion: string;
  awarded?: number;
  maxScore?: number;
  comment: string;
  disputed?: boolean;
};

export type Appeal = {
  id: string;
  roundId: string;
  appellantId: string;
  teamId?: string;
  originalJudge?: string;
  /** Appellant's affiliation, used only for the COI screen. */
  school?: string;
  club?: string;
  ground: AppealGround;
  citations: RubricCitation[];
  requested?: AppealOutcome;
  statement?: string;
};

export type JudgeProfile = {
  id: string;
  name?: string;
  school?: string;
  club?: string;
  /** Participants this judge coaches. */
  coached?: string[];
  /** Participants (or teams) this judge has already judged. */
  judgedTeams?: string[];
  declaredConflicts?: string[];
  /** Historical Dawid-Skene reliability, 0..1, used only to order the panel. */
  reliability?: number;
};

export type CoiReason = 'self' | 'original-judge' | 'school' | 'club' | 'coach' | 'prior-round' | 'declared' | 'panel-balance';

export type CoiFinding = { judge: string; reason: CoiReason; detail: string };

export type PanelSelection = {
  panel: JudgeProfile[];
  excluded: CoiFinding[];
  checked: number;
  /** True when no candidate was removed for an actual conflict. */
  clean: boolean;
  shortage: boolean;
  requested: number;
};

export type AppealVote = {
  judge: string;
  /** Ranked remedies, best first. */
  ranking: AppealOutcome[];
  /** Replacement rubric total when the judge chooses recalibrate. */
  proposedScore?: number;
  /** Per-criterion label: 0 = original score correct, 1 = outlier. */
  criterionLabels?: Record<string, number>;
};

export type JudgeReliability = { judge: string; reliability: number; weight: number; ballots: number };

export type AppealDecision = {
  outcome: AppealOutcome | 'no-panel';
  consensusRanking: AppealOutcome[];
  condorcetWinner: AppealOutcome | null;
  smithSet: string[];
  tied: [string, string][];
  reliability: JudgeReliability[];
  ballots: AppealOutcome[][];
  panelSize: number;
  coi: PanelSelection;
  originalScore: number | null;
  calibratedScore: number | null;
  discrepancy: number | null;
  rationale: string[];
};

export type PanelOptions = {
  /** Desired panel size (default 3). */
  size?: number;
  /** The judge whose ballot is under appeal. */
  originalJudge?: string;
  /** At most this many judges from one school (default 1). */
  maxPerSchool?: number;
};

const norm = (value: unknown): string => String(value ?? '').trim().toLowerCase();
const round = (value: number, places = 3): number => Math.round(value * 10 ** places) / 10 ** places;

function cleanOutcomes(ranking: AppealOutcome[]): AppealOutcome[] {
  const seen = new Set<AppealOutcome>();
  const result: AppealOutcome[] = [];
  for (const outcome of Array.isArray(ranking) ? ranking : []) {
    if (!APPEAL_OUTCOMES.includes(outcome) || seen.has(outcome)) continue;
    seen.add(outcome);
    result.push(outcome);
  }
  return result;
}

/**
 * Conflict-of-interest screen and panel draw. Conflicted candidates are
 * reported, never silently replaced: a shortage is visible to the organiser.
 */
export function selectAppealPanel(appeal: Appeal, candidates: JudgeProfile[], options: PanelOptions = {}): PanelSelection {
  const requested = Math.max(1, Math.min(9, Math.round(options.size ?? 3)));
  const maxPerSchool = Math.max(1, Math.round(options.maxPerSchool ?? 1));
  const originalJudge = String(options.originalJudge ?? appeal?.originalJudge ?? '').trim();
  const appellant = String(appeal?.appellantId ?? '').trim();
  const team = String(appeal?.teamId ?? '').trim();
  const targets = new Set([appellant, team].filter(Boolean));
  const school = norm(appeal?.school);
  const club = norm(appeal?.club);
  const pool = (Array.isArray(candidates) ? candidates : [])
    .filter(candidate => candidate && String(candidate.id ?? '').trim())
    .map(candidate => ({ ...candidate, id: String(candidate.id).trim() }))
    .sort((left, right) => (right.reliability ?? 0) - (left.reliability ?? 0) || left.id.localeCompare(right.id));

  const excluded: CoiFinding[] = [];
  const eligible: JudgeProfile[] = [];
  for (const candidate of pool) {
    const conflict = (reason: CoiReason, detail: string): void => { excluded.push({ judge: candidate.id, reason, detail }); };
    if (targets.has(candidate.id)) { conflict('self', 'Candidate is the appellant or their team.'); continue; }
    if (originalJudge && candidate.id === originalJudge) { conflict('original-judge', 'The judge whose ballot is appealed cannot review it.'); continue; }
    if (school && norm(candidate.school) === school) { conflict('school', `Shares the appellant's school (${candidate.school}).`); continue; }
    if (club && norm(candidate.club) === club) { conflict('club', `Shares the appellant's club (${candidate.club}).`); continue; }
    const coached = (candidate.coached ?? []).map(norm);
    if ([...targets].some(target => coached.includes(norm(target)))) { conflict('coach', 'Coaches a participant in this appeal.'); continue; }
    const judged = (candidate.judgedTeams ?? []).map(norm);
    if ([...targets].some(target => judged.includes(norm(target)))) { conflict('prior-round', 'Already judged this participant or team.'); continue; }
    const declared = (candidate.declaredConflicts ?? []).map(norm);
    if ([...targets, norm(appeal?.roundId)].some(target => target && declared.includes(target))) { conflict('declared', 'Declared a conflict for this round or participant.'); continue; }
    eligible.push(candidate);
  }

  const panel: JudgeProfile[] = [];
  const schoolCount = new Map<string, number>();
  for (const candidate of eligible) {
    if (panel.length >= requested) break;
    const key = norm(candidate.school);
    if (key && (schoolCount.get(key) ?? 0) >= maxPerSchool) {
      excluded.push({ judge: candidate.id, reason: 'panel-balance', detail: 'Panel already has a judge from this school.' });
      continue;
    }
    panel.push(candidate);
    if (key) schoolCount.set(key, (schoolCount.get(key) ?? 0) + 1);
  }

  return {
    panel,
    excluded,
    checked: pool.length,
    clean: excluded.every(finding => finding.reason === 'panel-balance'),
    shortage: panel.length < requested,
    requested,
  };
}

export type AdjudicateInput = {
  appeal: Appeal;
  panel: PanelSelection;
  votes: AppealVote[];
  /** The ballot's original rubric total. */
  originalScore?: number;
  /** Minimum |calibrated - original| that counts as a material outlier (default 0.25). */
  materiality?: number;
};

/**
 * Reliability-weighted Schulze consensus over the panel's remedies, followed
 * by a materiality check on any recalibration.
 */
export function adjudicateAppeal(input: AdjudicateInput): AppealDecision {
  const appeal = input.appeal;
  const coi = input.panel;
  const panelIds = new Set((coi?.panel ?? []).map(judge => judge.id));
  const rawVotes = Array.isArray(input.votes) ? input.votes : [];
  const votes = rawVotes.filter(vote => panelIds.has(String(vote?.judge ?? '')));
  const ignored = rawVotes.filter(vote => !panelIds.has(String(vote?.judge ?? ''))).map(vote => String(vote?.judge ?? 'unknown'));
  const rationale: string[] = [];
  const originalScore = Number.isFinite(Number(input.originalScore)) ? Number(input.originalScore) : null;

  if (!panelIds.size || !votes.length) {
    return {
      outcome: 'no-panel',
      consensusRanking: [],
      condorcetWinner: null,
      smithSet: [],
      tied: [],
      reliability: [],
      ballots: [],
      panelSize: panelIds.size,
      coi,
      originalScore,
      calibratedScore: null,
      discrepancy: null,
      rationale: [
        panelIds.size ? 'The seated panel returned no ranked votes.' : 'No conflict-free judge was available; the appeal waits for a new panel.',
        ...(ignored.length ? [`Ignored ${ignored.length} vote(s) from judges outside the seated panel: ${ignored.join(', ')}.`] : []),
      ],
    };
  }

  // Dawid-Skene labels: each cited criterion is an item, each judge a rater.
  const criteria = [...new Set((appeal?.citations ?? []).map(citation => String(citation?.criterion ?? '').trim()).filter(Boolean))];
  const items = criteria.length ? criteria : ['overall'];
  const labels: JudgeLabel[] = [];
  for (const vote of votes) {
    for (const item of items) {
      const explicit = Number(vote?.criterionLabels?.[item]);
      const label = Number.isFinite(explicit) ? (explicit > 0 ? 1 : 0) : (vote.ranking?.[0] === 'uphold' ? 0 : 1);
      labels.push({ judge: String(vote.judge), item, label });
    }
  }
  const ds = dawidSkene(labels, { classes: 2, iterations: 200, tolerance: 1e-8 });
  const reliabilityById = new Map(ds.judges.map(judge => [judge.judge, judge.reliability]));
  const reliability: JudgeReliability[] = votes.map(vote => {
    const reliabilityValue = reliabilityById.get(String(vote.judge)) ?? 0.5;
    const weight = 1 + 4 * Math.max(0, Math.min(1, reliabilityValue));
    return { judge: String(vote.judge), reliability: round(reliabilityValue), weight: round(weight), ballots: Math.max(1, Math.round(weight)) };
  });

  // Reliability-weighted ranked ballots: every judge keeps a voice, a reliable
  // judge's ranking is repeated proportionally more often.
  const ballots: AppealOutcome[][] = [];
  for (const vote of votes) {
    const ranking = cleanOutcomes(vote.ranking);
    if (!ranking.length) continue;
    const row = reliability.find(entry => entry.judge === String(vote.judge));
    for (let copy = 0; copy < (row?.ballots ?? 1); copy += 1) ballots.push(ranking);
  }
  if (!ballots.length) {
    return {
      outcome: 'no-panel', consensusRanking: [], condorcetWinner: null, smithSet: [], tied: [], reliability, ballots,
      panelSize: panelIds.size, coi, originalScore, calibratedScore: null, discrepancy: null,
      rationale: ['No valid ranked ballot was returned by the seated panel.'],
    };
  }

  const schulze = schulzeRank(ballots, APPEAL_OUTCOMES);
  const consensusRanking = schulze.ranking.filter((outcome): outcome is AppealOutcome => APPEAL_OUTCOMES.includes(outcome as AppealOutcome));
  let outcome: AppealOutcome | 'no-panel' = (schulze.condorcetWinner as AppealOutcome | null) ?? consensusRanking[0] ?? 'no-panel';

  let calibratedScore: number | null = null;
  let discrepancy: number | null = null;
  if (outcome === 'recalibrate') {
    const proposed = votes.map(vote => Number(vote.proposedScore)).filter(value => Number.isFinite(value));
    if (!proposed.length) {
      outcome = 'rejudge';
      rationale.push('The panel chose recalibration but supplied no replacement score; the round is remanded instead.');
    } else {
      const aggregate = robustPanelAggregate(proposed);
      calibratedScore = aggregate.consensus;
      discrepancy = originalScore === null ? null : round(calibratedScore - originalScore);
      const materiality = Math.max(0, Number(input.materiality ?? 0.25));
      if (originalScore !== null && Math.abs(discrepancy ?? 0) < materiality) {
        rationale.push(`Recalibration moved the score by only ${round(discrepancy ?? 0)} (materiality ${materiality}); the result stands.`);
        outcome = 'uphold';
      } else {
        rationale.push(`Outlier score recalibrated from ${originalScore ?? 'n/a'} to ${calibratedScore} (robust Huber consensus of ${proposed.length} proposals).`);
      }
    }
  }

  rationale.unshift(`Panel of ${panelIds.size} (${votes.length} ranked vote${votes.length === 1 ? '' : 's'}); COI screen excluded ${coi.excluded.length} candidate${coi.excluded.length === 1 ? '' : 's'} of ${coi.checked}.`);
  if (schulze.condorcetWinner) rationale.push(`Condorcet winner: ${schulze.condorcetWinner}.`);
  else if (schulze.topCycle.length > 1) rationale.push(`No Condorcet winner; the Smith set { ${schulze.topCycle.join(', ')} } was resolved by beatpath ranking.`);
  rationale.push(`Dawid-Skene reliability: ${reliability.map(row => `${row.judge} ${row.reliability.toFixed(2)}`).join(' · ')}.`);
  if (ignored.length) rationale.push(`Ignored ${ignored.length} vote(s) from judges outside the seated panel: ${ignored.join(', ')}.`);

  return {
    outcome,
    consensusRanking,
    condorcetWinner: (schulze.condorcetWinner as AppealOutcome | null) ?? null,
    smithSet: schulze.topCycle,
    tied: schulze.tied,
    reliability,
    ballots,
    panelSize: panelIds.size,
    coi,
    originalScore,
    calibratedScore,
    discrepancy,
    rationale,
  };
}

// Adjudication engine: decompose speeches into Claim / Warrant / Data /
// Impact, weigh impacts on magnitude, probability, timeframe and
// reversibility, then write a deterministic RFD with speaker points and
// fallacy review. Every score is derived from the flow and the transcripts -
// nothing is random, so a ballot can be re-run and audited.

import {
  buildClashGraph,
  deliveryMetrics,
  detectFallacies,
  flowColumns,
  type FallacyFlag,
  type FlowCard,
  type FlowSide,
} from '../flow';
import { scoreRubric, toSpeakerPoints, type RubricResult } from '../models/rubric';

export type ImpactCalculus = {
  /** 0..1 - how many people, how much of the good, how large the change. */
  magnitude: number;
  /** 0..1 - how likely the impact actually happens. */
  probability: number;
  /** 0..1 - sooner impacts weigh more in a competitive round. */
  timeframe: number;
  /** 0..1 - irreversible harm is weighed more heavily than a reversible one. */
  reversibility: number;
};

export type ArgumentDecomposition = {
  id: string;
  side: FlowSide;
  claim: string;
  warrant: string;
  data: string;
  impact: string;
  calculus: ImpactCalculus;
  sourceSpeech: number;
};

export type ImpactComparison = {
  winner: 'proposition' | 'opposition' | 'tie';
  margin: number;
  propositionScore: number;
  oppositionScore: number;
  explanation: string[];
};

export type SpeakerScore = {
  segmentIndex: number;
  speaker: string;
  side: FlowSide;
  points: number;
  scale: 'wsdc' | 'bp';
  rubric: RubricResult;
};

export type FallacyAlert = { segmentIndex: number; cardId: string; flag: FallacyFlag };

export type VotingIssue = { id: string; side: FlowSide; title: string; detail: string; weight: number };

/** The exact rebuttal the losing side needed, for the post-round drill. */
export type BallotDrill = {
  side: 'proposition' | 'opposition';
  target: string;
  rebuttal: string;
  weighing: string;
  poi: string;
};

export type Ballot = {
  motion: string;
  formatId: string;
  winner: 'proposition' | 'opposition' | 'tie';
  decisionMargin: number;
  rfd: string;
  rfdParagraphs: string[];
  speakerScores: SpeakerScore[];
  clash: {
    propositionSurviving: number;
    oppositionSurviving: number;
    dropped: { id: string; side: FlowSide; claim: string }[];
  };
  fallacyAlerts: FallacyAlert[];
  weighing: { proposition: number; opposition: number };
  arguments: ArgumentDecomposition[];
  votingIssues: VotingIssue[];
  drill: BallotDrill | null;
};

const clamp = (value: number, min: number, max: number): number => Math.max(min, Math.min(max, value));
const round = (value: number): number => Math.round(value * 1000) / 1000;
const clean = (value: unknown, max: number): string => String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, max);

const sentences = (text: string): string[] =>
  String(text ?? '').split(/(?<=[.!?])\s+|\n+/).map(sentence => sentence.replace(/\s+/g, ' ').trim()).filter(sentence => sentence.split(/\s+/).length >= 3).slice(0, 80);

const countCue = (text: string, pattern: RegExp): number => (text.match(pattern) ?? []).length;

/** Read impact calculus cues out of a passage. Absent cues stay neutral at 0.5. */
export function parseImpactCalculus(text: string): ImpactCalculus {
  const value = String(text ?? '');
  const lower = value.toLowerCase();
  const numbers = countCue(lower, /\b\d[\d,.]*\s*(?:million|billion|thousand|people|lives|children|students|jobs|rupees|dollars|percent|%)\b/g);
  const scaleCues = countCue(lower, /\b(?:all|every|entire|whole|millions?|billions?|unprecedented|existential|collapse|catastroph\w*|genocide|war|lives?|death\w*)\b/g);
  const magnitude = clamp(0.35 + numbers * 0.12 + scaleCues * 0.09, 0.05, 1);

  const certain = countCue(lower, /\b(will|must|inevitably|proves?|demonstrated|already)\b/g);
  const likely = countCue(lower, /\b(likely|probably|most likely|tends? to|evidence shows)\b/g);
  const speculative = countCue(lower, /\b(may|could|might|perhaps|possibly|potentially|imagine)\b/g);
  const probability = clamp(0.5 + certain * 0.12 + likely * 0.08 - speculative * 0.1, 0.05, 1);

  const soon = countCue(lower, /\b(now|today|immediate\w*|short[- ]term|this year|next year|urgent)\b/g);
  const far = countCue(lower, /\b(long[- ]term|decades?|generations?|eventually|future|century)\b/g);
  const timeframe = clamp(0.6 + soon * 0.12 - far * 0.1, 0.1, 1);

  const permanent = countCue(lower, /\b(irreversible|permanent\w*|cannot be undone|no going back|point of no return|forever)\b/g);
  const reversible = countCue(lower, /\b(reversible|temporary|can be undone|repair\w*|rebuild\w*|short-lived)\b/g);
  const reversibility = clamp(0.6 + permanent * 0.14 - reversible * 0.14, 0.1, 1);

  return { magnitude: round(magnitude), probability: round(probability), timeframe: round(timeframe), reversibility: round(reversibility) };
}

/** Competitive weight of an impact, 0..1. Softer timeframe/reversibility discounts, never zeroes. */
export function impactScore(calculus: ImpactCalculus): number {
  const normalized: ImpactCalculus = {
    magnitude: clamp(calculus.magnitude, 0, 1),
    probability: clamp(calculus.probability, 0, 1),
    timeframe: clamp(calculus.timeframe, 0, 1),
    reversibility: clamp(calculus.reversibility, 0, 1),
  };
  const timeWeight = 0.55 + normalized.timeframe * 0.45;
  const permanenceWeight = 0.55 + normalized.reversibility * 0.45;
  return round(normalized.magnitude * normalized.probability * timeWeight * permanenceWeight);
}

const CLAIM_CUE = /\b(we (?:should|must|will|argue|contend|propose|believe)|this house|the (?:key|point|problem|solution|reason|impact)|it is (?:clear|evident)|therefore|thus|hence)\b/i;
const WARRANT_CUE = /\b(because|since|as a result|which means|leads to|results in|so that|mechanism|by)\b/i;
const DATA_CUE = /\b(evidence|data|study|report|survey|research|statistic|according to|\d[\d,.]*\s*(?:%|percent|million|billion|people|lives)|for example|for instance)\b/i;
const IMPACT_CUE = /\b(impact|harm|benefit|affects?|costs?|lives?|children|students|economy|health|safety|rights|future|suffering|death)\b/i;

/**
 * Split one passage into the four pieces an adjudicator listens for. Missing
 * pieces are reported as empty strings rather than invented.
 */
export function decomposeArgument(text: string, options: { side?: FlowSide; sourceSpeech?: number; id?: string } = {}): ArgumentDecomposition {
  const value = clean(text, 4_000);
  const parts = sentences(value);
  const claim = parts.find(part => CLAIM_CUE.test(part)) ?? parts[0] ?? value.slice(0, 240);
  const warrant = parts.find(part => part !== claim && WARRANT_CUE.test(part)) ?? '';
  const data = parts.find(part => part !== claim && part !== warrant && DATA_CUE.test(part)) ?? '';
  const impact = [...parts].reverse().find(part => part !== claim && part !== warrant && part !== data && IMPACT_CUE.test(part)) ?? '';
  return {
    id: clean(options.id, 120) || `arg-${options.sourceSpeech ?? 0}-${claim.slice(0, 24)}`,
    side: options.side ?? 'neutral',
    claim: claim.slice(0, 400),
    warrant: warrant.slice(0, 600),
    data: data.slice(0, 400),
    impact: impact.slice(0, 400),
    calculus: parseImpactCalculus(value),
    sourceSpeech: Math.max(0, Math.round(options.sourceSpeech ?? 0)),
  };
}

/** Decompose a longer case into up to eight arguments, one per claim cluster. */
export function decomposeCase(text: string, side: FlowSide = 'neutral', sourceSpeech = 0): ArgumentDecomposition[] {
  const parts = sentences(text);
  if (!parts.length) return [];
  const arguments_: ArgumentDecomposition[] = [];
  let buffer: string[] = [];
  const flush = () => {
    if (!buffer.length || arguments_.length >= 8) return;
    arguments_.push(decomposeArgument(buffer.join(' '), { side, sourceSpeech, id: `case-${sourceSpeech}-${arguments_.length + 1}` }));
    buffer = [];
  };
  for (const sentence of parts) {
    const startsClaim = CLAIM_CUE.test(sentence) || /^\d+[.)]\s/.test(sentence);
    if (startsClaim && buffer.length) flush();
    buffer.push(sentence);
    if (buffer.join(' ').split(/\s+/).length > 90) flush();
  }
  flush();
  return arguments_;
}

/** Compare two impacts calculus-by-calculus and explain the weighing. */
export function compareImpacts(left: ImpactCalculus, right: ImpactCalculus, labels: { left?: string; right?: string } = {}): ImpactComparison {
  const leftLabel = labels.left ?? 'Proposition';
  const rightLabel = labels.right ?? 'Opposition';
  const leftScore = impactScore(left);
  const rightScore = impactScore(right);
  const margin = round(Math.abs(leftScore - rightScore));
  const winner: ImpactComparison['winner'] = margin < 0.02 ? 'tie' : leftScore > rightScore ? 'proposition' : 'opposition';
  const dimensions: { key: keyof ImpactCalculus; label: string }[] = [
    { key: 'magnitude', label: 'magnitude' },
    { key: 'probability', label: 'probability' },
    { key: 'timeframe', label: 'timeframe' },
    { key: 'reversibility', label: 'reversibility' },
  ];
  const explanation = dimensions.map(({ key, label }) => {
    const leftValue = left[key];
    const rightValue = right[key];
    if (Math.abs(leftValue - rightValue) < 0.05) return `${label[0].toUpperCase()}${label.slice(1)} is comparable (${leftValue} vs ${rightValue}).`;
    return leftValue > rightValue
      ? `${leftLabel} wins ${label} (${leftValue} vs ${rightValue}).`
      : `${rightLabel} wins ${label} (${rightValue} vs ${leftValue}).`;
  });
  explanation.push(winner === 'tie'
    ? `The impacts are effectively equal on the calculus (${leftScore} vs ${rightScore}); decide on drop or clarity.`
    : `${winner === 'proposition' ? leftLabel : rightLabel} wins the weighing ${Math.max(leftScore, rightScore)} to ${Math.min(leftScore, rightScore)}.`);
  return { winner, margin, propositionScore: leftScore, oppositionScore: rightScore, explanation };
}

/** WSDC points are 60-80, BP points 50-100; other formats use the WSDC band. */
export function speakerScale(formatId: string): 'wsdc' | 'bp' {
  return String(formatId ?? '').toLowerCase() === 'bp' ? 'bp' : 'wsdc';
}

export type BallotInput = {
  motion: string;
  formatId?: string;
  cards: FlowCard[];
  /** segmentIndex -> the transcript that speech left behind. */
  transcripts?: Record<number, string>;
  judgeName?: string;
  roundLabel?: string;
};

const sideFromValue = (value: FlowSide): 'proposition' | 'opposition' | 'neutral' => value;

/**
 * Turn a flow into a full ballot. Surviving argument weight is the sum of each
 * card's impact score, discounted when a later opposing rebuttal answers it.
 */
export function buildBallot(input: BallotInput): Ballot {
  const motion = clean(input.motion, 300) || 'This House would debate well';
  const formatId = clean(input.formatId, 40) || 'wsdc';
  const cards = Array.isArray(input.cards) ? input.cards.filter(card => card && typeof card.id === 'string') : [];
  const columns = flowColumns(formatId);
  const graph = buildClashGraph(cards);
  const answeredIds = new Set(graph.edges.map(edge => edge.from));
  const dropped = cards.filter(card => card.status === 'dropped').map(card => ({ id: card.id, side: card.side, claim: card.claim.slice(0, 120) }));

  const arguments_ = cards.map(card => decomposeArgument(
    [card.claim, card.warrant, card.impact, card.source].filter(Boolean).join('. '),
    { side: card.side, sourceSpeech: card.segmentIndex, id: card.id },
  ));

  const weightOf = (card: FlowCard): number => {
    const calculus = parseImpactCalculus([card.claim, card.warrant, card.impact].join(' '));
    const base = impactScore(calculus);
    const answerDiscount = answeredIds.has(card.id) ? (card.status === 'answered' ? 0.45 : 0.65) : 1;
    const statusFactor = card.status === 'dropped' ? 0.1 : card.status === 'extended' ? 1.1 : card.status === 'answered' ? 0.8 : 1;
    const kindFactor = card.kind === 'weighing' ? 1.15 : card.kind === 'poi' ? 0.35 : 1;
    return base * answerDiscount * statusFactor * kindFactor;
  };

  const sideWeight = { proposition: 0, opposition: 0 };
  for (const card of cards) {
    if (card.side === 'proposition' || card.side === 'opposition') sideWeight[card.side] += weightOf(card);
  }
  const weighing = {
    proposition: cards.filter(card => card.side === 'proposition' && card.kind === 'weighing').length,
    opposition: cards.filter(card => card.side === 'opposition' && card.kind === 'weighing').length,
  };
  const propositionScore = round(sideWeight.proposition + weighing.proposition * 0.35);
  const oppositionScore = round(sideWeight.opposition + weighing.opposition * 0.35);
  const margin = round(Math.abs(propositionScore - oppositionScore));
  const winner: Ballot['winner'] = cards.length === 0 ? 'tie' : margin < 0.05 ? 'tie' : propositionScore > oppositionScore ? 'proposition' : 'opposition';

  const topCard = (side: 'proposition' | 'opposition'): FlowCard | null =>
    [...cards].filter(card => card.side === side).sort((left, right) => weightOf(right) - weightOf(left))[0] ?? null;
  const topProposition = topCard('proposition');
  const topOpposition = topCard('opposition');
  const impactComparison = topProposition && topOpposition
    ? compareImpacts(
      parseImpactCalculus([topProposition.claim, topProposition.warrant, topProposition.impact].join(' ')),
      parseImpactCalculus([topOpposition.claim, topOpposition.warrant, topOpposition.impact].join(' ')),
      { left: 'Proposition', right: 'Opposition' },
    )
    : null;

  // Speaker scores: one per speech that left text behind.
  const scale = speakerScale(formatId);
  const speakerScores: SpeakerScore[] = [];
  for (const column of columns) {
    const columnCards = cards.filter(card => card.segmentIndex === column.index);
    const transcript = clean(input.transcripts?.[column.index], 12_000) || columnCards.map(card => [card.claim, card.warrant, card.impact].filter(Boolean).join('. ')).join(' ');
    if (!transcript && !columnCards.length) continue;
    const words = transcript.match(/[A-Za-z']+/g)?.length ?? 0;
    const elapsedSeconds = Math.max(20, Math.round((words / 130) * 60));
    const metrics = deliveryMetrics(transcript, elapsedSeconds);
    const survived = columnCards.filter(card => card.status === 'answered' || card.status === 'extended').length;
    const rubric = scoreRubric({
      transcript,
      survivedArguments: survived,
      totalArguments: columnCards.length,
      wpm: metrics.wordsPerMinute || undefined,
      fillerRate: metrics.fillersPerMinute || undefined,
      clashResponsiveness: columnCards.some(card => card.kind === 'rebuttal') ? 0.7 : 0.45,
      elapsedSeconds,
    }, scale === 'bp' ? 'bp' : 'wsdc');
    speakerScores.push({
      segmentIndex: column.index,
      speaker: column.name,
      side: column.side,
      points: toSpeakerPoints(rubric.total, scale),
      scale,
      rubric,
    });
  }

  const fallacyAlerts: FallacyAlert[] = cards.flatMap(card =>
    detectFallacies([card.claim, card.warrant, card.impact].join(' ')).map(flag => ({ segmentIndex: card.segmentIndex, cardId: card.id, flag })),
  ).slice(0, 40);

  const ranked = [...cards].sort((left, right) =>
    weightOf(right) - weightOf(left)
    || left.segmentIndex - right.segmentIndex
    || left.id.localeCompare(right.id));
  const votingIssues: VotingIssue[] = ranked.slice(0, 3).map(card => ({
    id: card.id,
    side: card.side,
    title: card.claim.slice(0, 140),
    detail: card.status === 'dropped'
      ? 'Dropped by the opposing bench: the point stands as true unless a later speech answers it.'
      : answeredIds.has(card.id)
        ? 'Answered later: the quality of that answer decides how much weight survives.'
        : 'Unanswered on this flow: it carries its full impact weight.',
    weight: round(weightOf(card)),
  }));

  const losingSide: 'proposition' | 'opposition' = winner === 'opposition'
    ? 'proposition'
    : winner === 'proposition'
      ? 'opposition'
      : propositionScore <= oppositionScore ? 'proposition' : 'opposition';
  const winningSide = losingSide === 'proposition' ? 'opposition' : 'proposition';
  const winningTop = topCard(winningSide);
  const losingTop = topCard(losingSide);
  let drill: BallotDrill | null = null;
  if (winningTop) {
    const calculus = parseImpactCalculus([winningTop.claim, winningTop.warrant, winningTop.impact].join(' '));
    const weakest = (Object.entries(calculus) as [keyof ImpactCalculus, number][])
      .sort((left, right) => left[1] - right[1] || left[0].localeCompare(right[0]))[0][0];
    const magnitudeLine = calculus.magnitude < 0.5 ? 'the magnitude is asserted rather than quantified' : 'the magnitude still needs a source, not a slogan';
    const probabilityLine = calculus.probability < 0.6 ? 'the probability is speculative' : 'the probability is doing the work, so attack the link';
    drill = {
      side: losingSide,
      target: winningTop.claim.slice(0, 180),
      rebuttal: `Your strongest material was "${(losingTop?.claim ?? 'your case').slice(0, 120)}". It does not beat "${winningTop.claim.slice(0, 120)}" because ${(winningTop.warrant || 'the mechanism is unproven').slice(0, 160)}. Even if it stands, ${magnitudeLine}, ${probabilityLine}, and ${calculus.reversibility > 0.6 ? 'the harm is reversible' : 'the timeframe is doing too much work'}. Answer the mechanism, then weigh: ${calculus.reversibility > 0.6 ? 'reversibility favours us' : 'magnitude favours us'} and ${calculus.probability < 0.6 ? 'probability favours us' : 'probability is the point to contest'}.`,
      weighing: `Name ${weakest} explicitly: compare your ${weakest} with theirs instead of listing another harm.`,
      poi: `What is the concrete mechanism for "${winningTop.claim.slice(0, 80)}", and who bears the cost if it fails?`,
    };
  }

  const winnerLabel = winner === 'tie' ? 'a draw' : winner === 'proposition' ? 'the proposition' : 'the opposition';
  const paragraphs: string[] = [];
  paragraphs.push(`I vote for ${winnerLabel}. The motion is "${motion}"${clean(input.roundLabel, 60) ? ` (${clean(input.roundLabel, 60)})` : ''}. On this flow the ${winner === 'tie' ? 'benches are level' : `${winner} holds the heavier surviving material`} ${winner === 'tie' ? '' : `${Math.max(propositionScore, oppositionScore).toFixed(2)} to ${Math.min(propositionScore, oppositionScore).toFixed(2)}`}.`);

  if (impactComparison) {
    paragraphs.push(`The central comparison is impact calculus. ${impactComparison.explanation.join(' ')}`);
  } else {
    paragraphs.push('Only one bench has material on the flow, so the comparison is one-sided: the other bench left the argument unanswered.');
  }

  if (dropped.length) {
    const bySide = (side: FlowSide) => dropped.filter(entry => entry.side === side).map(entry => `"${entry.claim}"`).join(', ');
    const lines = (['proposition', 'opposition'] as const).filter(side => bySide(side)).map(side => `${side === 'proposition' ? 'Proposition' : 'Opposition'} dropped ${bySide(side)}`);
    paragraphs.push(`Dropped arguments decide weight: ${lines.join('; ')}. A dropped point stands as true unless the other bench answers it in the next speech.`);
  } else {
    paragraphs.push('No argument was left completely unanswered; the decision turns on the quality of the answers rather than a drop.');
  }

  paragraphs.push(weighing.proposition || weighing.opposition
    ? `On weighing, the proposition made ${weighing.proposition} explicit weighing point${weighing.proposition === 1 ? '' : 's'} and the opposition ${weighing.opposition}. Explicit weighing beats an unweighed impact when both are plausible.`
    : 'Neither bench weighed explicitly. The decision therefore follows the raw impact comparison; next round, name magnitude, probability, timeframe and reversibility.');

  if (speakerScores.length) {
    const best = [...speakerScores].sort((left, right) => right.points - left.points)[0];
    const average = Math.round(speakerScores.reduce((sum, entry) => sum + entry.points, 0) / speakerScores.length);
    paragraphs.push(`Speaker points use the ${scale === 'bp' ? 'BP 50-100' : 'WSDC 60-80'} band: best speaker ${best.speaker} on ${best.points}, panel average ${average}. These are developmental scores, not a substitute for the adjudicator's written reason.`);
  }

  if (fallacyAlerts.length) {
    paragraphs.push(`Argument hygiene: ${fallacyAlerts.length} possible fallac${fallacyAlerts.length === 1 ? 'y' : 'ies'} flagged for review (${[...new Set(fallacyAlerts.map(alert => alert.flag.label))].join(', ')}). These are prompts to check, not verdicts - a speaker may be quoting the other side.`);
  }

  return {
    motion,
    formatId,
    winner,
    decisionMargin: margin,
    rfd: paragraphs.join('\n\n'),
    rfdParagraphs: paragraphs,
    speakerScores,
    clash: {
      propositionSurviving: cards.filter(card => card.side === 'proposition' && !answeredIds.has(card.id)).length,
      oppositionSurviving: cards.filter(card => card.side === 'opposition' && !answeredIds.has(card.id)).length,
      dropped,
    },
    fallacyAlerts,
    weighing,
    arguments: arguments_,
    votingIssues,
    drill,
  };
}

/** Quick read for a mobile adjudicator: winner, margin and the first reason. */
export function ballotHeadline(ballot: Ballot): string {
  const label = ballot.winner === 'tie' ? 'Draw' : ballot.winner === 'proposition' ? 'Proposition wins' : 'Opposition wins';
  return `${label}${ballot.winner === 'tie' ? '' : ` by ${ballot.decisionMargin.toFixed(2)}`} · ${ballot.rfdParagraphs[1]?.slice(0, 120) ?? ballot.motion}`;
}

/** Keep the side helper exported for callers that only have a raw string. */
export function normalizeSide(value: unknown): FlowSide {
  const side = String(value ?? '').toLowerCase();
  if (side === 'proposition' || side === 'opposition' || side === 'neutral') return sideFromValue(side as FlowSide);
  return 'neutral';
}

// Post-round analytics for the Flow Room / RFD drawer.
//
// Everything here is pure and structural: it accepts plain card, speech and
// panel-ballot shapes instead of importing the room store. That keeps the
// module lazy-loadable and, more importantly, keeps unreleased judge data out
// of the browser: judgeDivergence refuses to compute anything unless every
// supplied ballot carries `released: true`.

export type AnalyticsSide = 'proposition' | 'opposition' | 'neutral';
export type AnalyticsCardStatus = 'open' | 'answered' | 'dropped' | 'extended';

export type AnalyticsCard = {
  id: string;
  segmentIndex: number;
  side: AnalyticsSide;
  status: AnalyticsCardStatus;
  parentId?: string | null;
};

export type ClashRow = {
  segmentIndex: number;
  side: AnalyticsSide;
  dropped: number;
  extended: number;
  contested: number;
  /** Dropped + extended counts weighted by how deep the argument sits. */
  weightedDrops: number;
  weightedExtensions: number;
  maxDepth: number;
};

const MAX_CLASH_DEPTH = 64;

/** Distance from the root. A cyclic chain has no meaningful depth and reports 0. */
const depthOf = (card: AnalyticsCard, byId: Map<string, AnalyticsCard>): number => {
  const seen = new Set<string>([card.id]);
  let depth = 0;
  let current = card;
  while (current.parentId) {
    if (seen.has(current.parentId)) return 0;
    const parent = byId.get(current.parentId);
    if (!parent) break;
    seen.add(parent.id);
    depth += 1;
    if (depth >= MAX_CLASH_DEPTH) return MAX_CLASH_DEPTH;
    current = parent;
  }
  return depth;
};

/**
 * Clash resolution per speech column. A card is:
 *  - dropped when the flow marks it unanswered,
 *  - extended when a later speech carries it forward,
 *  - contested when another card answers it but it is still open.
 * Weights use clash-graph depth (a root is depth 0, weight 1) so a dropped
 * second-layer argument counts more than an isolated one.
 */
export function clashBreakdown(cards: AnalyticsCard[]): ClashRow[] {
  const safe = Array.isArray(cards) ? cards.filter(card => card && typeof card.id === 'string') : [];
  const byId = new Map(safe.map(card => [card.id, card]));
  const answered = new Set(safe.map(card => card.parentId).filter((id): id is string => Boolean(id)));
  const rows = new Map<string, ClashRow>();
  for (const card of safe) {
    const depth = depthOf(card, byId);
    const weight = depth + 1;
    const key = `${card.segmentIndex}:${card.side}`;
    const row = rows.get(key) ?? { segmentIndex: card.segmentIndex, side: card.side, dropped: 0, extended: 0, contested: 0, weightedDrops: 0, weightedExtensions: 0, maxDepth: 0 };
    if (card.status === 'dropped') { row.dropped += 1; row.weightedDrops += weight; }
    else if (card.status === 'extended') { row.extended += 1; row.weightedExtensions += weight; }
    else if (answered.has(card.id) && card.status === 'open') row.contested += 1;
    row.maxDepth = Math.max(row.maxDepth, depth);
    rows.set(key, row);
  }
  return [...rows.values()]
    .map(row => ({ ...row, weightedDrops: Math.round(row.weightedDrops * 100) / 100, weightedExtensions: Math.round(row.weightedExtensions * 100) / 100 }))
    .sort((a, b) => a.segmentIndex - b.segmentIndex || a.side.localeCompare(b.side));
}

export type SpeechSample = {
  segmentIndex: number;
  speaker: string;
  side: AnalyticsSide;
  transcript: string;
  durationSeconds: number;
  capSeconds: number;
};

export type PacingRow = {
  segmentIndex: number;
  speaker: string;
  words: number;
  /** Words per minute over the measured speaking time. */
  wpm: number;
  /** Filler words as a share of all words, 0..1. */
  fillerDensity: number;
  /** Speaking time used against the format cap, clamped to 0..1.5. */
  utilization: number;
  /** How much this speech engages the previous opposing speech, 0..1. */
  responsiveness: number;
};

const FILLERS = /\b(?:um+|uh+|erm?|like|you know|sort of|kind of|basically|actually|literally|i mean)\b/gi;
const STOP_WORDS = new Set(['the', 'a', 'an', 'and', 'or', 'but', 'if', 'then', 'that', 'this', 'these', 'those', 'is', 'are', 'was', 'were', 'be', 'been', 'being', 'to', 'of', 'in', 'on', 'for', 'with', 'as', 'at', 'by', 'it', 'its', 'we', 'they', 'you', 'i', 'he', 'she', 'them', 'their', 'our', 'your', 'my', 'not', 'no', 'so', 'do', 'does', 'did', 'have', 'has', 'had', 'will', 'would', 'can', 'could', 'should', 'may', 'might', 'must', 'from', 'than', 'too', 'very', 'just', 'about', 'into', 'over', 'after', 'before', 'because', 'while']);

const contentWords = (text: string): Set<string> => new Set(
  String(text ?? '').toLowerCase().match(/[a-z][a-z'-]{2,}/g)?.filter(word => !STOP_WORDS.has(word)) ?? [],
);

const words = (text: string): number => (String(text ?? '').trim().match(/\S+/g) ?? []).length;

const round = (value: number): number => Math.round(value * 1000) / 1000;

/** Per-speaker pacing, filler density, time utilisation and rebuttal responsiveness. */
export function speakerPacing(speeches: SpeechSample[]): PacingRow[] {
  const safe = (Array.isArray(speeches) ? speeches : []).filter(speech => speech && Number.isFinite(speech.segmentIndex));
  const ordered = [...safe].sort((a, b) => a.segmentIndex - b.segmentIndex);
  return ordered.map((speech, index) => {
    const text = String(speech.transcript ?? '');
    const total = words(text);
    const fillers = (text.match(FILLERS) ?? []).length;
    const duration = Math.max(0, Number(speech.durationSeconds) || 0);
    const cap = Math.max(0, Number(speech.capSeconds) || 0);
    const priorOpponent = ordered.slice(0, index).reverse().find(prior => prior.side !== speech.side && prior.side !== 'neutral');
    let responsiveness = 0;
    if (priorOpponent) {
      const own = contentWords(text);
      const theirs = contentWords(priorOpponent.transcript);
      if (own.size && theirs.size) {
        let shared = 0;
        for (const word of own) if (theirs.has(word)) shared += 1;
        responsiveness = round(shared / Math.sqrt(own.size * theirs.size));
      }
    }
    return {
      segmentIndex: speech.segmentIndex,
      speaker: String(speech.speaker ?? ''),
      words: total,
      wpm: duration > 0 ? round(total / (duration / 60)) : 0,
      fillerDensity: total > 0 ? round(fillers / total) : 0,
      utilization: cap > 0 ? round(Math.min(1.5, duration / cap)) : 0,
      responsiveness,
    };
  });
}

export type PanelBallot = {
  judgeLabel: string;
  role: 'chair' | 'wing' | 'panel';
  /** Team id -> rank (1 is best). */
  ranks: Record<string, number>;
  /** Speaker or team id -> speaker points. */
  points: Record<string, number>;
  released: boolean;
};

export type DivergenceRow = { team: string; rankSpread: number; pointSpread: number; ranks: number[]; points: number[] };

export type JudgeDivergence = {
  judges: string[];
  rows: DivergenceRow[];
  meanRankSpread: number;
  meanPointSpread: number;
};

const spread = (values: number[]): number => (values.length ? Math.max(...values) - Math.min(...values) : 0);

/**
 * Compare chair and wing ballots after release.
 *
 * Returns null unless every ballot is released: the caller can never render a
 * partially-released comparison, so a wing's draft cannot leak through this
 * path even if it is accidentally kept in memory.
 */
export function judgeDivergence(ballots: PanelBallot[]): JudgeDivergence | null {
  const safe = (Array.isArray(ballots) ? ballots : []).filter(ballot => ballot && typeof ballot.judgeLabel === 'string');
  if (safe.length < 2 || safe.some(ballot => ballot.released !== true)) return null;
  const teams = [...new Set(safe.flatMap(ballot => Object.keys(ballot.ranks ?? {})))].sort();
  const rows: DivergenceRow[] = teams.map(team => {
    const ranks = safe.map(ballot => Number(ballot.ranks?.[team])).filter(Number.isFinite);
    const points = safe.map(ballot => Number(ballot.points?.[team])).filter(Number.isFinite);
    return { team, rankSpread: spread(ranks), pointSpread: round(spread(points)), ranks, points };
  });
  const mean = (values: number[]): number => (values.length ? round(values.reduce((sum, value) => sum + value, 0) / values.length) : 0);
  return {
    judges: safe.map(ballot => ballot.judgeLabel),
    rows,
    meanRankSpread: mean(rows.map(row => row.rankSpread)),
    meanPointSpread: mean(rows.map(row => row.pointSpread)),
  };
}

/** True only when the released ballot set is complete enough for divergence. */
export function divergenceAvailable(ballots: PanelBallot[]): boolean {
  return judgeDivergence(ballots) !== null;
}

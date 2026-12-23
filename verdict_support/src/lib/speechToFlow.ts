// Deterministic speech-to-flow extraction.
//
// The kernel is pure and network-free: it turns a transcript into atomic flow
// units (claim / warrant / impact / rebuttal / POI / weighing), links each unit
// to the opposing claim it answers, and flags dropped or conceded points. An
// optional refiner can re-rank the units, but ids and links are recomputed here
// so a model can never invent a dangling edge.

import type { FlowSide } from './flow';

export type SpeechFlowKind = 'claim' | 'warrant' | 'impact' | 'rebuttal' | 'poi' | 'weighing';
export type SpeechFlowStatus = 'open' | 'answered' | 'dropped' | 'conceded';
export type SpeechFlowEdgeKind = 'supports' | 'rebuts' | 'weighs' | 'concedes';

export type SpeechFlowUnit = {
  id: string;
  kind: SpeechFlowKind;
  side: FlowSide;
  seatId: string;
  text: string;
  sentenceIndex: number;
  /** Offset into the speech, in milliseconds. */
  atMs: number;
  /** Deterministic heuristic confidence, 0.05..0.95. */
  confidence: number;
  /** Claim this warrant / impact supports. */
  parentId: string | null;
  /** Opposing claims this unit answers or weighs. */
  targets: string[];
  status: SpeechFlowStatus;
};

export type SpeechFlowEdge = { id: string; from: string; to: string; kind: SpeechFlowEdgeKind };

export type SpeechFlowSignpost = { sentenceIndex: number; cue: string; ordinal: number | null };

export type SpeechFlowExtraction = {
  units: SpeechFlowUnit[];
  edges: SpeechFlowEdge[];
  /** Prior opposing claims this speech never engaged with. */
  dropped: string[];
  /** Prior claims explicitly conceded. */
  conceded: string[];
  /** Prior claims directly answered. */
  answered: string[];
  signposts: SpeechFlowSignpost[];
  durationMs: number;
};

export type SpeechToFlowOptions = {
  seatId?: string;
  side?: FlowSide;
  startMs?: number;
  durationMs?: number;
  /** Earlier units in the round, used for clash and drop detection. */
  priorUnits?: SpeechFlowUnit[];
  /** A summary / whip / reply speech: unanswered points are real drops. */
  isSummary?: boolean;
  /** Turn off drop inference for a purely constructive speech. */
  flagDropped?: boolean;
  maxUnits?: number;
  /** Optional AI pass; it may only change text/confidence/order, never ids or links. */
  refine?: (units: SpeechFlowUnit[]) => SpeechFlowUnit[];
};

const MAX_UNITS = 40;

const STOPWORDS = new Set([
  'the', 'and', 'that', 'this', 'with', 'have', 'from', 'they', 'their', 'there', 'which', 'would', 'should',
  'could', 'about', 'because', 'what', 'when', 'where', 'your', 'will', 'been', 'being', 'into', 'than', 'then',
  'them', 'also', 'more', 'most', 'some', 'such', 'only', 'very', 'just', 'like', 'are', 'was', 'were', 'for',
  'but', 'not', 'you', 'our', 'can', 'may', 'all', 'any', 'has', 'had', 'its', 'who', 'how', 'why', 'does',
]);

const TIME_MARKER = /^\s*[[(](\d{1,2}):(\d{2})(?:[.:](\d{1,3}))?[\])]\s*/;

const POI_CUE = /\b(point of information|on a poi|poi)\b/i;
const WEIGHING_CUE = /\b(outweigh\w*|weigh(?:ing|ed)?|even if|on balance|probability|magnitude|scope|timeframe|comparative)\b/i;
const CONCEDE_CUE = /\b(i (?:concede|grant)|conced(?:e|ing)|fair enough|you are right|that is true|i accept that)\b/i;
const REBUTTAL_CUE = /\b(they (?:said|say|argue|claim|have|drop\w*)|on (?:their|the)|rebut\w*|however|turns? (?:their|the)|straw\w*|respond\w*|answer\w*)\b/i;
const IMPACT_CUE = /\b(impact|therefore|this means|which means|as a result|consequence|harm|benefit|cost|leads to|so what)\b/i;
const WARRANT_CUE = /\b(because|since|due to|mechanism|evidence|study|data|for example|for instance|research|statistics?)\b/i;

const ORDINALS: Record<string, number> = { first: 1, second: 2, third: 3, fourth: 4, next: 0, last: -1 };

const words = (text: string): string[] => String(text ?? '').toLocaleLowerCase().match(/[a-z0-9']+/g) ?? [];
const keywords = (text: string): string[] => [...new Set(words(text).filter(word => word.length > 2 && !STOPWORDS.has(word)))];

const overlap = (left: string, right: string): number => {
  const a = new Set(keywords(left));
  const b = new Set(keywords(right));
  if (!a.size || !b.size) return 0;
  let shared = 0;
  for (const token of a) if (b.has(token)) shared += 1;
  return shared / Math.max(a.size, b.size);
};

/** Stable FNV-1a id fragment: the same sentence always gets the same unit id. */
const fingerprint = (text: string): string => {
  let hash = 2166136261;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
};

const unitId = (seatId: string, sentenceIndex: number, kind: SpeechFlowKind, text: string): string =>
  `sf-${seatId || 'seat'}-${sentenceIndex}-${kind}-${fingerprint(text)}`;

type Sentence = { text: string; markerMs: number | null };

function splitSentences(transcript: string): Sentence[] {
  const sentences: Sentence[] = [];
  for (const line of String(transcript ?? '').replace(/\r\n?/g, '\n').split(/\n+/)) {
    const marker = TIME_MARKER.exec(line);
    const markerMs = marker
      ? (Number(marker[1]) * 60 + Number(marker[2])) * 1000 + (marker[3] ? Number(marker[3].padEnd(3, '0')) : 0)
      : null;
    const body = marker ? line.slice(marker[0].length) : line;
    for (const sentence of body.split(/(?<=[.!?])\s+/)) {
      const text = sentence.replace(/\s+/g, ' ').trim();
      if (text) sentences.push({ text, markerMs });
    }
  }
  return sentences.slice(0, 120);
}

const ordinalOf = (text: string): number | null => {
  const match = /\bon (?:their|the) (first|second|third|fourth|next|last) (?:point|argument|contention|case)\b/i.exec(text)
    ?? /\b(first|second|third|fourth) (?:point|argument|contention)\b/i.exec(text);
  if (!match) return null;
  return ORDINALS[match[1].toLocaleLowerCase()] ?? null;
};

const signpostCue = (text: string): string | null => {
  const patterns: [RegExp, string][] = [
    [/\bon (?:their|the) (?:first|second|third|fourth|next|last) (?:point|argument|contention|case)\b/i, 'ordinal'],
    [/\beven if (?:you|we) (?:buy|concede|grant)\b/i, 'even-if'],
    [/\bturns? (?:their|the) (?:impact|case|argument)\b/i, 'turn'],
    [/\boutweigh\w* (?:on|by)\b/i, 'outweigh'],
    [/\bthey (?:drop|dropped|concede|conceded)\b/i, 'drop'],
  ];
  return patterns.find(([pattern]) => pattern.test(text))?.[1] ?? null;
};

const pickTargets = (text: string, side: FlowSide, prior: SpeechFlowUnit[]): { targets: SpeechFlowUnit[]; ordinal: number | null } => {
  const pool = prior.filter(unit => unit.kind === 'claim' && unit.status !== 'conceded' && unit.side !== side && unit.side !== 'neutral');
  if (!pool.length) return { targets: [], ordinal: null };
  const ordinal = ordinalOf(text);
  if (ordinal !== null) {
    const target = ordinal === -1 ? pool[pool.length - 1] : pool[Math.min(pool.length - 1, Math.max(0, ordinal - 1))];
    return { targets: target ? [target] : [], ordinal };
  }
  const ranked = pool
    .map(unit => ({ unit, score: overlap(text, `${unit.text}`) }))
    .sort((left, right) => right.score - left.score || right.unit.sentenceIndex - left.unit.sentenceIndex);
  if (ranked[0]?.score >= 0.08) return { targets: [ranked[0].unit], ordinal: null };
  if (/\b(their|the opponent|opposition|other side)\b/i.test(text)) return { targets: ranked.slice(0, 3).map(entry => entry.unit), ordinal: null };
  return { targets: [], ordinal: null };
};

/**
 * Extract flow units from one speech. Deterministic for the same inputs: ids
 * are content-addressed and every link is derived from sentence order, explicit
 * signposts and lexical overlap.
 */
export function extractFlowUnits(transcript: string, options: SpeechToFlowOptions = {}): SpeechFlowExtraction {
  const seatId = String(options.seatId ?? 'seat').slice(0, 60);
  const side: FlowSide = options.side === 'proposition' || options.side === 'opposition' ? options.side : 'neutral';
  const prior = Array.isArray(options.priorUnits) ? options.priorUnits.filter(unit => unit && typeof unit.id === 'string') : [];
  const maxUnits = Math.max(1, Math.min(MAX_UNITS, Math.round(options.maxUnits ?? MAX_UNITS)));
  const startMs = Math.max(0, Number(options.startMs) || 0);
  const durationMs = Math.max(0, Number(options.durationMs) || 0);
  const sentences = splitSentences(transcript);
  const totalWords = sentences.reduce((sum, sentence) => sum + Math.max(1, words(sentence.text).length), 0);
  const units: SpeechFlowUnit[] = [];
  const signposts: SpeechFlowSignpost[] = [];
  const answered = new Set<string>();
  const conceded = new Set<string>();
  const engaged = new Set<string>();
  let lastClaim: SpeechFlowUnit | null = null;
  let consumedWords = 0;

  for (let sentenceIndex = 0; sentenceIndex < sentences.length && units.length < maxUnits; sentenceIndex += 1) {
    const { text, markerMs } = sentences[sentenceIndex];
    const wordCount = Math.max(1, words(text).length);
    const atMs = markerMs ?? startMs + (durationMs > 0 ? Math.round((consumedWords / Math.max(1, totalWords)) * durationMs) : sentenceIndex * 1000);
    consumedWords += wordCount;
    if (wordCount < 4) continue;

    const poi = POI_CUE.test(text);
    const weighing = WEIGHING_CUE.test(text);
    const concede = CONCEDE_CUE.test(text);
    const rebuttalCue = REBUTTAL_CUE.test(text) || signpostCue(text) !== null;
    const impactCue = IMPACT_CUE.test(text);
    const warrantCue = WARRANT_CUE.test(text);

    let kind: SpeechFlowKind;
    if (poi) kind = 'poi';
    else if (weighing) kind = 'weighing';
    else if (concede || (rebuttalCue && (lastClaim === null || /\b(they|their|opponent|opposition)\b/i.test(text)))) kind = 'rebuttal';
    else if (impactCue && lastClaim) kind = 'impact';
    else if (warrantCue && lastClaim) kind = 'warrant';
    else kind = 'claim';

    const id = unitId(seatId, sentenceIndex, kind, text);
    const { targets, ordinal } = kind === 'rebuttal' || kind === 'weighing' || concede
      ? pickTargets(text, side, prior)
      : { targets: [], ordinal: null };
    const cue = signpostCue(text);
    if (cue) signposts.push({ sentenceIndex, cue, ordinal });

    const resolvedTargets = kind === 'weighing' && !targets.length
      ? prior.filter(unit => unit.kind === 'claim' && unit.side !== side && unit.status !== 'conceded').slice(-3)
      : targets;

    for (const target of resolvedTargets) {
      engaged.add(target.id);
      if (concede) conceded.add(target.id);
      else answered.add(target.id);
    }

    const confidence = Math.max(0.05, Math.min(0.95,
      0.35 + (cue ? 0.25 : 0) + (wordCount >= 8 ? 0.15 : 0) + (kind === 'claim' ? 0 : 0.1) + (resolvedTargets.length ? 0.1 : 0),
    ));
    const unit: SpeechFlowUnit = {
      id, kind, side, seatId, text: text.slice(0, 600), sentenceIndex, atMs,
      confidence: Math.round(confidence * 100) / 100,
      parentId: kind === 'warrant' || kind === 'impact' ? lastClaim?.id ?? null : null,
      targets: resolvedTargets.map(target => target.id),
      status: concede && resolvedTargets.length ? 'conceded' : kind === 'claim' ? 'open' : 'open',
    };
    units.push(unit);
    if (kind === 'claim') lastClaim = unit;
  }

  const edges: SpeechFlowEdge[] = [];
  for (const unit of units) {
    if (unit.parentId) edges.push({ id: `edge-${unit.parentId}-${unit.id}-supports`, from: unit.parentId, to: unit.id, kind: 'supports' });
    for (const target of unit.targets) {
      edges.push({
        id: `edge-${target}-${unit.id}-${unit.kind === 'weighing' ? 'weighs' : unit.status === 'conceded' ? 'concedes' : 'rebuts'}`,
        from: target, to: unit.id,
        kind: unit.kind === 'weighing' ? 'weighs' : unit.status === 'conceded' ? 'concedes' : 'rebuts',
      });
    }
  }

  const summaryLike = options.isSummary === true || units.some(unit => unit.kind === 'rebuttal' || unit.kind === 'weighing');
  const dropped = options.flagDropped === false || !summaryLike
    ? []
    : prior
      .filter(unit => unit.kind === 'claim' && unit.side !== side && unit.side !== 'neutral' && unit.status !== 'conceded' && !engaged.has(unit.id))
      .map(unit => unit.id);

  const refined = options.refine ? options.refine([...units]) : units;
  // A refiner may reorder or reword, never mint an id or a link.
  const allowed = new Set(units.map(unit => unit.id));
  const safeUnits = refined
    .filter(unit => unit && allowed.has(unit.id))
    .map(unit => {
      const original = units.find(entry => entry.id === unit.id)!;
      return { ...original, text: String(unit.text ?? original.text).slice(0, 600), confidence: Math.max(0.05, Math.min(0.95, Number(unit.confidence) || original.confidence)) };
    });

  const knownIds = new Set([...prior.map(unit => unit.id), ...safeUnits.map(unit => unit.id)]);
  return {
    units: safeUnits,
    edges: edges.filter(edge => knownIds.has(edge.from) && knownIds.has(edge.to)),
    dropped,
    conceded: [...conceded],
    answered: [...answered],
    signposts,
    durationMs,
  };
}

/**
 * Idempotent union for the room reducer: same id keeps one entry, a later
 * non-open status wins, and a replayed packet cannot duplicate a node.
 */
export function mergeFlowUnits(existing: SpeechFlowUnit[], incoming: SpeechFlowUnit[]): SpeechFlowUnit[] {
  const byId = new Map<string, SpeechFlowUnit>();
  for (const unit of Array.isArray(existing) ? existing : []) if (unit?.id) byId.set(unit.id, unit);
  for (const unit of Array.isArray(incoming) ? incoming : []) {
    if (!unit?.id) continue;
    const previous = byId.get(unit.id);
    if (!previous) { byId.set(unit.id, unit); continue; }
    byId.set(unit.id, {
      ...previous,
      ...unit,
      text: previous.text,
      status: unit.status === 'open' ? previous.status : unit.status,
      targets: [...new Set([...previous.targets, ...unit.targets])],
    });
  }
  return [...byId.values()];
}

/** Counts for the room's compact summary line. */
export function summarizeSpeechFlow(extraction: SpeechFlowExtraction): {
  units: number; byKind: Record<SpeechFlowKind, number>; dropped: number; conceded: number; averageConfidence: number;
} {
  const byKind: Record<SpeechFlowKind, number> = { claim: 0, warrant: 0, impact: 0, rebuttal: 0, poi: 0, weighing: 0 };
  for (const unit of extraction?.units ?? []) byKind[unit.kind] += 1;
  const units = extraction?.units?.length ?? 0;
  return {
    units,
    byKind,
    dropped: extraction?.dropped?.length ?? 0,
    conceded: extraction?.conceded?.length ?? 0,
    averageConfidence: units
      ? Math.round(((extraction.units.reduce((sum, unit) => sum + unit.confidence, 0) / units) * 100)) / 100
      : 0,
  };
}

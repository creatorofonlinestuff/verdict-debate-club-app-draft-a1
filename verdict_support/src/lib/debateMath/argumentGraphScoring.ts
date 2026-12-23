// Argument-graph scoring kernel for a debate round.
//
// The room already extracts a flow graph: nodes are speech units (claim,
// warrant, impact, rebuttal, POI, weighing) and edges are clash relations
// (rebuts, weighs_against, concedes, supports). This module turns that graph
// into three judge-facing projections:
//
//   1. a survival score per node in [0, 1],
//   2. a scorecard per speaker seat on the round's rubric, and
//   3. team standings derived from those scorecards.
//
// Survival model
// --------------
// Every node starts from a prior
//
//   prior(n) = confidence(n) * kindWeight(n) * noveltyFactor(n) * newMatterFactor(n)
//
// with confidence clamped to [0.1, 1], noveltyFactor = 0.5 + 0.5 * novelty and
// newMatterFactor = 0.5 when judge-tagged new matter appears in a restricted
// whip / reply speech. Incoming clash attenuates it:
//
//   survival(n) = prior(n) * exp(-lambda * pressure(n)) * collapse(n) * (1 + boost(n))
//
//   pressure  = sum over opposing rebuts edges of weight * survival(attacker)
//             + sum over opposing weighs_against edges of 1.8 * weight * survival(attacker)
//   collapse  = 0.1 per concedes edge (multiplicative)
//   boost     = 0.2 * (1 - exp(-sum of same-side supports weight * survival(supporter)))
//
// Nodes are processed in reverse speech order (latest speech first) so an
// attacker's survival is already known when its target is scored. Edges are
// ignored when they are self-loops, reference unknown ids, are duplicates, or
// point from an earlier speech to a later one (a response cannot precede what
// it answers).
//
// Novelty
// -------
// Text is tokenised (lowercase, punctuation stripped, length >= 3, stopwords
// removed) and compared with every node from an earlier speech using Jaccard
// overlap. novelty = (1 - maxOverlap) * richnessFactor, clamped to [0.05, 1].
// The first speech has no prior nodes, so maxOverlap is 0 and the baseline is
// the lexical-richness factor itself.
//
// Format presets
// --------------
// The repo models BP as six segments - 0 PM, 1 LO, 2 DPM, 3 DLO, 4 Government
// Whip, 5 Opposition Whip - so new matter is restricted to [4, 5]. WSDC is
// modelled as eight segments with replies at [6, 7]. Asian Parliamentary is
// modelled as six segments (four constructive speeches followed by the two
// reply speeches), so its restricted reply indices are [4, 5]; adjust the
// preset if a club runs a different AP layout.

import type {
  DebateFlowEdge, DebateFlowNode, DebateSide, FlowEdgeKind, FlowUnitKind,
} from './types';

export type { DebateFlowEdge, DebateFlowNode, FlowEdgeKind, FlowUnitKind };

/** Rubric knobs for one debate format. Weights are relative, not required to sum to 1. */
export type FormatRubricConfig = {
  formatId: string;
  /** Lowest possible speaker score (the "floor" of the format). */
  minSpeakerScore: number;
  /** Highest possible speaker score (the "ceiling" of the format). */
  maxSpeakerScore: number;
  /** Weight for content and originality. */
  contentOriginalityWeight: number;
  /** Weight for clash and weighing. */
  clashWeighingWeight: number;
  /** Weight for role execution and POI handling. */
  rolePoiWeight: number;
  /** Weight for structure and clarity. */
  structureClarityWeight: number;
  /** Speech indices where new matter is not allowed (whips / replies). */
  restrictedNewMatterSpeechIndices: number[];
  /** Points removed from the speaker score per restricted new-matter violation. */
  newMatterPenaltyPoints: number;
};

export type RubricFormatId = 'bp' | 'wsdc' | 'asian_parl';

export const RUBRIC_PRESETS: Record<RubricFormatId, FormatRubricConfig> = {
  bp: {
    formatId: 'bp',
    minSpeakerScore: 50,
    maxSpeakerScore: 100,
    contentOriginalityWeight: 0.35,
    clashWeighingWeight: 0.3,
    rolePoiWeight: 0.15,
    structureClarityWeight: 0.2,
    // 0 PM, 1 LO, 2 DPM, 3 DLO, 4 Gov Whip, 5 Opp Whip.
    restrictedNewMatterSpeechIndices: [4, 5],
    newMatterPenaltyPoints: 3,
  },
  wsdc: {
    formatId: 'wsdc',
    minSpeakerScore: 60,
    maxSpeakerScore: 80,
    contentOriginalityWeight: 0.3,
    clashWeighingWeight: 0.3,
    rolePoiWeight: 0.2,
    structureClarityWeight: 0.2,
    // Eight segments; the two reply speeches close the round.
    restrictedNewMatterSpeechIndices: [6, 7],
    newMatterPenaltyPoints: 2,
  },
  asian_parl: {
    formatId: 'asian_parl',
    minSpeakerScore: 65,
    maxSpeakerScore: 85,
    contentOriginalityWeight: 0.35,
    clashWeighingWeight: 0.3,
    rolePoiWeight: 0.15,
    structureClarityWeight: 0.2,
    // Six segments: 0-3 constructive, 4-5 replies (adjusted to this repo's model).
    restrictedNewMatterSpeechIndices: [4, 5],
    newMatterPenaltyPoints: 2.5,
  },
};

export type NodeEvaluation = {
  nodeId: string;
  seatId: string;
  teamId: string;
  side: DebateSide;
  speechIndex: number;
  kind: FlowUnitKind;
  /** Base plausibility before clash, from confidence, kind, novelty and new matter. */
  priorSurvival: number;
  /** Final survival in [0, 1] after the reverse-order clash pass. */
  survival: number;
  /** Novelty in [0.05, 1] against earlier speeches. */
  novelty: number;
  /** Opposing rebuttal / weighing pressure that reached this node. */
  pressure: number;
  /** Bounded same-side support multiplier delta. */
  supportBoost: number;
  /** True when a constructive node drew no opposing engagement after its speech. */
  isDropped: boolean;
  /** Judge-tagged new matter in a restricted speech. */
  isRestrictedNewMatter: boolean;
  poiAccepted: boolean;
};

export type SpeakerScorecard = {
  seatId: string;
  teamId: string;
  side: DebateSide;
  speechIndex: number;
  /** Final speaker score, mapped into the rubric range and rounded to 1 decimal. */
  total: number;
  /** Normalised sub-scores in [0, 1] used to build the total. */
  contentAndOriginality: number;
  clashAndWeighing: number;
  roleAndPoi: number;
  structureAndClarity: number;
  /** Points removed for restricted new matter. */
  newMatterPenalty: number;
  survivingNodes: number;
  droppedNodes: number;
  averageNovelty: number;
  acceptedPois: number;
};

export type TeamStandingProjection = {
  teamId: string;
  side: DebateSide | null;
  total: number;
  contentAndOriginality: number;
  clashAndWeighing: number;
  clashPlusContent: number;
  speakers: number;
  rank: number;
};

export type DebateRoundEvaluation = {
  nodeEvaluations: Record<string, NodeEvaluation>;
  speakerScorecards: SpeakerScorecard[];
  teamRankings: TeamStandingProjection[];
};

const KIND_WEIGHT: Record<FlowUnitKind, number> = {
  claim: 0.95,
  warrant: 0.9,
  impact: 1,
  rebuttal: 0.85,
  poi: 0.6,
  weighing: 0.95,
};

const CONSTRUCTIVE_KINDS = new Set<FlowUnitKind>(['claim', 'warrant', 'impact', 'weighing']);
const CONTENT_KINDS = new Set<FlowUnitKind>(['claim', 'warrant', 'impact']);
const CLASH_KINDS = new Set<FlowUnitKind>(['rebuttal', 'weighing', 'poi']);
const NODE_KINDS = new Set<FlowUnitKind>(['claim', 'warrant', 'impact', 'rebuttal', 'poi', 'weighing']);
const EDGE_KINDS = new Set<FlowEdgeKind>(['rebuts', 'weighs_against', 'concedes', 'supports']);
const SIDES = new Set<DebateSide>(['proposition', 'opposition']);

const ATTACK_LAMBDA = 0.75;
const WEIGH_AGAINST_MULTIPLIER = 1.8;
const MAX_SUPPORT_BOOST = 0.2;
const CONCEDE_COLLAPSE = 0.1;
const NEW_MATTER_FACTOR = 0.5;

const STOPWORDS = new Set([
  'the', 'and', 'that', 'this', 'with', 'from', 'they', 'their', 'there', 'because',
  'would', 'could', 'should', 'about', 'which', 'when', 'what', 'have', 'has', 'had',
  'will', 'been', 'being', 'into', 'than', 'then', 'them', 'these', 'those', 'for',
  'are', 'was', 'were', 'not', 'but', 'you', 'your', 'our', 'ours', 'its', 'can',
  'may', 'might', 'must', 'does', 'did', 'doing', 'done', 'also', 'just', 'more',
  'most', 'some', 'such', 'only', 'very', 'much', 'many', 'any', 'all', 'each',
  'other', 'both', 'either', 'neither', 'same', 'so', 'if', 'of', 'to', 'in', 'on',
  'at', 'by', 'as', 'is', 'be', 'or', 'an', 'we', 'he', 'she', 'his', 'her', 'him',
  'us', 'my', 'me', 'no', 'yes', 'do', 'up', 'out', 'off', 'over', 'under', 'again',
  'further', 'once', 'here', 'where', 'why', 'how', 'own', 'too', 'its', 'it',
]);

const clamp = (value: number, min: number, max: number): number => Math.max(min, Math.min(max, value));

const finite = (value: unknown, fallback: number): number => (Number.isFinite(Number(value)) ? Number(value) : fallback);

const round = (value: number, places = 6): number => {
  if (!Number.isFinite(value)) return 0;
  const scale = 10 ** places;
  return Math.round(value * scale) / scale;
};

const compareStrings = (left: string, right: string): number => (left < right ? -1 : left > right ? 1 : 0);

const average = (values: number[]): number => (values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : 0);

const tokenize = (text: string): { tokens: Set<string>; count: number } => {
  const tokens = new Set<string>();
  let count = 0;
  for (const raw of text.toLowerCase().split(/[^a-z0-9]+/)) {
    if (raw.length < 3 || STOPWORDS.has(raw)) continue;
    count += 1;
    tokens.add(raw);
  }
  return { tokens, count };
};

const richnessOf = (tokens: Set<string>, tokenCount: number): number => {
  if (tokens.size === 0) return 0.1;
  const diversity = tokens.size / Math.max(1, tokenCount);
  const volume = Math.min(1, tokens.size / 12);
  return clamp(0.5 * diversity + 0.5 * volume, 0.1, 1);
};

const jaccard = (left: Set<string>, right: Set<string>): number => {
  if (left.size === 0 || right.size === 0) return 0;
  const [small, large] = left.size <= right.size ? [left, right] : [right, left];
  let intersection = 0;
  for (const token of small) if (large.has(token)) intersection += 1;
  const union = left.size + right.size - intersection;
  return union > 0 ? intersection / union : 0;
};

type CleanNode = {
  id: string;
  seatId: string;
  teamId: string;
  side: DebateSide;
  speechIndex: number;
  kind: FlowUnitKind;
  confidence: number;
  isJudgeTaggedNewMatter: boolean;
  poiAccepted: boolean;
  isRestrictedNewMatter: boolean;
  tokens: Set<string>;
  tokenCount: number;
  novelty: number;
};

type CleanEdge = { from: number; to: number; kind: FlowEdgeKind; weight: number };

const sanitizeNodes = (raw: unknown): CleanNode[] => {
  const list = Array.isArray(raw) ? raw : [];
  const seen = new Set<string>();
  const nodes: CleanNode[] = [];
  for (const entry of list) {
    if (!entry || typeof entry !== 'object') continue;
    const node = entry as Partial<DebateFlowNode>;
    const id = typeof node.id === 'string' ? node.id.trim() : String(node.id ?? '').trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const speechIndex = Math.max(0, Math.trunc(finite(node.speechIndex, 0)));
    const side: DebateSide = SIDES.has(node.side as DebateSide) ? node.side as DebateSide : 'proposition';
    const kind: FlowUnitKind = NODE_KINDS.has(node.kind as FlowUnitKind) ? node.kind as FlowUnitKind : 'claim';
    const teamId = typeof node.teamId === 'string' && node.teamId.trim() ? node.teamId.trim() : `team-${side}`;
    const seatId = typeof node.seatId === 'string' && node.seatId.trim() ? node.seatId.trim() : `seat-${speechIndex}`;
    const { tokens, count } = tokenize(typeof node.text === 'string' ? node.text : '');
    nodes.push({
      id,
      seatId,
      teamId,
      side,
      speechIndex,
      kind,
      confidence: clamp(finite(node.confidence, 0.5), 0.1, 1),
      isJudgeTaggedNewMatter: node.isJudgeTaggedNewMatter === true,
      poiAccepted: node.poiAccepted === true,
      isRestrictedNewMatter: false,
      tokens,
      tokenCount: count,
      novelty: 0.05,
    });
  }
  return nodes;
};

const sanitizeEdges = (raw: unknown, nodes: CleanNode[], indexById: Map<string, number>): CleanEdge[] => {
  const list = Array.isArray(raw) ? raw : [];
  const seen = new Set<string>();
  const edges: CleanEdge[] = [];
  for (const entry of list) {
    if (!entry || typeof entry !== 'object') continue;
    const edge = entry as Partial<DebateFlowEdge>;
    const from = indexById.get(typeof edge.fromNodeId === 'string' ? edge.fromNodeId.trim() : '');
    const to = indexById.get(typeof edge.toNodeId === 'string' ? edge.toNodeId.trim() : '');
    if (from === undefined || to === undefined || from === to) continue;
    // A response cannot precede what it answers.
    if (nodes[from].speechIndex < nodes[to].speechIndex) continue;
    const kind = EDGE_KINDS.has(edge.kind as FlowEdgeKind) ? edge.kind as FlowEdgeKind : null;
    if (!kind) continue;
    const key = `${from}~${to}~${kind}`;
    if (seen.has(key)) continue;
    seen.add(key);
    edges.push({ from, to, kind, weight: clamp(finite(edge.weight, 1), 0, 1) });
  }
  return edges;
};

const normalizeRubric = (rubric?: FormatRubricConfig): FormatRubricConfig => {
  const preset = RUBRIC_PRESETS.bp;
  const source = rubric && typeof rubric === 'object' ? rubric : preset;
  const min = finite(source.minSpeakerScore, preset.minSpeakerScore);
  const max = finite(source.maxSpeakerScore, preset.maxSpeakerScore);
  const restricted = Array.isArray(source.restrictedNewMatterSpeechIndices)
    ? [...new Set(source.restrictedNewMatterSpeechIndices
      .map(value => Math.trunc(finite(value, -1)))
      .filter(value => value >= 0))].sort((left, right) => left - right)
    : [...preset.restrictedNewMatterSpeechIndices];
  return {
    formatId: typeof source.formatId === 'string' && source.formatId.trim() ? source.formatId : preset.formatId,
    minSpeakerScore: Math.min(min, max),
    maxSpeakerScore: Math.max(min, max),
    contentOriginalityWeight: clamp(finite(source.contentOriginalityWeight, preset.contentOriginalityWeight), 0, 10),
    clashWeighingWeight: clamp(finite(source.clashWeighingWeight, preset.clashWeighingWeight), 0, 10),
    rolePoiWeight: clamp(finite(source.rolePoiWeight, preset.rolePoiWeight), 0, 10),
    structureClarityWeight: clamp(finite(source.structureClarityWeight, preset.structureClarityWeight), 0, 10),
    restrictedNewMatterSpeechIndices: restricted,
    newMatterPenaltyPoints: Math.max(0, finite(source.newMatterPenaltyPoints, preset.newMatterPenaltyPoints)),
  };
};

/**
 * Score one debate round. Pure, deterministic and total: malformed nodes,
 * edges or rubric fields are sanitised rather than thrown on.
 */
export function evaluateDebateRound(
  nodesInput: DebateFlowNode[],
  edgesInput: DebateFlowEdge[],
  rubricInput: FormatRubricConfig = RUBRIC_PRESETS.bp,
): DebateRoundEvaluation {
  const rubric = normalizeRubric(rubricInput);
  const restricted = new Set(rubric.restrictedNewMatterSpeechIndices);
  const nodes = sanitizeNodes(nodesInput);
  const indexById = new Map(nodes.map((node, index) => [node.id, index]));
  const edges = sanitizeEdges(edgesInput, nodes, indexById);

  // Restricted new matter is a node property once the rubric is known.
  for (const node of nodes) {
    node.isRestrictedNewMatter = node.isJudgeTaggedNewMatter && restricted.has(node.speechIndex);
  }

  // Novelty: group by speech so only strictly earlier speeches count.
  const noveltyOrder = nodes.map((_, index) => index)
    .sort((left, right) => nodes[left].speechIndex - nodes[right].speechIndex || compareStrings(nodes[left].id, nodes[right].id));
  const priorTokenSets: Set<string>[] = [];
  let cursor = 0;
  while (cursor < noveltyOrder.length) {
    const speechIndex = nodes[noveltyOrder[cursor]].speechIndex;
    let end = cursor;
    while (end < noveltyOrder.length && nodes[noveltyOrder[end]].speechIndex === speechIndex) end += 1;
    const group = noveltyOrder.slice(cursor, end);
    for (const index of group) {
      const node = nodes[index];
      let maxOverlap = 0;
      for (const prior of priorTokenSets) maxOverlap = Math.max(maxOverlap, jaccard(node.tokens, prior));
      const richnessFactor = clamp(0.5 + 0.5 * richnessOf(node.tokens, node.tokenCount), 0.1, 1);
      node.novelty = clamp((1 - maxOverlap) * richnessFactor, 0.05, 1);
    }
    for (const index of group) priorTokenSets.push(nodes[index].tokens);
    cursor = end;
  }

  const incoming: CleanEdge[][] = nodes.map(() => []);
  for (const edge of edges) incoming[edge.to].push(edge);

  const prior = nodes.map(node => clamp(
    node.confidence
      * KIND_WEIGHT[node.kind]
      * (0.5 + 0.5 * node.novelty)
      * (node.isRestrictedNewMatter ? NEW_MATTER_FACTOR : 1),
    0.01,
    1,
  ));
  const survival = [...prior];
  const pressure = new Array<number>(nodes.length).fill(0);
  const supportBoost = new Array<number>(nodes.length).fill(0);
  const processed = new Array<boolean>(nodes.length).fill(false);

  // Reverse speech order: later responses are scored before what they answer.
  const passOrder = nodes.map((_, index) => index)
    .sort((left, right) => nodes[right].speechIndex - nodes[left].speechIndex || compareStrings(nodes[left].id, nodes[right].id));

  for (const index of passOrder) {
    const node = nodes[index];
    let clashPressure = 0;
    let support = 0;
    let collapse = 1;
    for (const edge of incoming[index]) {
      const source = nodes[edge.from];
      const sourceStrength = processed[edge.from] ? survival[edge.from] : prior[edge.from];
      if (edge.kind === 'rebuts') {
        if (source.side !== node.side) clashPressure += edge.weight * sourceStrength;
      } else if (edge.kind === 'weighs_against') {
        if (source.side !== node.side) clashPressure += edge.weight * sourceStrength * WEIGH_AGAINST_MULTIPLIER;
      } else if (edge.kind === 'concedes') {
        collapse *= CONCEDE_COLLAPSE;
      } else if (edge.kind === 'supports') {
        if (source.side === node.side) support += edge.weight * sourceStrength;
      }
    }
    const attenuation = Math.exp(-ATTACK_LAMBDA * clashPressure);
    const boost = MAX_SUPPORT_BOOST * (1 - Math.exp(-support));
    survival[index] = clamp(prior[index] * attenuation * collapse * (1 + boost), 0, 1);
    pressure[index] = clashPressure;
    supportBoost[index] = boost;
    processed[index] = true;
  }

  const isDropped = nodes.map((node, index) => {
    if (!CONSTRUCTIVE_KINDS.has(node.kind)) return false;
    return !incoming[index].some(edge => {
      const source = nodes[edge.from];
      return source.side !== node.side
        && source.speechIndex >= node.speechIndex
        && (edge.kind === 'rebuts' || edge.kind === 'weighs_against' || edge.kind === 'concedes');
    });
  });

  const nodeEvaluations: Record<string, NodeEvaluation> = {};
  nodes.forEach((node, index) => {
    nodeEvaluations[node.id] = {
      nodeId: node.id,
      seatId: node.seatId,
      teamId: node.teamId,
      side: node.side,
      speechIndex: node.speechIndex,
      kind: node.kind,
      priorSurvival: round(prior[index]),
      survival: round(survival[index]),
      novelty: round(node.novelty),
      pressure: round(pressure[index]),
      supportBoost: round(supportBoost[index]),
      isDropped: isDropped[index],
      isRestrictedNewMatter: node.isRestrictedNewMatter,
      poiAccepted: node.poiAccepted,
    };
  });

  // Seat cards: one row per (team, seat), regardless of how many units it spoke.
  const seats = new Map<string, number[]>();
  nodes.forEach((node, index) => {
    const key = `${node.teamId}::${node.seatId}`;
    const group = seats.get(key) ?? [];
    group.push(index);
    seats.set(key, group);
  });

  const weightSum = rubric.contentOriginalityWeight + rubric.clashWeighingWeight + rubric.rolePoiWeight + rubric.structureClarityWeight;
  const speakerScorecards: SpeakerScorecard[] = [];
  for (const group of seats.values()) {
    const groupSet = new Set(group);
    const first = nodes[group[0]];
    const speechIndex = Math.min(...group.map(index => nodes[index].speechIndex));

    const contentNodes = group.filter(index => CONTENT_KINDS.has(nodes[index].kind));
    const contentAndOriginality = clamp(contentNodes.length
      ? average(contentNodes.map(index => survival[index] * (0.5 + 0.5 * nodes[index].novelty)))
      : 0.5 * average(group.map(index => survival[index])), 0, 1);

    const clashNodes = group.filter(index => CLASH_KINDS.has(nodes[index].kind));
    const clashBase = clashNodes.length
      ? average(clashNodes.map(index => survival[index]))
      : 0.5 * average(group.map(index => survival[index]));
    const engagement = edges.filter(edge => groupSet.has(edge.from)
      && nodes[edge.from].side !== nodes[edge.to].side
      && (edge.kind === 'rebuts' || edge.kind === 'weighs_against')).length;
    const clashAndWeighing = clamp(0.75 * clashBase + 0.25 * Math.min(1, engagement / 3), 0, 1);

    const acceptedPois = group.filter(index => nodes[index].poiAccepted).length;
    const poiNodes = group.filter(index => nodes[index].kind === 'poi').length;
    const poiCredit = poiNodes > 0 ? acceptedPois / poiNodes : (acceptedPois > 0 ? 1 : 0.5);
    const roleAndPoi = clamp(0.5 + 0.5 * poiCredit, 0, 1);

    const meanConfidence = average(group.map(index => nodes[index].confidence));
    const meanSurvival = average(group.map(index => survival[index]));
    const structureAndClarity = clamp(0.5 * meanConfidence + 0.5 * meanSurvival, 0, 1);

    const weighted = weightSum > 0
      ? (rubric.contentOriginalityWeight * contentAndOriginality
        + rubric.clashWeighingWeight * clashAndWeighing
        + rubric.rolePoiWeight * roleAndPoi
        + rubric.structureClarityWeight * structureAndClarity) / weightSum
      : 0;
    const mapped = rubric.minSpeakerScore + clamp(weighted, 0, 1) * (rubric.maxSpeakerScore - rubric.minSpeakerScore);
    const violations = group.filter(index => nodes[index].isRestrictedNewMatter).length;
    const newMatterPenalty = violations * rubric.newMatterPenaltyPoints;
    const total = round(clamp(mapped - newMatterPenalty, rubric.minSpeakerScore, rubric.maxSpeakerScore), 1);

    const droppedNodes = group.filter(index => isDropped[index]).length;
    speakerScorecards.push({
      seatId: first.seatId,
      teamId: first.teamId,
      side: first.side,
      speechIndex,
      total,
      contentAndOriginality: round(contentAndOriginality, 4),
      clashAndWeighing: round(clashAndWeighing, 4),
      roleAndPoi: round(roleAndPoi, 4),
      structureAndClarity: round(structureAndClarity, 4),
      newMatterPenalty: round(newMatterPenalty, 2),
      survivingNodes: group.length - droppedNodes,
      droppedNodes,
      averageNovelty: round(average(group.map(index => nodes[index].novelty))),
      acceptedPois,
    });
  }
  speakerScorecards.sort((left, right) => left.speechIndex - right.speechIndex
    || compareStrings(left.seatId, right.seatId)
    || compareStrings(left.teamId, right.teamId));

  // Team projection: sum cards, then total -> clash+content -> teamId.
  const teams = new Map<string, SpeakerScorecard[]>();
  for (const card of speakerScorecards) {
    const group = teams.get(card.teamId) ?? [];
    group.push(card);
    teams.set(card.teamId, group);
  }
  const ranked = [...teams.entries()].map(([teamId, cards]) => {
    const contentAndOriginality = round(cards.reduce((sum, card) => sum + card.contentAndOriginality, 0), 4);
    const clashAndWeighing = round(cards.reduce((sum, card) => sum + card.clashAndWeighing, 0), 4);
    return {
      teamId,
      side: cards[0]?.side ?? null,
      total: round(cards.reduce((sum, card) => sum + card.total, 0), 1),
      contentAndOriginality,
      clashAndWeighing,
      clashPlusContent: round(contentAndOriginality + clashAndWeighing, 4),
      speakers: cards.length,
    };
  }).sort((left, right) => right.total - left.total
    || right.clashPlusContent - left.clashPlusContent
    || compareStrings(left.teamId, right.teamId));
  const teamRankings: TeamStandingProjection[] = ranked.map((entry, index) => ({ ...entry, rank: index + 1 }));

  return { nodeEvaluations, speakerScorecards, teamRankings };
}

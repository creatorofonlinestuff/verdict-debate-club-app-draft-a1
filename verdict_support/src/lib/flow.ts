import { getFormatConfig } from './timers';

// Flowing, argument mapping and delivery analytics: pure functions so the
// round workspace can stay a thin UI layer and every heuristic is testable.

export type FlowSide = 'proposition' | 'opposition' | 'neutral';
export type FlowCardKind = 'argument' | 'rebuttal' | 'extension' | 'poi' | 'weighing';
export type FlowCardStatus = 'open' | 'answered' | 'dropped' | 'extended';

export type FlowCard = {
  id: string;
  segmentIndex: number;
  side: FlowSide;
  kind: FlowCardKind;
  claim: string;
  warrant: string;
  impact: string;
  source: string;
  status: FlowCardStatus;
  createdAt: string;
};

export type FlowColumn = { index: number; name: string; short: string; side: FlowSide; description: string };

export const FLOW_CARD_KINDS: { id: FlowCardKind; label: string }[] = [
  { id: 'argument', label: 'Argument' },
  { id: 'rebuttal', label: 'Rebuttal' },
  { id: 'extension', label: 'Extension' },
  { id: 'poi', label: 'Point of information' },
  { id: 'weighing', label: 'Weighing' },
];

export const FLOW_STATUSES: { id: FlowCardStatus; label: string }[] = [
  { id: 'open', label: 'Open' },
  { id: 'answered', label: 'Answered' },
  { id: 'dropped', label: 'Dropped' },
  { id: 'extended', label: 'Extended' },
];

export function sideOfSegment(name: string): FlowSide {
  const value = String(name ?? '').toLocaleLowerCase();
  if (/(prop|government|affirmative)/.test(value)) return 'proposition';
  if (/(opp|negative|con)/.test(value)) return 'opposition';
  return 'neutral';
}

const shortName = (name: string): string => {
  const acronym = String(name ?? '').match(/\(([A-Z][A-Za-z ]{1,14})\)/)?.[1];
  if (acronym) return acronym;
  const words = String(name ?? '').trim().split(/\s+/);
  return words.length > 2 ? words.slice(0, 2).join(' ') : words.join(' ');
};

/** One flow column per speech segment of the chosen format. */
export function flowColumns(formatId: string): FlowColumn[] {
  const format = getFormatConfig(formatId);
  return format.segments.map((segment, index) => ({
    index,
    name: segment.name,
    short: shortName(segment.name),
    side: sideOfSegment(segment.name),
    description: segment.description,
  }));
}

const cleanText = (value: unknown, max: number): string => typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, max) : '';

/** Build a validated card; returns null when the claim is empty. */
export function createFlowCard(input: Partial<FlowCard> & { segmentIndex: number }, id = `flow-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`): FlowCard | null {
  const claim = cleanText(input.claim, 400);
  if (claim.length < 3) return null;
  const segmentIndex = Number.isFinite(input.segmentIndex) ? Math.max(0, Math.round(input.segmentIndex)) : 0;
  return {
    id,
    segmentIndex,
    side: input.side === 'proposition' || input.side === 'opposition' || input.side === 'neutral' ? input.side : 'neutral',
    kind: FLOW_CARD_KINDS.some(kind => kind.id === input.kind) ? input.kind as FlowCardKind : 'argument',
    claim,
    warrant: cleanText(input.warrant, 600),
    impact: cleanText(input.impact, 400),
    source: cleanText(input.source, 200),
    status: FLOW_STATUSES.some(status => status.id === input.status) ? input.status as FlowCardStatus : 'open',
    createdAt: typeof input.createdAt === 'string' && input.createdAt ? input.createdAt : new Date().toISOString(),
  };
}

export type FlowSummary = {
  total: number;
  byStatus: Record<FlowCardStatus, number>;
  byKind: Record<FlowCardKind, number>;
  bySide: Record<FlowSide, number>;
  droppedPoints: FlowCard[];
  openPoints: FlowCard[];
  answerRate: number;
  clashBalance: { proposition: number; opposition: number; leaning: 'proposition' | 'opposition' | 'balanced' | 'empty' };
  byColumn: { index: number; count: number }[];
};

export function summarizeFlow(cards: FlowCard[]): FlowSummary {
  const byStatus: Record<FlowCardStatus, number> = { open: 0, answered: 0, dropped: 0, extended: 0 };
  const byKind: Record<FlowCardKind, number> = { argument: 0, rebuttal: 0, extension: 0, poi: 0, weighing: 0 };
  const bySide: Record<FlowSide, number> = { proposition: 0, opposition: 0, neutral: 0 };
  const columns = new Map<number, number>();
  for (const card of cards) {
    byStatus[card.status] += 1;
    byKind[card.kind] += 1;
    bySide[card.side] += 1;
    columns.set(card.segmentIndex, (columns.get(card.segmentIndex) ?? 0) + 1);
  }
  const responded = byStatus.answered + byStatus.extended;
  const answerRate = cards.length ? responded / cards.length : 0;
  const difference = bySide.proposition - bySide.opposition;
  return {
    total: cards.length,
    byStatus,
    byKind,
    bySide,
    droppedPoints: cards.filter(card => card.status === 'dropped'),
    openPoints: cards.filter(card => card.status === 'open'),
    answerRate,
    clashBalance: {
      proposition: bySide.proposition,
      opposition: bySide.opposition,
      leaning: !cards.length ? 'empty' : Math.abs(difference) <= 1 ? 'balanced' : difference > 0 ? 'proposition' : 'opposition',
    },
    byColumn: [...columns.entries()].sort((a, b) => a[0] - b[0]).map(([index, count]) => ({ index, count })),
  };
}

export type FallacyFlag = { id: string; label: string; evidence: string; hint: string };

const FALLACY_RULES: { id: string; label: string; pattern: RegExp; hint: string }[] = [
  { id: 'ad-hominem', label: 'Ad hominem', pattern: /\b(?:you(?:'re| are) (?:wrong|stupid|clueless|naive)|because (?:you|he|she|they) (?:is|are|always) (?:biased|ignorant|too young))\b/i, hint: 'It attacks the person, not the argument.' },
  { id: 'straw-man', label: 'Straw man', pattern: /\b(?:so (?:you|they)(?:'re| are| think| want) (?:saying|to say)|what (?:you|they)(?:'re| are) really saying is)\b/i, hint: 'Check whether the strongest version of the opposing case was answered.' },
  { id: 'slippery-slope', label: 'Slippery slope', pattern: /\b(?:will (?:inevitably|eventually|simply) lead to|next thing you know|opens? the (?:door|floodgates))\b/i, hint: 'Each step in the chain needs its own evidence.' },
  { id: 'false-dilemma', label: 'False dilemma', pattern: /\b(?:either .{2,60} or .{2,60}|there (?:are|is) only two (?:options|choices|ways))\b/i, hint: 'Look for a third option before accepting the choice.' },
  { id: 'appeal-to-authority', label: 'Appeal to authority', pattern: /\b(?:experts? (?:say|agree)|scientists? (?:prove|agree)|everyone knows|studies (?:show|prove))\b/i, hint: 'Ask which authority, which study, and whether it is relevant.' },
  { id: 'hasty-generalisation', label: 'Hasty generalisation', pattern: /\b(?:all|every|none|never|always) [a-z]+ (?:are|is|do|does|will)\b/i, hint: 'One example rarely supports “all” or “never”.' },
  { id: 'whataboutism', label: 'Whataboutism', pattern: /\bwhat about\b|\bbut (?:you|they) also\b/i, hint: 'A different wrong does not answer the point.' },
  { id: 'circular', label: 'Circular reasoning', pattern: /\b(?:because it is (?:true|right|good)|it(?:'s| is) (?:true|right) because)\b/i, hint: 'The premise should not assume the conclusion.' },
  { id: 'appeal-to-emotion', label: 'Appeal to emotion', pattern: /\b(?:think of the children|how would you feel|any decent person)\b/i, hint: 'Name the emotion, then ask which impact it actually proves.' },
  { id: 'motte-and-bailey', label: 'Motte-and-bailey', pattern: /\b(?:all (?:i|we)(?:'m| am| are) saying is|nobody (?:is|was) saying|the (?:real|actual) point is|at (?:its|the) core,? (?:i|we) (?:just|only))\b/i, hint: 'A modest claim is being defended after a stronger one was attacked - ask which claim carries the impact.' },
  { id: 'equivocation', label: 'Equivocation', pattern: /\b(?:in one sense|in a sense|what (?:they|you) really mean by|when (?:i|we) say .{2,30} (?:i|we) mean)\b/i, hint: 'The key word may shift meaning between premise and conclusion - pin one definition.' },
];

/**
 * Surface possible fallacies in a passage. This is a pattern-matching prompt
 * for review, not a verdict: the speaker may be quoting or pre-empting.
 */
export function detectFallacies(text: string): FallacyFlag[] {
  const value = String(text ?? '');
  if (!value.trim()) return [];
  return FALLACY_RULES.flatMap(rule => {
    const match = rule.pattern.exec(value);
    if (!match) return [];
    const start = Math.max(0, match.index - 20);
    const evidence = value.slice(start, Math.min(value.length, match.index + match[0].length + 20)).replace(/\s+/g, ' ').trim();
    return [{ id: rule.id, label: rule.label, evidence: `…${evidence}…`, hint: rule.hint }];
  });
}

export type ClashNode = { id: string; card: FlowCard; column: number; row: number; fallacyCount: number };
export type ClashEdge = { from: string; to: string; kind: 'clash' | 'dropped' };

/**
 * Lay out the flow as a clash graph: one column per side, a node per card, and
 * an edge from each rebuttal to the most recent opposing argument it responds
 * to (inferred from speech order - the flow has no explicit parent link).
 * Fallacy counts come from the same heuristic review as the fallacy panel.
 */
export function buildClashGraph(cards: FlowCard[]): { nodes: ClashNode[]; edges: ClashEdge[] } {
  const sides: FlowSide[] = ['proposition', 'opposition', 'neutral'];
  const columns = new Map<FlowSide, number>(sides.map((side, index) => [side, index]));
  const rows = new Map<FlowSide, number>();
  const ordered = [...cards].sort((a, b) => a.segmentIndex - b.segmentIndex || a.createdAt.localeCompare(b.createdAt));
  const nodes: ClashNode[] = ordered.map(card => {
    const row = rows.get(card.side) ?? 0;
    rows.set(card.side, row + 1);
    return {
      id: card.id, card,
      column: columns.get(card.side) ?? 2, row,
      fallacyCount: detectFallacies(`${card.claim} ${card.warrant} ${card.impact}`).length,
    };
  });
  const edges: ClashEdge[] = [];
  for (const node of nodes) {
    if (node.card.kind !== 'rebuttal') continue;
    const target = [...nodes].reverse().find(other =>
      other.id !== node.id
      && other.card.segmentIndex <= node.card.segmentIndex
      && other.card.side !== node.card.side
      && other.card.side !== 'neutral'
      && (other.card.kind === 'argument' || other.card.kind === 'extension' || other.card.kind === 'rebuttal'));
    if (target) edges.push({ from: target.id, to: node.id, kind: node.card.status === 'dropped' ? 'dropped' : 'clash' });
  }
  return { nodes, edges };
}

export type DeliveryMetrics = {
  words: number;
  durationSeconds: number;
  wordsPerMinute: number;
  pace: 'no speech' | 'slow' | 'steady' | 'quick' | 'very quick';
  fillers: { word: string; count: number }[];
  fillerTotal: number;
  fillersPerMinute: number;
  hedges: { word: string; count: number }[];
  sentences: number;
  longSentences: number;
  longestSentenceWords: number;
  repeatedWords: { word: string; count: number }[];
};

const FILLERS = ['um', 'uh', 'erm', 'er', 'like', 'you know', 'basically', 'actually', 'literally', 'sort of', 'kind of', 'i mean', 'right'];
const HEDGES = ['maybe', 'perhaps', 'probably', 'i think', 'i guess', 'might', 'could be', 'just'];
const STOPWORDS = new Set(['that', 'this', 'with', 'have', 'from', 'they', 'their', 'there', 'which', 'would', 'should', 'could', 'about', 'because', 'what', 'when', 'where', 'your', 'will', 'been', 'being', 'into', 'than', 'then', 'them', 'also', 'more', 'most', 'some', 'such', 'only', 'very', 'just', 'like']);

const countPhrases = (text: string, phrases: string[]): { word: string; count: number }[] => {
  const lower = ` ${text.toLocaleLowerCase().replace(/[^a-z' ]+/g, ' ').replace(/\s+/g, ' ')} `;
  return phrases.map(phrase => {
    const matches = lower.match(new RegExp(`(?<= )${phrase.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?= )`, 'g'));
    return { word: phrase, count: matches?.length ?? 0 };
  }).filter(entry => entry.count > 0).sort((a, b) => b.count - a.count);
};

/** Words-per-minute, filler, hedge and sentence-length analytics for a transcript. */
export function deliveryMetrics(transcript: string, durationSeconds: number): DeliveryMetrics {
  const text = String(transcript ?? '').trim();
  const words = text.match(/[A-Za-z']+/g) ?? [];
  const duration = Number.isFinite(durationSeconds) ? Math.max(0, durationSeconds) : 0;
  const wordsPerMinute = duration > 0 ? Math.round((words.length / duration) * 60) : 0;
  const pace: DeliveryMetrics['pace'] = !words.length ? 'no speech' : duration <= 0 ? 'no speech' : wordsPerMinute < 100 ? 'slow' : wordsPerMinute < 140 ? 'steady' : wordsPerMinute < 180 ? 'quick' : 'very quick';
  const fillers = countPhrases(text, FILLERS);
  const fillerTotal = fillers.reduce((sum, entry) => sum + entry.count, 0);
  const sentenceWordCounts = text.split(/[.!?]+/).map(sentence => (sentence.match(/[A-Za-z']+/g) ?? []).length).filter(count => count > 0);
  const frequencies = new Map<string, number>();
  for (const word of words.map(word => word.toLocaleLowerCase())) {
    if (word.length < 5 || STOPWORDS.has(word)) continue;
    frequencies.set(word, (frequencies.get(word) ?? 0) + 1);
  }
  return {
    words: words.length,
    durationSeconds: Math.round(duration),
    wordsPerMinute,
    pace,
    fillers,
    fillerTotal,
    fillersPerMinute: duration > 0 ? Math.round((fillerTotal / duration) * 60 * 10) / 10 : 0,
    hedges: countPhrases(text, HEDGES),
    sentences: sentenceWordCounts.length,
    longSentences: sentenceWordCounts.filter(count => count > 30).length,
    longestSentenceWords: sentenceWordCounts.length ? Math.max(...sentenceWordCounts) : 0,
    repeatedWords: [...frequencies.entries()].filter(([, count]) => count >= 3).sort((a, b) => b[1] - a[1]).slice(0, 5).map(([word, count]) => ({ word, count })),
  };
}

/** One extracted speech point, ready for the flow matrix and the Dung graph. */
export type ExtractedSpeechPoint = {
  id: string;
  kind: 'claim' | 'warrant';
  text: string;
  side: FlowSide;
  sentence: number;
  supports: string | null;
};

const CLAIM_CUES = /\b(we (?:should|must|will|would|argue|contend|propose)|this house|the (?:key|point|problem|solution|reason|impact)|it is (?:clear|evident)|there (?:is|are)|therefore|thus|hence)\b/i;
const WARRANT_CUES = /\b(because|since|as a result|for example|for instance|evidence|data|study|report|survey|research|statistic|according to|which means|this shows|leads to|results in|so that)\b/i;
const OPPOSITION_CUES = /\b(however|but|yet|counter|opposition|flawed|fails|wrong|costly|risk|harm|unless|although)\b/i;
const PROPOSITION_CUES = /\b(should|must|benefit|protect|improve|solution|we propose|this house believes)\b/i;

/**
 * Split a pasted or dictated speech into claim and warrant points.
 * Warrants are attached to the claim they follow so the flow matrix can link
 * answers, and the ids are stable for the same sentence text.
 */
export function extractClaimsFromSpeech(text: string, options: { side?: FlowSide; maxPoints?: number } = {}): ExtractedSpeechPoint[] {
  const maxPoints = Math.max(1, Math.min(24, options.maxPoints ?? 10));
  const baseSide = options.side ?? 'neutral';
  const sentences = String(text ?? '')
    .split(/(?<=[.!?])\s+|\n+/)
    .map(sentence => sentence.replace(/\s+/g, ' ').trim())
    .filter(sentence => sentence.split(/\s+/).length >= 4)
    .slice(0, 80);
  const points: ExtractedSpeechPoint[] = [];
  let lastClaim: ExtractedSpeechPoint | null = null;
  for (let index = 0; index < sentences.length && points.length < maxPoints; index += 1) {
    const sentence = sentences[index].slice(0, 200);
    const side: FlowSide = OPPOSITION_CUES.test(sentence) && !PROPOSITION_CUES.test(sentence)
      ? 'opposition'
      : PROPOSITION_CUES.test(sentence) ? 'proposition' : baseSide;
    if (lastClaim && WARRANT_CUES.test(sentence)) {
      points.push({ id: `W${index + 1}: ${sentence.slice(0, 60)}`, kind: 'warrant', text: sentence, side: lastClaim.side, sentence: index, supports: lastClaim.id });
      continue;
    }
    if (!CLAIM_CUES.test(sentence) && sentence.split(/\s+/).length < 6) continue;
    const point: ExtractedSpeechPoint = { id: `C${index + 1}: ${sentence.slice(0, 60)}`, kind: 'claim', text: sentence, side, sentence: index, supports: null };
    points.push(point);
    lastClaim = point;
  }
  return points;
}

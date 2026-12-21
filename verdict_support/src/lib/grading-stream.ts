// Lightweight debate grading transport.
//
// Reasoning models stream a rubric as compact delta chunks instead of one
// monolithic JSON blob. A criterion bitmask plus sparse score arrays keep each
// frame small, and a deterministic cache keyed by
// SHA-256(normalisedArgument + rubricHash) makes an identical re-submission
// resolve without a single extra model token.

import { sha256 } from '@noble/hashes/sha2.js';
import { toHex, utf8 } from './crypto/bytes';
import { SimHashIndex, simhash64 } from './math/simhash';

export type RubricCriterion = { id: string; score: number; max?: number; band?: string; note?: string };
export type RubricEvaluation = { rubricHash: string; criteria: RubricCriterion[]; overall?: number; confidence?: number };

/** Bitmask-backed compact rubric. `f` is a base36 criterion-presence mask. */
export type SparseRubric = {
  f: string;
  s: number[];
  b?: Record<string, string>;
  n?: Record<string, string>;
  o?: number;
  c?: number;
};

/** Sparse delta against the previous frame. Only changed slots are sent. */
export type RubricDelta = {
  t: 'delta';
  f?: string;
  i?: number[];
  s?: number[];
  b?: Record<string, string>;
  n?: Record<string, string>;
  o?: number;
  c?: number;
};

export type GradingEvent =
  | { type: 'meta'; rubricHash: string; ids: string[]; at: number }
  | { type: 'update'; delta: RubricDelta; sparse: SparseRubric; at: number }
  | { type: 'done'; sparse: SparseRubric; at: number }
  | { type: 'error'; message: string };

const MAX_CRITERIA = 30;

/** Lowercase, collapse whitespace: the same argument typed twice hashes once. */
export function normalizeArgument(text: string): string {
  return String(text ?? '').toLowerCase().replace(/[“”]/g, '"').replace(/[‘’]/g, "'").replace(/\s+/g, ' ').replace(/^[\s.;:!?,]+|[\s.;:!?,]+$/g, '').trim();
}

/** Deterministic cache key: identical argument + rubric always resolves to one slot. */
export function gradingCacheKey(argument: string, rubricHash: string): string {
  return toHex(sha256(utf8(`${normalizeArgument(argument)}|${String(rubricHash ?? '')}`)));
}

function bitmaskOf(present: boolean[]): string {
  let mask = 0;
  present.forEach((value, index) => { if (value && index < MAX_CRITERIA) mask |= 1 << index; });
  return (mask >>> 0).toString(36);
}

function hasBit(mask: number, index: number): boolean {
  return ((mask >>> index) & 1) === 1;
}

export function encodeRubricSparse(evaluation: RubricEvaluation): SparseRubric {
  const criteria = Array.isArray(evaluation.criteria) ? evaluation.criteria.slice(0, MAX_CRITERIA) : [];
  const present = criteria.map(criterion => Boolean(criterion && criterion.id));
  const sparse: SparseRubric = { f: bitmaskOf(present), s: [] };
  criteria.forEach((criterion, index) => {
    if (!present[index]) return;
    sparse.s.push(Math.round(Number(criterion.score ?? 0) * 100) / 100);
    if (criterion.band) (sparse.b ??= {})[String(index)] = criterion.band;
    if (criterion.note) (sparse.n ??= {})[String(index)] = criterion.note;
  });
  if (typeof evaluation.overall === 'number') sparse.o = Math.round(evaluation.overall * 100) / 100;
  if (typeof evaluation.confidence === 'number') sparse.c = Math.round(evaluation.confidence * 100) / 100;
  return sparse;
}

export function decodeRubricSparse(sparse: SparseRubric, ids: string[]): RubricEvaluation {
  const mask = parseInt(sparse.f || '0', 36) >>> 0;
  const criteria: RubricCriterion[] = [];
  let cursor = 0;
  for (let index = 0; index < ids.length && index < MAX_CRITERIA; index += 1) {
    if (!hasBit(mask, index)) continue;
    criteria.push({
      id: ids[index],
      score: sparse.s[cursor] ?? 0,
      band: sparse.b?.[String(index)],
      note: sparse.n?.[String(index)],
    });
    cursor += 1;
  }
  return { rubricHash: '', criteria, overall: sparse.o, confidence: sparse.c };
}

/** Diff two compact frames: only changed scores, bands and notes are sent. */
export function deltaBetween(previous: SparseRubric | null, next: SparseRubric): RubricDelta {
  if (!previous) return { t: 'delta', f: next.f, i: next.s.map((_, index) => index), s: next.s, b: next.b, n: next.n, o: next.o, c: next.c };
  const delta: RubricDelta = { t: 'delta' };
  if (previous.f !== next.f) delta.f = next.f;
  const changed: number[] = [];
  const scores: number[] = [];
  next.s.forEach((score, index) => {
    if (previous.s[index] !== score) { changed.push(index); scores.push(score); }
  });
  if (changed.length) { delta.i = changed; delta.s = scores; }
  const diffMap = (before?: Record<string, string>, after?: Record<string, string>) => {
    const out: Record<string, string> = {};
    for (const [key, value] of Object.entries(after ?? {})) if (before?.[key] !== value) out[key] = value;
    return Object.keys(out).length ? out : undefined;
  };
  const bands = diffMap(previous.b, next.b);
  const notes = diffMap(previous.n, next.n);
  if (bands) delta.b = bands;
  if (notes) delta.n = notes;
  if (previous.o !== next.o) delta.o = next.o;
  if (previous.c !== next.c) delta.c = next.c;
  return delta;
}

export function applyRubricDelta(base: SparseRubric | null, delta: RubricDelta): SparseRubric {
  const next: SparseRubric = base ? { ...base, s: [...base.s], b: base.b ? { ...base.b } : undefined, n: base.n ? { ...base.n } : undefined } : { f: '0', s: [] };
  if (delta.f !== undefined) next.f = delta.f;
  if (delta.i && delta.s) delta.i.forEach((index, position) => { next.s[index] = delta.s![position]; });
  if (delta.b) next.b = { ...(next.b ?? {}), ...delta.b };
  if (delta.n) next.n = { ...(next.n ?? {}), ...delta.n };
  if (delta.o !== undefined) next.o = delta.o;
  if (delta.c !== undefined) next.c = delta.c;
  return next;
}

export const payloadBytes = (value: unknown): number => utf8(JSON.stringify(value)).length;

export function compressionRatio(fullBytes: number, compactBytes: number): number {
  if (!(fullBytes > 0)) return 0;
  return Math.round((1 - compactBytes / fullBytes) * 1000) / 1000;
}

/** Progressive snapshots of one evaluation, as a reasoning model would emit them. */
export function gradingSteps(evaluation: RubricEvaluation, steps = 4): RubricEvaluation[] {
  const criteria = evaluation.criteria;
  const snapshots: RubricEvaluation[] = [];
  for (let step = 1; step <= steps; step += 1) {
    const take = Math.max(1, Math.ceil((criteria.length * step) / steps));
    snapshots.push({
      ...evaluation,
      criteria: criteria.slice(0, take).map((criterion, index) => ({
        ...criterion,
        score: criterion.score,
        // Notes arrive with the final pass: streaming scores first keeps the
        // early frames tiny, which is the whole point of the delta protocol.
        note: step === steps && index < take ? criterion.note : undefined,
      })),
      overall: step === steps ? evaluation.overall : evaluation.overall === undefined ? undefined : Math.round(evaluation.overall * (step / steps) * 10) / 10,
      confidence: evaluation.confidence === undefined ? undefined : Math.round(evaluation.confidence * (step / steps) * 100) / 100,
    });
  }
  return snapshots;
}

/** NDJSON frames: one meta line, one delta per snapshot, then done. */
export function encodeGradingStream(evaluation: RubricEvaluation, options: { steps?: number; at?: number } = {}): string[] {
  const at = options.at ?? Date.now();
  const ids = evaluation.criteria.map(criterion => criterion.id);
  const lines = [JSON.stringify({ type: 'meta', rubricHash: evaluation.rubricHash, ids, at })];
  let sparse: SparseRubric | null = null;
  for (const snapshot of gradingSteps(evaluation, options.steps ?? 4)) {
    const next = encodeRubricSparse(snapshot);
    const delta = deltaBetween(sparse, next);
    sparse = next;
    lines.push(JSON.stringify({ type: 'update', delta, at }));
  }
  lines.push(JSON.stringify({ type: 'done', at }));
  return lines;
}

/** Parse arbitrary chunk boundaries (slow 3G) into whole NDJSON frames. */
export async function* parseGradingStream(chunks: AsyncIterable<string>): AsyncGenerator<GradingEvent> {
  let buffer = '';
  let ids: string[] = [];
  let sparse: SparseRubric | null = null;
  for await (const chunk of chunks) {
    buffer += chunk;
    let newline = buffer.indexOf('\n');
    while (newline >= 0) {
      const line = buffer.slice(0, newline).trim();
      buffer = buffer.slice(newline + 1);
      newline = buffer.indexOf('\n');
      if (!line) continue;
      let frame: { type?: string; ids?: string[]; rubricHash?: string; delta?: RubricDelta; at?: number };
      try { frame = JSON.parse(line); } catch { yield { type: 'error', message: 'Malformed grading frame.' }; continue; }
      if (frame.type === 'meta') { ids = Array.isArray(frame.ids) ? frame.ids : []; yield { type: 'meta', rubricHash: String(frame.rubricHash ?? ''), ids, at: Number(frame.at ?? 0) }; }
      else if (frame.type === 'update' && frame.delta) { sparse = applyRubricDelta(sparse, frame.delta); yield { type: 'update', delta: frame.delta, sparse, at: Number(frame.at ?? 0) }; }
      else if (frame.type === 'done') { if (sparse) yield { type: 'done', sparse, at: Number(frame.at ?? 0) }; }
    }
  }
  if (buffer.trim()) {
    try {
      const frame = JSON.parse(buffer);
      if (frame.type === 'done' && sparse) yield { type: 'done', sparse, at: Number(frame.at ?? 0) };
    } catch { yield { type: 'error', message: 'Truncated grading frame.' }; }
  }
}

/** Fisher-Yates-free chunking that splits frames mid-line, like a real network. */
export async function* chunkLines(lines: string[], chunkSize = 48, delayMs = 0): AsyncGenerator<string> {
  const text = lines.join('\n') + '\n';
  for (let offset = 0; offset < text.length; offset += chunkSize) {
    if (delayMs > 0) await new Promise(resolve => setTimeout(resolve, delayMs));
    yield text.slice(offset, offset + chunkSize);
  }
}

export type CacheStats = { size: number; hits: number; nearHits: number; misses: number; hitRate: number; maxEntries: number };

/** How a cached rubric was resolved: exact SHA-256 key or a SimHash neighbour. */
export type CacheResolution = { evaluation: RubricEvaluation; mode: 'exact' | 'near'; distance: number };

type CacheEntry = { value: RubricEvaluation; savedAt: number; rubricHash: string; fingerprint: bigint };

/**
 * Bounded LRU + TTL cache for finished evaluations.
 *
 * Exact lookups use SHA-256(normalisedArgument + rubricHash). When enabled,
 * a miss also probes a 64-bit SimHash index scoped to the same rubric, so a
 * one-word edit resolves without another model call. Unrelated arguments are
 * ~32 bits apart, so a threshold of a few bits has no practical false-positive
 * rate.
 */
export class GradingCache {
  private store = new Map<string, CacheEntry>();
  private indexes = new Map<string, SimHashIndex<string>>();
  private hits = 0;
  private nearHits = 0;
  private misses = 0;
  private maxEntries: number;
  private ttlMs: number;
  private now: () => number;
  private nearDistance: number;

  constructor(options: { maxEntries?: number; ttlMs?: number; now?: () => number; nearDuplicateDistance?: number } = {}) {
    this.maxEntries = Math.max(1, options.maxEntries ?? 200);
    this.ttlMs = Math.max(1000, options.ttlMs ?? 10 * 60_000);
    this.now = options.now ?? Date.now;
    this.nearDistance = Math.max(0, Math.floor(options.nearDuplicateDistance ?? 0));
  }

  private fresh(entry: CacheEntry): boolean {
    return this.now() - entry.savedAt <= this.ttlMs;
  }

  private drop(key: string): void {
    const entry = this.store.get(key);
    if (!entry) return;
    this.store.delete(key);
    this.indexes.get(entry.rubricHash)?.delete(key);
  }

  private touch(key: string, entry: CacheEntry): void {
    // Refresh LRU order.
    this.store.delete(key);
    this.store.set(key, entry);
  }

  /** Resolve an argument, reporting whether it was exact or a near-duplicate. */
  resolve(argument: string, rubricHash: string): CacheResolution | null {
    const key = gradingCacheKey(argument, rubricHash);
    const exact = this.store.get(key);
    if (exact && this.fresh(exact)) {
      this.hits += 1;
      this.touch(key, exact);
      return { evaluation: structuredClone(exact.value), mode: 'exact', distance: 0 };
    }
    if (exact) this.drop(key);
    if (this.nearDistance > 0) {
      const index = this.indexes.get(rubricHash);
      const nearest = index?.nearest(simhash64(normalizeArgument(argument)), this.nearDistance) ?? null;
      const near = nearest ? this.store.get(nearest.value) : undefined;
      if (nearest && near && near.rubricHash === rubricHash && this.fresh(near)) {
        this.nearHits += 1;
        this.touch(nearest.value, near);
        return { evaluation: structuredClone(near.value), mode: 'near', distance: nearest.distance };
      }
    }
    this.misses += 1;
    return null;
  }

  get(argument: string, rubricHash: string): RubricEvaluation | null {
    return this.resolve(argument, rubricHash)?.evaluation ?? null;
  }

  set(argument: string, rubricHash: string, evaluation: RubricEvaluation): void {
    const key = gradingCacheKey(argument, rubricHash);
    this.drop(key);
    const entry: CacheEntry = {
      value: structuredClone({ ...evaluation, rubricHash }),
      savedAt: this.now(),
      rubricHash,
      fingerprint: simhash64(normalizeArgument(argument)),
    };
    this.store.set(key, entry);
    if (this.nearDistance > 0) {
      let index = this.indexes.get(rubricHash);
      if (!index) {
        index = new SimHashIndex<string>({ maxEntries: this.maxEntries, threshold: this.nearDistance });
        this.indexes.set(rubricHash, index);
      }
      index.set(key, entry.fingerprint);
    }
    while (this.store.size > this.maxEntries) {
      const oldest = this.store.keys().next().value;
      if (oldest === undefined) break;
      this.drop(oldest);
    }
  }

  clear(): void {
    this.store.clear();
    this.indexes.clear();
    this.hits = 0;
    this.nearHits = 0;
    this.misses = 0;
  }

  stats(): CacheStats {
    const total = this.hits + this.nearHits + this.misses;
    return {
      size: this.store.size,
      hits: this.hits,
      nearHits: this.nearHits,
      misses: this.misses,
      hitRate: total ? Math.round(((this.hits + this.nearHits) / total) * 100) / 100 : 0,
      maxEntries: this.maxEntries,
    };
  }
}

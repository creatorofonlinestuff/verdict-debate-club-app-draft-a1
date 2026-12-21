// Compact rubric transport shared by the serverless API and the local server.
//
// A reasoning model returns one rubric object; this module turns it into
// newline-delimited JSON frames where every frame after `meta` is a sparse
// delta: a base36 criterion bitmask plus only the scores, rationales and total
// that actually changed. The browser decoder lives in src/lib/grading-stream.ts
// and reads the same field names (f, i, s, n, o).

import { sha256 } from '@noble/hashes/sha2.js';

const encoder = new TextEncoder();
export const MAX_CRITERIA = 30;

const toHex = bytes => Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');

/** Lowercase, collapse whitespace and strip edge punctuation. */
export function normalizeArgument(text) {
  return String(text ?? '')
    .toLowerCase()
    .replace(/[\u201c\u201d]/g, '"')
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/\s+/g, ' ')
    .replace(/^[\s.;:!?,]+|[\s.;:!?,]+$/g, '')
    .trim();
}

export function hashText(value) {
  return toHex(sha256(encoder.encode(String(value ?? ''))));
}

/** Deterministic cache key: SHA-256(normalisedArgument + rubricHash). */
export function gradingCacheKey(argument, rubricHash) {
  return hashText(`${normalizeArgument(argument)}|${String(rubricHash ?? '')}`);
}

/** Short stable identity for the rubric definition (ids + maxima + prompt). */
export function rubricHashFor(parts) {
  return hashText(Array.isArray(parts) ? parts.join('|') : String(parts ?? '')).slice(0, 16);
}

function bitmaskOf(present) {
  let mask = 0;
  present.forEach((value, index) => { if (value && index < MAX_CRITERIA) mask |= 1 << index; });
  return (mask >>> 0).toString(36);
}

function hasBit(mask, index) {
  return ((mask >>> index) & 1) === 1;
}

export function encodeSparseGrade(grade) {
  const criteria = Array.isArray(grade?.criteria) ? grade.criteria.slice(0, MAX_CRITERIA) : [];
  const present = criteria.map(item => Boolean(item && item.id));
  const sparse = { f: bitmaskOf(present), s: [] };
  criteria.forEach((item, index) => {
    if (!present[index]) return;
    sparse.s.push(Math.round(Number(item.score ?? 0) * 100) / 100);
    if (item.rationale) (sparse.n ??= {})[String(index)] = String(item.rationale).slice(0, 600);
  });
  const total = Number(grade?.total);
  if (Number.isFinite(total)) sparse.o = Math.round(total * 10) / 10;
  return sparse;
}

export function decodeSparseGrade(sparse, ids) {
  const mask = parseInt(sparse?.f || '0', 36) >>> 0;
  const criteria = [];
  let cursor = 0;
  for (let index = 0; index < ids.length && index < MAX_CRITERIA; index += 1) {
    if (!hasBit(mask, index)) continue;
    criteria.push({ id: ids[index], score: sparse.s[cursor] ?? 0, rationale: sparse.n?.[String(index)] });
    cursor += 1;
  }
  return { criteria, total: sparse.o };
}

export function deltaBetween(previous, next) {
  if (!previous) return { t: 'delta', f: next.f, i: next.s.map((_, index) => index), s: next.s, n: next.n, o: next.o };
  const delta = { t: 'delta' };
  if (previous.f !== next.f) delta.f = next.f;
  const changed = [];
  const scores = [];
  next.s.forEach((score, index) => {
    if (previous.s[index] !== score) { changed.push(index); scores.push(score); }
  });
  if (changed.length) { delta.i = changed; delta.s = scores; }
  const notes = {};
  for (const [key, value] of Object.entries(next.n ?? {})) if (previous.n?.[key] !== value) notes[key] = value;
  if (Object.keys(notes).length) delta.n = notes;
  if (previous.o !== next.o) delta.o = next.o;
  return delta;
}

export function applyDelta(base, delta) {
  const next = base
    ? { ...base, s: [...base.s], n: base.n ? { ...base.n } : undefined }
    : { f: '0', s: [] };
  if (delta.f !== undefined) next.f = delta.f;
  if (delta.i && delta.s) delta.i.forEach((index, position) => { next.s[index] = delta.s[position]; });
  if (delta.n) next.n = { ...(next.n ?? {}), ...delta.n };
  if (delta.o !== undefined) next.o = delta.o;
  return next;
}

/** Progressive snapshots: criterion k appears at frame ceil(k * steps / n). */
export function progressiveGrades(grade, steps = 4) {
  const criteria = Array.isArray(grade?.criteria) ? grade.criteria : [];
  const count = Math.max(1, Math.min(12, Math.round(Number(steps)) || 4));
  const snapshots = [];
  for (let step = 1; step <= count; step += 1) {
    const take = Math.max(1, Math.ceil((criteria.length * step) / count));
    const revealed = criteria.slice(0, take);
    snapshots.push({
      ...grade,
      criteria: revealed,
      total: Math.round(revealed.reduce((sum, item) => sum + Number(item.score ?? 0), 0) * 10) / 10,
    });
  }
  return snapshots;
}

/** NDJSON frames: one meta line, one delta per snapshot, then a rich done line. */
export function gradingFrames(grade, options = {}) {
  const at = Number(options.at ?? Date.now());
  const rubricHash = String(options.rubricHash ?? '');
  const criteria = Array.isArray(grade?.criteria) ? grade.criteria : [];
  const ids = criteria.map(item => item.id);
  const lines = [JSON.stringify({ type: 'meta', v: 1, rubricHash, ids, at })];
  let previous = null;
  for (const snapshot of progressiveGrades(grade, options.steps ?? 4)) {
    const next = encodeSparseGrade(snapshot);
    lines.push(JSON.stringify({ type: 'update', delta: deltaBetween(previous, next), at }));
    previous = next;
  }
  // The final frame carries only the fields that never streamed: the sparse
  // rubric itself is already reconstructed from the deltas, so resending it
  // would double the rationales and halve the compression win.
  lines.push(JSON.stringify({
    type: 'done',
    total: Number(grade?.total ?? 0),
    maxTotal: Number(grade?.maxTotal ?? 0),
    criteria: criteria.length,
    strengths: Array.isArray(grade?.strengths) ? grade.strengths : [],
    improvements: Array.isArray(grade?.improvements) ? grade.improvements : [],
    fallacyFlags: Array.isArray(grade?.fallacyFlags) ? grade.fallacyFlags : [],
    at,
  }));
  return lines;
}

/** Byte cost of a frame list, used by the compression tests and the UI. */
export function framesBytes(frames) {
  return frames.reduce((sum, frame) => sum + encoder.encode(frame).length + 1, 0);
}

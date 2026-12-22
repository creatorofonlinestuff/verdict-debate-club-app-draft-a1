// Hybrid Logical Clocks, ballot CRDTs and a 16-ary Merkle sync tree.
//
// Multiple judges on flaky tournament Wi-Fi can submit the same round from
// different devices. Wall clocks disagree, packets duplicate and arrive out of
// order, so the queue state is a join-semilattice rather than a mutable row:
//
//   HLC            (wall, counter, node) with a strict total order. The wall
//                  component never goes backwards - a backward jump advances
//                  only the counter - and a forward jump is capped at
//                  maxDriftMs so one broken phone cannot drag the room into
//                  the future.
//   PN-Counter     per-node positive and negative counts; merge is max per
//                  node, so it is commutative, associative and idempotent.
//   LWW register   last-writer-wins ordered by HLC (node id breaks exact ties).
//   Ballot CRDT    speaker points, rubric, clash weights and submission status
//                  as LWW registers, POI count as a PN-counter.
//   Merkle tree    16-ary buckets keyed by the first four hex digits of
//                  SHA-256(key); peers descend only into subtrees whose hashes
//                  differ, exchanging O(log_16 N) frames instead of the queue.

import { sha256Hex } from './sha256';

// ---- Hybrid logical clock --------------------------------------------------

export type Hlc = { wall: number; counter: number; node: string };

/** Total order: wall, then counter, then node id. */
export function hlcCompare(left: Hlc, right: Hlc): number {
  return left.wall - right.wall || left.counter - right.counter || left.node.localeCompare(right.node);
}

export function hlcToString(clock: Hlc): string {
  return `${clock.wall.toString(16).padStart(12, '0')}:${clock.counter.toString(16).padStart(4, '0')}:${clock.node}`;
}

export function hlcFromString(value: string): Hlc | null {
  const match = String(value ?? '').match(/^([0-9a-f]{12}):([0-9a-f]{4}):(.+)$/);
  if (!match) return null;
  return { wall: Number.parseInt(match[1], 16), counter: Number.parseInt(match[2], 16), node: match[3] };
}

/**
 * Local HLC event. Backward wall jumps keep the logical time; forward jumps
 * beyond maxDriftMs are clamped and reported (driftRejected).
 */
export function hlcTick(previous: Hlc, wallNow: number, node: string = previous.node, maxDriftMs = 60_000): { clock: Hlc; driftRejected: boolean } {
  let rejected = false;
  let wall = Number.isFinite(wallNow) ? wallNow : previous.wall;
  if (wall < previous.wall) wall = previous.wall;
  if (wall - previous.wall > maxDriftMs) {
    wall = previous.wall + maxDriftMs;
    rejected = true;
  }
  const counter = wall === previous.wall ? previous.counter + 1 : 0;
  return { clock: { wall, counter, node }, driftRejected: rejected };
}

/** Merge a remote HLC on receive. */
export function hlcReceive(local: Hlc, remote: Hlc, wallNow: number, maxDriftMs = 60_000): { clock: Hlc; driftRejected: boolean } {
  let rejected = false;
  let wall = Math.max(local.wall, remote.wall, Number.isFinite(wallNow) ? wallNow : local.wall);
  if (wall - Math.max(local.wall, remote.wall) > maxDriftMs) {
    wall = Math.max(local.wall, remote.wall) + maxDriftMs;
    rejected = true;
  }
  let counter: number;
  if (wall === local.wall && wall === remote.wall) counter = Math.max(local.counter, remote.counter) + 1;
  else if (wall === local.wall) counter = local.counter + 1;
  else if (wall === remote.wall) counter = remote.counter + 1;
  else counter = 0;
  return { clock: { wall, counter, node: local.node }, driftRejected: rejected };
}

// ---- PN counter ------------------------------------------------------------

export type PnCounter = { pos: Record<string, number>; neg: Record<string, number> };

export function pnCounter(pos: Record<string, number> = {}, neg: Record<string, number> = {}): PnCounter {
  return { pos: { ...pos }, neg: { ...neg } };
}

export function pnIncrement(counter: PnCounter, node: string, delta: number): PnCounter {
  const pos = { ...counter.pos };
  const neg = { ...counter.neg };
  if (delta >= 0) pos[node] = (pos[node] ?? 0) + delta;
  else neg[node] = (neg[node] ?? 0) - delta;
  return { pos, neg };
}

export function pnValue(counter: PnCounter): number {
  const sum = (record: Record<string, number>): number => Object.values(record).reduce((total, value) => total + value, 0);
  return sum(counter.pos) - sum(counter.neg);
}

export function pnMerge(left: PnCounter, right: PnCounter): PnCounter {
  const mergeRecord = (first: Record<string, number>, second: Record<string, number>): Record<string, number> => {
    const result: Record<string, number> = { ...first };
    for (const [node, value] of Object.entries(second)) result[node] = Math.max(result[node] ?? 0, value);
    return result;
  };
  return { pos: mergeRecord(left.pos, right.pos), neg: mergeRecord(left.neg, right.neg) };
}

// ---- LWW register ----------------------------------------------------------

export type LwwRegister<T> = { value: T; clock: Hlc };

export function lwwSet<T>(value: T, clock: Hlc): LwwRegister<T> {
  return { value, clock };
}

/** Higher HLC wins; an exact tie returns the left operand (deterministic). */
export function lwwMerge<T>(left: LwwRegister<T>, right: LwwRegister<T>): LwwRegister<T> {
  return hlcCompare(right.clock, left.clock) > 0 ? right : left;
}

// ---- Ballot CRDT -----------------------------------------------------------

export type BallotCrdtState = {
  schema: 1;
  id: string;
  roundId: string;
  judgeAlias: string;
  speakerPoints: Record<string, LwwRegister<number>>;
  rubric: Record<string, LwwRegister<number>>;
  poiCount: PnCounter;
  clashWeights: Record<string, LwwRegister<number>>;
  submitted: LwwRegister<boolean>;
  commitment: LwwRegister<string | null>;
};

export type BallotCrdtInput = {
  id: string;
  roundId: string;
  judgeAlias: string;
  clock: Hlc;
  speakerPoints?: Record<string, number>;
  rubric?: Record<string, number>;
  poiCount?: number;
  clashWeights?: Record<string, number>;
  submitted?: boolean;
  commitment?: string | null;
};

export function createBallotCrdt(input: BallotCrdtInput): BallotCrdtState {
  const clock = input.clock;
  return {
    schema: 1,
    id: String(input.id),
    roundId: String(input.roundId),
    judgeAlias: String(input.judgeAlias),
    speakerPoints: Object.fromEntries(Object.entries(input.speakerPoints ?? {}).map(([key, value]) => [key, lwwSet(value, clock)])),
    rubric: Object.fromEntries(Object.entries(input.rubric ?? {}).map(([key, value]) => [key, lwwSet(value, clock)])),
    poiCount: pnCounter({ [clock.node]: Math.max(0, input.poiCount ?? 0) }),
    clashWeights: Object.fromEntries(Object.entries(input.clashWeights ?? {}).map(([key, value]) => [key, lwwSet(value, clock)])),
    submitted: lwwSet(Boolean(input.submitted), clock),
    commitment: lwwSet(input.commitment ?? null, clock),
  };
}

function mergeRegisters<T>(left: Record<string, LwwRegister<T>>, right: Record<string, LwwRegister<T>>): Record<string, LwwRegister<T>> {
  const result: Record<string, LwwRegister<T>> = { ...left };
  for (const [key, value] of Object.entries(right)) result[key] = result[key] ? lwwMerge(result[key], value) : value;
  return result;
}

/** Join of two ballot states. Throws only on a schema/identity mismatch. */
export function mergeBallotCrdt(left: BallotCrdtState, right: BallotCrdtState): BallotCrdtState {
  if (left.schema !== right.schema || left.id !== right.id || left.roundId !== right.roundId || left.judgeAlias !== right.judgeAlias) {
    throw new Error('Incompatible ballot CRDT schema: refusing to merge different ballots.');
  }
  return {
    schema: 1,
    id: left.id,
    roundId: left.roundId,
    judgeAlias: left.judgeAlias,
    speakerPoints: mergeRegisters(left.speakerPoints, right.speakerPoints),
    rubric: mergeRegisters(left.rubric, right.rubric),
    poiCount: pnMerge(left.poiCount, right.poiCount),
    clashWeights: mergeRegisters(left.clashWeights, right.clashWeights),
    submitted: lwwMerge(left.submitted, right.submitted),
    commitment: lwwMerge(left.commitment, right.commitment),
  };
}

function canonicalRegisters<T>(record: Record<string, LwwRegister<T>>): [string, T, string][] {
  return Object.entries(record)
    .map(([key, register]) => [key, register.value, hlcToString(register.clock)] as [string, T, string])
    .sort((left, right) => left[0].localeCompare(right[0]));
}

/** Deterministic digest of the whole ballot state. */
export function ballotCrdtDigest(state: BallotCrdtState): string {
  const canonical = JSON.stringify({
    schema: state.schema,
    id: state.id,
    roundId: state.roundId,
    judgeAlias: state.judgeAlias,
    speakerPoints: canonicalRegisters(state.speakerPoints),
    rubric: canonicalRegisters(state.rubric),
    poiCount: { pos: Object.entries(state.poiCount.pos).sort(), neg: Object.entries(state.poiCount.neg).sort() },
    clashWeights: canonicalRegisters(state.clashWeights),
    submitted: [state.submitted.value, hlcToString(state.submitted.clock)],
    commitment: [state.commitment.value, hlcToString(state.commitment.clock)],
  });
  return sha256Hex(canonical);
}

// ---- 16-ary Merkle sync tree ----------------------------------------------

export type MerkleEntry = { key: string; value: string };
export type MerkleDiffReason = 'missing-local' | 'missing-remote' | 'changed';
export type MerkleDiffFrame = { prefix: string; reason: MerkleDiffReason; keys: string[] };

type MerkleNode = { prefix: string; hash: string; children: Map<string, MerkleNode> | null; entries: MerkleEntry[] | null };

const MERKLE_DEPTH = 4; // 16^4 = 65 536 buckets

/** 32-bit FNV-1a as 8 hex digits, used for cheap bucket routing. */
export function fnv1a(text: string): string {
  let hash = 0x811c9dc5;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, '0');
}

function bucketPath(key: string): string {
  // SHA-256 for a uniform, adversary-resistant routing; FNV is exposed for
  // callers that need a cheap non-cryptographic bucket label.
  return sha256Hex(key).slice(0, MERKLE_DEPTH);
}

function leafHash(prefix: string, entries: MerkleEntry[]): string {
  const body = [...entries].sort((left, right) => left.key.localeCompare(right.key)).map(entry => `${entry.key}=${entry.value}`).join('|');
  return sha256Hex(`B:${prefix}:${body}`);
}

function internalHash(prefix: string, children: Map<string, MerkleNode>): string {
  const body = [...children.entries()].sort(([left], [right]) => left.localeCompare(right)).map(([digit, child]) => `${digit}${child.hash}`).join('|');
  return sha256Hex(`N:${prefix}:${body}`);
}

function buildLevel(entries: MerkleEntry[], prefix: string, depth: number): MerkleNode {
  if (depth === MERKLE_DEPTH) return { prefix, hash: leafHash(prefix, entries), children: null, entries: [...entries].sort((left, right) => left.key.localeCompare(right.key)) };
  const groups = new Map<string, MerkleEntry[]>();
  for (const entry of entries) {
    const digit = bucketPath(entry.key)[depth];
    groups.set(digit, [...(groups.get(digit) ?? []), entry]);
  }
  const children = new Map<string, MerkleNode>();
  for (const [digit, group] of groups) children.set(digit, buildLevel(group, prefix + digit, depth + 1));
  return { prefix, hash: internalHash(prefix, children), children, entries: null };
}

function dedupe(entries: MerkleEntry[]): MerkleEntry[] {
  const map = new Map<string, MerkleEntry>();
  for (const entry of Array.isArray(entries) ? entries : []) {
    if (!entry || !String(entry.key ?? '').trim()) continue;
    map.set(String(entry.key), { key: String(entry.key), value: String(entry.value ?? '') });
  }
  return [...map.values()];
}

/** Full Merkle tree over ballot entries. */
export function merkleTree(entries: MerkleEntry[]): MerkleNode {
  return buildLevel(dedupe(entries), '', 0);
}

export function merkleRoot(entries: MerkleEntry[]): string {
  return merkleTree(entries).hash;
}

function collectKeys(node: MerkleNode): string[] {
  if (node.entries) return node.entries.map(entry => entry.key);
  return [...(node.children?.values() ?? [])].flatMap(collectKeys);
}

function walkDiff(prefix: string, left: MerkleNode | null, right: MerkleNode | null, out: MerkleDiffFrame[]): void {
  if (left?.hash === right?.hash) return;
  if (!left) { out.push({ prefix, reason: 'missing-local', keys: collectKeys(right as MerkleNode) }); return; }
  if (!right) { out.push({ prefix, reason: 'missing-remote', keys: collectKeys(left) }); return; }
  if (left.entries && right.entries) {
    const leftMap = new Map(left.entries.map(entry => [entry.key, entry.value]));
    const rightMap = new Map(right.entries.map(entry => [entry.key, entry.value]));
    const missingLocal = [...rightMap.keys()].filter(key => !leftMap.has(key));
    const missingRemote = [...leftMap.keys()].filter(key => !rightMap.has(key));
    const changed = [...leftMap.keys()].filter(key => rightMap.has(key) && leftMap.get(key) !== rightMap.get(key));
    if (missingLocal.length) out.push({ prefix, reason: 'missing-local', keys: missingLocal.sort() });
    if (missingRemote.length) out.push({ prefix, reason: 'missing-remote', keys: missingRemote.sort() });
    if (changed.length) out.push({ prefix, reason: 'changed', keys: changed.sort() });
    return;
  }
  const digits = new Set([...left.children?.keys() ?? [], ...right.children?.keys() ?? []]);
  for (const digit of [...digits].sort()) walkDiff(prefix + digit, left.children?.get(digit) ?? null, right.children?.get(digit) ?? null, out);
}

/**
 * Diverging frames between two peers. Equal subtrees are pruned, so a single
 * changed ballot costs depth x fanout comparisons, not the whole queue.
 */
export function merkleDiff(localEntries: MerkleEntry[], remoteEntries: MerkleEntry[]): MerkleDiffFrame[] {
  const frames: MerkleDiffFrame[] = [];
  walkDiff('', merkleTree(localEntries), merkleTree(remoteEntries), frames);
  return frames;
}

/** Convert a key -> digest record into Merkle entries. */
export function merkleEntries(record: Record<string, string>): MerkleEntry[] {
  return Object.entries(record).map(([key, value]) => ({ key, value })).sort((left, right) => left.key.localeCompare(right.key));
}

/** Keys that differ between two peers, from the diff frames alone. */
export function merkleDivergedKeys(localEntries: MerkleEntry[], remoteEntries: MerkleEntry[]): { local: string[]; remote: string[]; changed: string[] } {
  const frames = merkleDiff(localEntries, remoteEntries);
  return {
    local: frames.filter(frame => frame.reason === 'missing-remote').flatMap(frame => frame.keys),
    remote: frames.filter(frame => frame.reason === 'missing-local').flatMap(frame => frame.keys),
    changed: frames.filter(frame => frame.reason === 'changed').flatMap(frame => frame.keys),
  };
}

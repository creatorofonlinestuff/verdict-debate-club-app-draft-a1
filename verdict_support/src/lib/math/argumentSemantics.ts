// Formal Dung argumentation semantics over a bitmask + CSR representation.
//
// A framework AF = (A, R) is stored once as compressed sparse rows (outgoing
// attacks and their reverse), plus 32-bit adjacency masks while the framework
// fits in one machine word. Every solver then works on integers:
//
//   grounded   least fixed point of F(S) = { a | every attacker of a is
//              attacked by S } - computed without enumerating subsets.
//   admissible conflict-free S with S subset of F(S).
//   preferred  maximal admissible sets (credulous view).
//   complete   admissible S with F(S) = S.
//   stable     conflict-free S that attacks every argument outside S.
//   H-cat      gradual semantics v_i = w_i / (1 + sum_{j attacks i} v_j).
//
// Exact subset enumeration is capped: beyond the cap the solver returns the
// grounded extension with `exact: false` instead of freezing the caller.

import { normalizeFramework } from '../dung';

/** Arguments are addressed by one 32-bit mask bit. */
export const MAX_MASK_ARGUMENTS = 30;
/** Subset enumeration is 2^n: keep a pathological graph from freezing the UI. */
export const MAX_EXACT_ARGUMENTS = 18;

export type ArgumentFrameworkInput = { arguments?: unknown; attacks?: unknown };

/**
 * Wire form: node ids in index order, CSR rows for outgoing attacks (`r`/`a`)
 * and for attackers (`rr`/`ra`), and optional adjacency bitmasks (`m`/`am`).
 */
export type EncodedFramework = {
  v: 1;
  id: string[];
  r: number[];
  a: number[];
  rr: number[];
  ra: number[];
  m?: number[];
  am?: number[];
};

export type ExtensionResult = {
  extension: string[];
  mask: number;
  exact: boolean;
};

export type GroundedResult = ExtensionResult & { iterations: number; converged: boolean };

export type HCategorizerResult = {
  values: Record<string, number>;
  iterations: number;
  converged: boolean;
  maxDelta: number;
};

export type SemanticsSummary = {
  arguments: number;
  attacks: number;
  grounded: string[];
  preferred: number;
  complete: number;
  stable: number;
  admissible: number;
  exact: boolean;
  hcategorizerTop: string[];
};

const oneBit = (index: number): number => (1 << index) >>> 0;

/** Index of the lowest set bit (0-based). */
export function lowestBitIndex(mask: number): number {
  return 31 - Math.clz32(mask & -mask);
}

/** Count of set bits in a 32-bit mask. */
export function bitCount(mask: number): number {
  let value = mask >>> 0;
  value -= (value >>> 1) & 0x55555555;
  value = (value & 0x33333333) + ((value >>> 2) & 0x33333333);
  return (((value + (value >>> 4)) & 0x0f0f0f0f) * 0x01010101) >>> 24;
}

/** Encode a framework into CSR rows plus adjacency masks (when n <= 30). */
export function encodeFramework(input: ArgumentFrameworkInput): EncodedFramework {
  const framework = normalizeFramework(input);
  const count = framework.arguments.length;
  const position = new Map(framework.arguments.map((argument, index) => [argument, index]));
  const out: number[][] = framework.arguments.map(() => []);
  const incoming: number[][] = framework.arguments.map(() => []);
  for (const [from, to] of framework.attacks) {
    const source = position.get(from);
    const target = position.get(to);
    if (source === undefined || target === undefined) continue;
    out[source].push(target);
    incoming[target].push(source);
  }
  const offsets: number[] = [0];
  const columns: number[] = [];
  const reverseOffsets: number[] = [0];
  const reverseColumns: number[] = [];
  for (let index = 0; index < count; index += 1) {
    out[index].sort((left, right) => left - right);
    incoming[index].sort((left, right) => left - right);
    columns.push(...out[index]);
    reverseColumns.push(...incoming[index]);
    offsets.push(columns.length);
    reverseOffsets.push(reverseColumns.length);
  }
  const encoded: EncodedFramework = { v: 1, id: framework.arguments, r: offsets, a: columns, rr: reverseOffsets, ra: reverseColumns };
  if (count <= MAX_MASK_ARGUMENTS) {
    const masks = new Array<number>(count).fill(0);
    const attackerMasks = new Array<number>(count).fill(0);
    for (let source = 0; source < count; source += 1) {
      for (let cursor = offsets[source]; cursor < offsets[source + 1]; cursor += 1) {
        masks[source] = (masks[source] | oneBit(columns[cursor])) >>> 0;
        attackerMasks[columns[cursor]] = (attackerMasks[columns[cursor]] | oneBit(source)) >>> 0;
      }
    }
    encoded.m = masks;
    encoded.am = attackerMasks;
  }
  return encoded;
}

/** Expand the CSR rows back into names and attack pairs. */
export function decodeFramework(encoded: EncodedFramework): { arguments: string[]; attacks: [string, string][] } {
  const attacks: [string, string][] = [];
  for (let source = 0; source < encoded.id.length; source += 1) {
    for (let cursor = encoded.r[source]; cursor < encoded.r[source + 1]; cursor += 1) {
      attacks.push([encoded.id[source], encoded.id[encoded.a[cursor]]]);
    }
  }
  return { arguments: [...encoded.id], attacks };
}

export const fullMask = (count: number): number => count >= 32 ? 0xffffffff : ((1 << count) - 1) >>> 0;

/** Arguments attacked by at least one member of `setMask`. */
export function attackedMask(encoded: EncodedFramework, setMask: number): number {
  if (!encoded.m) throw new Error('Mask operations need a framework with at most 30 arguments.');
  let attacked = 0;
  let remaining = setMask >>> 0;
  while (remaining) {
    const bit = remaining & -remaining;
    attacked = (attacked | encoded.m[lowestBitIndex(bit)]) >>> 0;
    remaining = (remaining ^ bit) >>> 0;
  }
  return attacked;
}

/** Attackers of one argument index. */
export function attackersOf(encoded: EncodedFramework, index: number): number[] {
  const attackers: number[] = [];
  for (let cursor = encoded.rr[index]; cursor < encoded.rr[index + 1]; cursor += 1) attackers.push(encoded.ra[cursor]);
  return attackers;
}

export function isConflictFreeMask(encoded: EncodedFramework, setMask: number): boolean {
  if (!encoded.m) throw new Error('Conflict checking needs a framework with at most 30 arguments.');
  let remaining = setMask >>> 0;
  while (remaining) {
    const bit = remaining & -remaining;
    if (encoded.m[lowestBitIndex(bit)] & setMask) return false;
    remaining = (remaining ^ bit) >>> 0;
  }
  return true;
}

/** Characteristic function F(S): the arguments defended by S. */
export function characteristicFunction(encoded: EncodedFramework, setMask: number): number {
  if (!encoded.am) throw new Error('The characteristic function needs a framework with at most 30 arguments.');
  const attacked = attackedMask(encoded, setMask);
  let defended = 0;
  for (let index = 0; index < encoded.id.length; index += 1) {
    if ((encoded.am[index] & ~attacked) === 0) defended = (defended | oneBit(index)) >>> 0;
  }
  return defended;
}

/** Least fixed point of F: the unique sceptical (grounded) extension. */
export function groundedExtension(encoded: EncodedFramework): GroundedResult {
  if (encoded.am) {
    let current = 0;
    let iterations = 0;
    let converged = false;
    while (iterations <= encoded.id.length + 2) {
      const next = characteristicFunction(encoded, current);
      iterations += 1;
      if (next === current) { converged = true; break; }
      current = next;
    }
    const extension = encoded.id.filter((_, index) => current & oneBit(index));
    return { extension, mask: current, exact: true, iterations, converged };
  }
  // Wider frameworks: the same fixed point with sets over the CSR attackers.
  const inExtension = new Set<number>();
  let iterations = 0;
  let changed = true;
  while (changed && iterations <= encoded.id.length + 2) {
    changed = false;
    iterations += 1;
    const attacked = new Set<number>();
    for (const source of inExtension) for (let cursor = encoded.r[source]; cursor < encoded.r[source + 1]; cursor += 1) attacked.add(encoded.a[cursor]);
    for (let index = 0; index < encoded.id.length; index += 1) {
      if (inExtension.has(index)) continue;
      let defended = true;
      for (let cursor = encoded.rr[index]; cursor < encoded.rr[index + 1] && defended; cursor += 1) {
        if (!attacked.has(encoded.ra[cursor])) defended = false;
      }
      if (defended && !attacked.has(index)) { inExtension.add(index); changed = true; }
    }
  }
  return { extension: [...inExtension].sort((left, right) => left - right).map(index => encoded.id[index]), mask: 0, exact: false, iterations, converged: !changed };
}

export type MaskSetResult = { masks: number[]; exact: boolean };

/** Every admissible set as a bitmask (exact up to MAX_EXACT_ARGUMENTS). */
export function admissibleSetMasks(encoded: EncodedFramework): MaskSetResult {
  const count = encoded.id.length;
  if (!encoded.m || !encoded.am || count > MAX_EXACT_ARGUMENTS) {
    return { masks: encoded.m ? [groundedExtension(encoded).mask] : [0], exact: false };
  }
  const masks: number[] = [];
  const total = 1 << count;
  for (let candidate = 0; candidate < total; candidate += 1) {
    const mask = candidate >>> 0;
    if (!isConflictFreeMask(encoded, mask)) continue;
    const defended = characteristicFunction(encoded, mask);
    if ((mask & ~defended) === 0) masks.push(mask);
  }
  return { masks, exact: true };
}

/** Maximal admissible sets (preferred extensions). */
export function preferredExtensionMasks(encoded: EncodedFramework): MaskSetResult {
  const { masks, exact } = admissibleSetMasks(encoded);
  if (!exact) return { masks, exact };
  const maximal: number[] = [];
  for (const mask of [...masks].sort((left, right) => bitCount(right) - bitCount(left) || left - right)) {
    if (!maximal.some(other => (other & mask) === mask)) maximal.push(mask);
  }
  return { masks: maximal, exact: true };
}

/** Complete extensions: admissible sets closed under F (F(S) = S). */
export function completeExtensionMasks(encoded: EncodedFramework): MaskSetResult {
  const { masks, exact } = admissibleSetMasks(encoded);
  if (!exact) return { masks, exact };
  return { masks: masks.filter(mask => characteristicFunction(encoded, mask) === mask), exact: true };
}

/** Stable extensions: conflict-free sets that attack everything outside them. */
export function stableExtensionMasks(encoded: EncodedFramework): MaskSetResult {
  const count = encoded.id.length;
  if (!encoded.m || count > MAX_EXACT_ARGUMENTS) return { masks: [], exact: false };
  const all = fullMask(count);
  const masks: number[] = [];
  const total = 1 << count;
  for (let candidate = 0; candidate < total; candidate += 1) {
    const mask = candidate >>> 0;
    if (!isConflictFreeMask(encoded, mask)) continue;
    if (((mask | attackedMask(encoded, mask)) >>> 0) === all) masks.push(mask);
  }
  return { masks, exact: true };
}

/** Map extension masks back to argument names. */
export function extensionArguments(encoded: EncodedFramework, masks: number[]): string[][] {
  return masks.map(mask => encoded.id.filter((_, index) => mask & oneBit(index)));
}

/**
 * Gradual H-categorizer semantics. Each argument starts at weight 1 and its
 * value is divided by one plus the values of everything attacking it. Values
 * are bounded in (0, weight] and an added attack can only lower a target.
 */
export function hCategorizer(
  encoded: EncodedFramework,
  options: { weights?: Record<string, number>; epsilon?: number; maxIterations?: number } = {},
): HCategorizerResult {
  const count = encoded.id.length;
  const epsilon = Math.max(1e-12, options.epsilon ?? 1e-9);
  const maxIterations = Math.max(1, Math.min(10_000, options.maxIterations ?? 500));
  const weights = encoded.id.map(id => Math.max(1e-6, Number(options.weights?.[id] ?? 1)));
  let values = new Float64Array(count).fill(1);
  let iterations = 0;
  let maxDelta = 0;
  for (; iterations < maxIterations; iterations += 1) {
    const next = new Float64Array(count);
    maxDelta = 0;
    for (let index = 0; index < count; index += 1) {
      let attackSum = 0;
      for (let cursor = encoded.rr[index]; cursor < encoded.rr[index + 1]; cursor += 1) attackSum += values[encoded.ra[cursor]];
      next[index] = weights[index] / (1 + attackSum);
      maxDelta = Math.max(maxDelta, Math.abs(next[index] - values[index]));
    }
    values = next;
    if (maxDelta < epsilon) { iterations += 1; break; }
  }
  const result: Record<string, number> = {};
  encoded.id.forEach((id, index) => { result[id] = Math.round(values[index] * 1e6) / 1e6; });
  return { values: result, iterations, converged: maxDelta < epsilon, maxDelta };
}

/** Arguments ordered by H-categorizer strength (strongest first). */
export function argumentStrengthRanking(encoded: EncodedFramework, values: Record<string, number>): Array<{ argument: string; strength: number }> {
  return encoded.id
    .map(argument => ({ argument, strength: Math.round((values[argument] ?? 0) * 1e6) / 1e6 }))
    .sort((left, right) => right.strength - left.strength || left.argument.localeCompare(right.argument));
}

/** Everything the arena needs in one call. */
export function summarizeSemantics(encoded: EncodedFramework): SemanticsSummary {
  const grounded = groundedExtension(encoded);
  const preferred = preferredExtensionMasks(encoded);
  const complete = completeExtensionMasks(encoded);
  const stable = stableExtensionMasks(encoded);
  const admissible = admissibleSetMasks(encoded);
  const hcat = hCategorizer(encoded);
  return {
    arguments: encoded.id.length,
    attacks: encoded.a.length,
    grounded: grounded.extension,
    preferred: preferred.masks.length,
    complete: complete.masks.length,
    stable: stable.masks.length,
    admissible: admissible.masks.length,
    exact: preferred.exact,
    hcategorizerTop: argumentStrengthRanking(encoded, hcat.values).slice(0, 3).map(row => row.argument),
  };
}

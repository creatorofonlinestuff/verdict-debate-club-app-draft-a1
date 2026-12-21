// Minimum-weight Swiss pairing for debate tournaments.
//
// The field is a general graph: debaters are vertices, every legal pairing is
// an edge, and the edge cost mixes bracket points, Proposition/Opposition
// history, repeat matchups and the bye. Odd fields gain one dummy vertex so
// the problem stays a perfect matching.
//
// Solver strategy:
//   * Small brackets (the usual score group) are solved exactly with a
//     memoised branch-and-bound over bitmasks - the true minimum-weight
//     perfect matching.
//   * Larger fields seed a greedy weighted matching, complete it with
//     Edmonds' blossom maximum matching (so a perfect pairing is found
//     whenever one exists), then improve the total cost with 2-opt exchanges
//     until no pair swap helps.
// The result reports which path ran and whether it is provably optimal, so a
// club organiser is never told a heuristic pairing is exact.

export type SwissEntrant = {
  id: string;
  /** Bracket points / wins carried into this round. */
  points?: number;
  speakerPoints?: number;
  /** Rounds spent on each side, used to balance the next assignment. */
  propCount?: number;
  oppCount?: number;
  /** Ids already faced; repeat matchups are penalised or forbidden. */
  pastOpponents?: string[];
  hadBye?: boolean;
};

export type SwissPair = { prop: string; opp: string; cost: number };

export type SwissPairingResult = {
  pairs: SwissPair[];
  bye: string | null;
  /** Entrants left out only when a conflict-free perfect pairing is impossible. */
  unpaired: string[];
  totalCost: number;
  /** True only when the exact solver proved the minimum. */
  optimal: boolean;
  method: 'exact' | 'blossom-2opt' | 'greedy';
  warnings: string[];
};

export type SwissOptions = {
  /** Cost per point of bracket gap (keeps equal records together). */
  bracketWeight?: number;
  /** Soft cost of a repeat matchup. */
  rematchPenalty?: number;
  /** Cost per unit of side-history imbalance. */
  sideWeight?: number;
  /** Base cost of sitting out; earlier byes are penalised further. */
  byeWeight?: number;
  /** Fields up to this size are solved exactly. */
  exactLimit?: number;
  /** Branch-and-bound state budget before falling back to blossom+2-opt. */
  maxSearchNodes?: number;
  /** Treat repeat matchups as forbidden while a repeat-free pairing exists. */
  avoidRematches?: boolean;
  /** Hard conflict-of-interest edges (friends, teammates, same-club cliques). */
  conflicts?: [string, string][];
};

const DEFAULTS: Required<SwissOptions> = {
  bracketWeight: 12,
  rematchPenalty: 400,
  sideWeight: 6,
  byeWeight: 60,
  exactLimit: 20,
  maxSearchNodes: 2_000_000,
  avoidRematches: true,
  conflicts: [],
};

const round = (value: number, places = 6): number => Math.round(value * 10 ** places) / 10 ** places;

export function pointsOf(entrant: SwissEntrant): number {
  const value = Number(entrant.points);
  return Number.isFinite(value) ? value : 0;
}

/** prop-minus-opp balance: positive means too many Proposition rounds. */
export function sideBalance(entrant: SwissEntrant): number {
  return (Number(entrant.propCount) || 0) - (Number(entrant.oppCount) || 0);
}

function metBefore(first: SwissEntrant, second: SwissEntrant): boolean {
  const past = Array.isArray(first.pastOpponents) ? first.pastOpponents : [];
  return past.includes(second.id);
}

/** Pick the side assignment that leaves both histories flattest. */
export function assignSides(first: SwissEntrant, second: SwissEntrant, sideWeight: number): { prop: string; opp: string; sideCost: number } {
  const balanceFirst = sideBalance(first);
  const balanceSecond = sideBalance(second);
  const firstProp = Math.abs(balanceFirst + 1) + Math.abs(balanceSecond - 1);
  const secondProp = Math.abs(balanceFirst - 1) + Math.abs(balanceSecond + 1);
  let prop: string;
  let opp: string;
  if (firstProp < secondProp) {
    prop = first.id; opp = second.id;
  } else if (secondProp < firstProp) {
    prop = second.id; opp = first.id;
  } else {
    // Tie: give Proposition to whoever has had fewer Proposition rounds,
    // then fall back to id order for deterministic pairings.
    const preference = balanceFirst - balanceSecond;
    const firstGetsProp = preference < 0 || (preference === 0 && first.id <= second.id);
    prop = firstGetsProp ? first.id : second.id;
    opp = firstGetsProp ? second.id : first.id;
  }
  return { prop, opp, sideCost: sideWeight * Math.min(firstProp, secondProp) };
}

/**
 * Pair cost. `hardRematch` returns Infinity for a repeat so the exact solver
 * can prove whether a repeat-free pairing exists before softening.
 */
export function pairCost(first: SwissEntrant, second: SwissEntrant, options: SwissOptions = {}, hardRematch = false): number {
  const config = { ...DEFAULTS, ...options };
  if (first.id === second.id) return Infinity;
  const repeat = metBefore(first, second) || metBefore(second, first);
  if (repeat && hardRematch) return Infinity;
  const bracket = Math.abs(pointsOf(first) - pointsOf(second)) * config.bracketWeight;
  const rematch = repeat ? config.rematchPenalty : 0;
  const { sideCost } = assignSides(first, second, config.sideWeight);
  return round(bracket + rematch + sideCost, 6);
}

/** Cost of sitting this entrant out: weakest first, never twice if avoidable. */
export function byeCost(entrant: SwissEntrant, options: SwissOptions = {}): number {
  const config = { ...DEFAULTS, ...options };
  const previous = entrant.hadBye ? config.byeWeight * 4 : 0;
  return round(config.byeWeight + previous + pointsOf(entrant) * config.bracketWeight, 6);
}

// ---- Edmonds' blossom (maximum cardinality) --------------------------------
//
// O(n^3) general-graph matching: alternating trees are grown from exposed
// vertices, odd cycles are contracted into blossoms, and the tree is flipped
// along the augmenting path. Used to guarantee a perfect pairing whenever the
// legal edge set admits one.

type BlossomState = {
  size: number;
  adjacency: number[][];
  match: number[];
  parent: number[];
  base: number[];
  used: boolean[];
  blossom: boolean[];
  queue: number[];
};

function lowestBitIndex(mask: number): number {
  return 31 - Math.clz32(mask & -mask);
}

function createBlossom(size: number, adjacency: number[][], seeded?: number[]): BlossomState {
  return {
    size,
    adjacency,
    match: seeded ? [...seeded] : new Array<number>(size).fill(-1),
    parent: new Array<number>(size).fill(-1),
    base: Array.from({ length: size }, (_, index) => index),
    used: new Array<boolean>(size).fill(false),
    blossom: new Array<boolean>(size).fill(false),
    queue: [],
  };
}

function blossomLca(state: BlossomState, first: number, second: number): number {
  const seen = new Array<boolean>(state.size).fill(false);
  let a = first;
  for (;;) {
    a = state.base[a];
    seen[a] = true;
    if (state.match[a] === -1) break;
    a = state.parent[state.match[a]];
  }
  let b = second;
  for (;;) {
    b = state.base[b];
    if (seen[b]) return b;
    b = state.parent[state.match[b]];
  }
}

function markBlossomPath(state: BlossomState, vertex: number, blossomBase: number, child: number): void {
  let v = vertex;
  let next = child;
  while (state.base[v] !== blossomBase) {
    state.blossom[state.base[v]] = true;
    state.blossom[state.base[state.match[v]]] = true;
    state.parent[v] = next;
    next = state.match[v];
    v = state.parent[state.match[v]];
  }
}

function blossomFindPath(state: BlossomState, root: number): number {
  state.used.fill(false);
  state.parent.fill(-1);
  state.base = state.base.map((_, index) => index);
  state.queue = [root];
  state.used[root] = true;
  for (let head = 0; head < state.queue.length; head += 1) {
    const vertex = state.queue[head];
    for (const to of state.adjacency[vertex]) {
      if (state.base[vertex] === state.base[to] || state.match[vertex] === to) continue;
      if (to === root || (state.match[to] !== -1 && state.parent[state.match[to]] !== -1)) {
        const currentBase = blossomLca(state, vertex, to);
        state.blossom.fill(false);
        markBlossomPath(state, vertex, currentBase, to);
        markBlossomPath(state, to, currentBase, vertex);
        for (let index = 0; index < state.size; index += 1) {
          if (state.blossom[state.base[index]]) {
            state.base[index] = currentBase;
            if (!state.used[index]) {
              state.used[index] = true;
              state.queue.push(index);
            }
          }
        }
      } else if (state.parent[to] === -1) {
        state.parent[to] = vertex;
        if (state.match[to] === -1) return to;
        const partner = state.match[to];
        state.used[partner] = true;
        state.queue.push(partner);
      }
    }
  }
  return -1;
}

function blossomAugment(state: BlossomState, root: number): boolean {
  if (state.match[root] !== -1) return false;
  const endpoint = blossomFindPath(state, root);
  if (endpoint === -1) return false;
  let vertex = endpoint;
  while (vertex !== -1) {
    const parent = state.parent[vertex];
    const next = parent === -1 ? -1 : state.match[parent];
    state.match[vertex] = parent;
    if (parent !== -1) state.match[parent] = vertex;
    vertex = next;
  }
  return true;
}

/** Completes a (possibly seeded) matching to maximum cardinality. */
export function blossomComplete(size: number, adjacency: number[][], seeded?: number[]): number[] {
  const state = createBlossom(size, adjacency, seeded);
  for (let vertex = 0; vertex < size; vertex += 1) {
    if (state.match[vertex] === -1) blossomAugment(state, vertex);
  }
  return state.match;
}

// ---- Exact branch and bound ------------------------------------------------

class SearchBudgetExceeded extends Error {}

function exactPerfectMatching(
  size: number,
  cost: (first: number, second: number) => number,
  maxNodes: number,
): { pairs: [number, number][]; total: number } | null {
  const memo = new Map<number, number>();
  let nodes = 0;
  const solve = (mask: number): number => {
    if (mask === 0) return 0;
    const cached = memo.get(mask);
    if (cached !== undefined) return cached;
    nodes += 1;
    if (nodes > maxNodes) throw new SearchBudgetExceeded('search budget exceeded');
    const first = lowestBitIndex(mask);
    let rest = mask & ~(1 << first);
    let best = Infinity;
    while (rest) {
      const second = lowestBitIndex(rest);
      rest &= rest - 1;
      const edge = cost(first, second);
      if (!Number.isFinite(edge)) continue;
      const total = edge + solve(mask & ~(1 << first) & ~(1 << second));
      if (total < best) best = total;
    }
    memo.set(mask, best);
    return best;
  };
  let total: number;
  try {
    total = solve((1 << size) - 1);
  } catch (error) {
    if (error instanceof SearchBudgetExceeded) return null;
    throw error;
  }
  if (!Number.isFinite(total)) return null;
  const pairs: [number, number][] = [];
  let mask = (1 << size) - 1;
  while (mask) {
    const first = lowestBitIndex(mask);
    let rest = mask & ~(1 << first);
    const target = memo.get(mask);
    while (rest) {
      const second = lowestBitIndex(rest);
      rest &= rest - 1;
      const edge = cost(first, second);
      if (!Number.isFinite(edge)) continue;
      const remainder = mask & ~(1 << first) & ~(1 << second);
      const tail = remainder === 0 ? 0 : memo.get(remainder);
      if (tail !== undefined && Math.abs(edge + tail - (target ?? Infinity)) < 1e-9) {
        pairs.push([first, second]);
        mask = remainder;
        break;
      }
    }
  }
  return { pairs, total: round(total, 6) };
}

// ---- Weighted greedy + 2-opt ------------------------------------------------

function twoOpt(match: number[], size: number, cost: (first: number, second: number) => number, maxPasses = 40): void {
  for (let pass = 0; pass < maxPasses; pass += 1) {
    let improved = false;
    const edges: [number, number][] = [];
    for (let vertex = 0; vertex < size; vertex += 1) {
      const partner = match[vertex];
      if (partner > vertex) edges.push([vertex, partner]);
    }
    for (let a = 0; a < edges.length && !improved; a += 1) {
      for (let b = a + 1; b < edges.length; b += 1) {
        const [x1, y1] = edges[a];
        const [x2, y2] = edges[b];
        const current = cost(x1, y1) + cost(x2, y2);
        const swapA = cost(x1, x2) + cost(y1, y2);
        const swapB = cost(x1, y2) + cost(y1, x2);
        if (swapA < current - 1e-9 && Number.isFinite(swapA)) {
          match[x1] = x2; match[x2] = x1; match[y1] = y2; match[y2] = y1;
          improved = true;
          break;
        }
        if (swapB < current - 1e-9 && Number.isFinite(swapB)) {
          match[x1] = y2; match[y2] = x1; match[y1] = x2; match[x2] = y1;
          improved = true;
          break;
        }
      }
    }
    if (!improved) return;
  }
}

function weightedMatching(
  size: number,
  cost: (first: number, second: number) => number,
  hardRematch: (first: number, second: number) => boolean,
): { match: number[]; method: 'blossom-2opt' | 'greedy' } {
  const adjacency = Array.from({ length: size }, () => [] as number[]);
  const edges: { first: number; second: number; cost: number }[] = [];
  for (let first = 0; first < size; first += 1) {
    for (let second = first + 1; second < size; second += 1) {
      if (hardRematch(first, second)) continue;
      const edge = cost(first, second);
      if (!Number.isFinite(edge)) continue;
      adjacency[first].push(second);
      adjacency[second].push(first);
      edges.push({ first, second, cost: edge });
    }
  }
  edges.sort((left, right) => left.cost - right.cost || left.first - right.first || left.second - right.second);
  const greedy = new Array<number>(size).fill(-1);
  for (const edge of edges) {
    if (greedy[edge.first] === -1 && greedy[edge.second] === -1) {
      greedy[edge.first] = edge.second;
      greedy[edge.second] = edge.first;
    }
  }
  const completed = blossomComplete(size, adjacency, greedy);
  const unmatched = completed.filter(partner => partner === -1).length;
  if (unmatched === 0) {
    twoOpt(completed, size, cost);
    return { match: completed, method: 'blossom-2opt' };
  }
  return { match: greedy, method: 'greedy' };
}

// ---- Public engine ---------------------------------------------------------

/**
 * Pair a Swiss field. Entrants are de-duplicated by id; an odd field receives
 * one bye. Repeat matchups are made hard constraints first; if that makes a
 * perfect pairing impossible the engine softens them and says so in
 * `warnings` instead of leaving someone unpaired.
 */
export function swissPair(entrants: SwissEntrant[], options: SwissOptions = {}): SwissPairingResult {
  const config = { ...DEFAULTS, ...options };
  const seen = new Set<string>();
  const field = (Array.isArray(entrants) ? entrants : []).filter(entrant => {
    const id = String(entrant?.id ?? '').trim();
    if (!id || seen.has(id)) return false;
    seen.add(id);
    return true;
  }).map(entrant => ({ ...entrant, id: String(entrant.id).trim() }));
  if (field.length < 2) return { pairs: [], bye: field[0]?.id ?? null, unpaired: [], totalCost: 0, optimal: true, method: 'exact', warnings: [] };

  const warnings: string[] = [];
  const hasOdd = field.length % 2 === 1;
  const nodes: (SwissEntrant | null)[] = hasOdd ? [...field, null] : [...field];
  const size = nodes.length;
  const conflictKeys = new Set((Array.isArray(config.conflicts) ? config.conflicts : [])
    .map(([first, second]) => [String(first), String(second)].sort().join('~')));
  const isConflict = (first: number, second: number): boolean => {
    const a = nodes[first];
    const b = nodes[second];
    return Boolean(a && b && conflictKeys.has([a.id, b.id].sort().join('~')));
  };

  const buildCost = (hard: boolean) => (first: number, second: number): number => {
    const a = nodes[first];
    const b = nodes[second];
    if (!a && !b) return Infinity;
    if (!a || !b) return byeCost((a ?? b) as SwissEntrant, config);
    if (isConflict(first, second)) return Infinity;
    return pairCost(a, b, config, hard);
  };

  const attempt = (hard: boolean): { pairs: [number, number][]; total: number; optimal: boolean; method: SwissPairingResult['method'] } | null => {
    const cost = buildCost(hard);
    if (size <= config.exactLimit) {
      const exact = exactPerfectMatching(size, cost, config.maxSearchNodes);
      if (exact) return { pairs: exact.pairs, total: exact.total, optimal: true, method: 'exact' };
    }
    const hardRematch = (first: number, second: number) => Boolean(nodes[first] && nodes[second]) && (
      isConflict(first, second) || (hard && (
        metBefore(nodes[first] as SwissEntrant, nodes[second] as SwissEntrant) ||
        metBefore(nodes[second] as SwissEntrant, nodes[first] as SwissEntrant)
      ))
    );
    const weighted = weightedMatching(size, cost, hardRematch);
    if (weighted.match.some(partner => partner === -1)) return null;
    let total = 0;
    for (let vertex = 0; vertex < size; vertex += 1) {
      if (weighted.match[vertex] > vertex) total += cost(vertex, weighted.match[vertex]);
    }
    return { pairs: Array.from({ length: size }, (_, vertex) => vertex).filter(vertex => weighted.match[vertex] > vertex).map(vertex => [vertex, weighted.match[vertex]] as [number, number]), total: round(total, 6), optimal: false, method: weighted.method };
  };

  let solved = config.avoidRematches ? attempt(true) : null;
  if (!solved && config.avoidRematches) {
    const soft = attempt(false);
    if (soft) {
      warnings.push('Repeat matchups were unavoidable in this field; the closest rematches were chosen.');
      solved = soft;
    }
  }
  if (!solved) solved = attempt(false);
  let unpaired: string[] = [];
  if (!solved) {
    // No conflict-free perfect pairing exists. Keep the COI constraints hard:
    // take a maximum-cardinality conflict-free matching and report who sits out
    // rather than silently pairing a judge's friend with their friend.
    const adjacency = Array.from({ length: size }, () => [] as number[]);
    for (let first = 0; first < size; first += 1) {
      for (let second = first + 1; second < size; second += 1) {
        const a = nodes[first];
        const b = nodes[second];
        if (!isConflict(first, second) && (a || b)) {
          adjacency[first].push(second);
          adjacency[second].push(first);
        }
      }
    }
    const match = blossomComplete(size, adjacency);
    const cost = buildCost(false);
    let total = 0;
    const pairsFromFallback: [number, number][] = [];
    for (let vertex = 0; vertex < size; vertex += 1) {
      if (match[vertex] > vertex) {
        pairsFromFallback.push([vertex, match[vertex]]);
        total += cost(vertex, match[vertex]);
      }
    }
    unpaired = nodes.map((node, index) => node && match[index] === -1 ? node.id : '').filter(Boolean);
    warnings.push('No conflict-free perfect pairing exists for this field; some entrants could not be paired without a COI violation.');
    solved = { pairs: pairsFromFallback, total: round(total, 6), optimal: false, method: 'greedy' };
  }

  const pairs: SwissPair[] = [];
  let bye: string | null = null;
  for (const [first, second] of solved.pairs) {
    const a = nodes[first];
    const b = nodes[second];
    if (!a || !b) {
      bye = (a ?? b)?.id ?? null;
      continue;
    }
    const sides = assignSides(a, b, config.sideWeight);
    pairs.push({ prop: sides.prop, opp: sides.opp, cost: pairCost(a, b, config) });
  }
  pairs.sort((left, right) => {
    const leftKey = nodes.find(node => node?.id === left.prop)?.points ?? 0;
    const rightKey = nodes.find(node => node?.id === right.prop)?.points ?? 0;
    return rightKey - leftKey || left.prop.localeCompare(right.prop);
  });
  if (hasOdd && !bye) warnings.push('The bye could not be assigned.');
  if (!solved.optimal) warnings.push('Pairing is a strong local optimum, not a proven minimum (large field).');
  return {
    pairs,
    bye,
    unpaired,
    totalCost: solved.total,
    optimal: solved.optimal,
    method: solved.method,
    warnings,
  };
}

/** Exposed for tests and the UI: the exact solver's budgeted entry point. */
export function minimumWeightMatching(
  size: number,
  cost: (first: number, second: number) => number,
  maxNodes = DEFAULTS.maxSearchNodes,
): { pairs: [number, number][]; total: number } | null {
  if (size <= 0 || size % 2 !== 0 || size > 30) return null;
  return exactPerfectMatching(size, cost, maxNodes);
}

export const SWISS_DEFAULTS = DEFAULTS;

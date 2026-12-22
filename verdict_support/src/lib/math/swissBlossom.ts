// Minimum-weight maximum-cardinality Swiss / power pairing.
//
// A round is a perfect matching over the field: every entrant is a vertex and a
// legal pairing is an edge. The edge cost is the power-pairing objective
//
//   w1 |mu_u - mu_v|^2 + w2 rematch(u,v) + w3 sideImbalance(u,v) + w4 clubClash(u,v)
//   + w5 (1 - posteriorOverlap(u,v))   [the overlap term applies in BTD mode]
//
// The field is first cut into Swiss score brackets (equal bracket points, with
// an odd group merged into the next one - a standard float - so every bracket
// is even). Each bracket is then matched independently, which is what makes
// bracket order monotone by construction: a pair can never jump over another
// bracket. Small brackets are solved exactly by memoised bitmask
// branch-and-bound; larger ones seed a greedy matching, complete it with
// Edmonds' blossom maximum matching and improve it with 2-opt exchanges. The
// result says which path ran and whether it is provably optimal - a club
// organiser is never told a heuristic pairing is exact.
//
// Sides are chosen after the pairs exist: each pair is oriented to leave both
// histories flattest, then flips that reduce the worst |Prop - Opp| imbalance
// are applied. `sideBalanced` reports the invariant |Prop_u - Opp_u| <= 1 for
// every entrant, and a field whose histories make that impossible is flagged,
// never silently violated.

import { blossomComplete, minimumWeightMatching, type SwissOptions } from './swissPairing';

export type PowerEntrant = {
  id: string;
  /** TrueSkill mean; when absent, `points` supplies a monotone surrogate. */
  mu?: number;
  sigma?: number;
  points?: number;
  speakerPoints?: number;
  /** Rounds spent on each side, carried into this round. */
  propCount?: number;
  oppCount?: number;
  pastOpponents?: string[];
  /** School / club id; a same-club pairing is priced, not forbidden. */
  club?: string;
  hadBye?: boolean;
};

export type BtdPower = {
  /** Latent log-strength per entrant (from fitBradleyTerryDavidson). */
  strength: Record<string, number>;
  /** Pairwise posterior overlap in [0,1]; missing pairs default to 1. */
  overlap?: Record<string, Record<string, number>>;
};

export type PowerPairingOptions = {
  /** w1: weight of the squared skill gap. */
  skillWeight?: number;
  /** w2: weight of a repeat matchup. */
  rematchWeight?: number;
  /** w3: weight of the residual side imbalance. */
  sideWeight?: number;
  /** w4: weight of a same-club pairing. */
  clubWeight?: number;
  /** Base cost of the bye. */
  byeWeight?: number;
  /** Brackets up to this size are solved exactly. */
  exactLimit?: number;
  /** Branch-and-bound budget before falling back to blossom. */
  maxSearchNodes?: number;
  /** Make repeat matchups hard while a repeat-free pairing exists. */
  avoidRematches?: boolean;
  /** Hard conflict edges (friends, teammates, same-club cliques). */
  conflicts?: [string, string][];
  /** BTD power mode: theta replaces mu and low posterior overlap is priced. */
  btd?: BtdPower;
  /** Scale applied to BTD theta so it lives on the mu scale (default 10). */
  btdSkillScale?: number;
  /** w5: price of a low-overlap (uninformative) pairing (default 40). */
  btdOverlapWeight?: number;
};

export type PairCostTerms = { skill: number; rematch: number; side: number; club: number; overlap: number };

export type PowerPair = {
  prop: string;
  opp: string;
  cost: number;
  terms: PairCostTerms;
  /** Bracket index both entrants came from; -1 when the pair spans brackets. */
  bracket: number;
  /** Points gap inside the pair (0 for a same-group pair). */
  pointsGap: number;
};

export type BracketFloat = { entrant: string; from: number; to: number; direction: 'up' | 'down' };

export type ScoreBracket = { points: number; entrants: string[]; merged: boolean };

export type PowerPairingResult = {
  pairs: PowerPair[];
  bye: string | null;
  unpaired: string[];
  totalCost: number;
  optimal: boolean;
  method: 'exact' | 'blossom-2opt' | 'greedy' | 'fallback';
  brackets: ScoreBracket[];
  floats: BracketFloat[];
  rematches: number;
  clubClashes: number;
  maxSideImbalance: number;
  sideBalanced: boolean;
  bracketMonotone: boolean;
  warnings: string[];
};

export type MatchingResult = { pairs: [number, number][]; total: number; optimal: boolean; method: 'exact' | 'blossom-2opt' | 'greedy' };

type ResolvedOptions = Omit<Required<PowerPairingOptions>, 'btd' | 'conflicts'> & { btd?: BtdPower; conflicts: [string, string][] };

const DEFAULTS: ResolvedOptions = {
  skillWeight: 0.5,
  rematchWeight: 250,
  sideWeight: 8,
  clubWeight: 60,
  byeWeight: 60,
  exactLimit: 20,
  maxSearchNodes: 2_000_000,
  avoidRematches: true,
  conflicts: [],
  btdSkillScale: 10,
  btdOverlapWeight: 40,
};

export const POWER_PAIRING_DEFAULTS = DEFAULTS;

const round = (value: number, places = 6): number => Math.round(value * 10 ** places) / 10 ** places;

export function powerPoints(entrant: PowerEntrant): number {
  const value = Number(entrant.points);
  return Number.isFinite(value) ? value : 0;
}

/** Skill mean with a documented surrogate when the caller has no TrueSkill rating. */
export function powerMu(entrant: PowerEntrant): number {
  const mu = Number(entrant.mu);
  if (Number.isFinite(mu)) return mu;
  return 25 + 10 * powerPoints(entrant);
}

export function powerSideBalance(entrant: PowerEntrant): number {
  return (Number(entrant.propCount) || 0) - (Number(entrant.oppCount) || 0);
}

function metBefore(first: PowerEntrant, second: PowerEntrant): boolean {
  return (Array.isArray(first.pastOpponents) ? first.pastOpponents : []).includes(second.id);
}

function sameClub(first: PowerEntrant, second: PowerEntrant): boolean {
  const club = String(first.club ?? '').trim().toLowerCase();
  return club.length > 0 && club === String(second.club ?? '').trim().toLowerCase();
}

/** Side imbalance after the best orientation of a pair (sum of absolute balances). */
export function pairSideImbalance(first: PowerEntrant, second: PowerEntrant): number {
  const a = powerSideBalance(first);
  const b = powerSideBalance(second);
  const firstProp = Math.abs(a + 1) + Math.abs(b - 1);
  const secondProp = Math.abs(a - 1) + Math.abs(b + 1);
  return Math.min(firstProp, secondProp);
}

/**
 * The four-term power-pairing cost. `hardRematch` returns Infinity for a repeat
 * so the exact solver can prove whether a repeat-free pairing exists.
 */
export function powerPairCost(first: PowerEntrant, second: PowerEntrant, options: PowerPairingOptions = {}, hardRematch = false): { cost: number; terms: PairCostTerms } {
  const config = { ...DEFAULTS, ...options };
  const impossible: PairCostTerms = { skill: Infinity, rematch: Infinity, side: Infinity, club: Infinity, overlap: Infinity };
  if (!first || !second || first.id === second.id) return { cost: Infinity, terms: impossible };
  const repeat = metBefore(first, second) || metBefore(second, first);
  if (repeat && hardRematch) return { cost: Infinity, terms: impossible };
  // BTD power mode: theta (scaled) replaces mu, and low posterior overlap is
  // priced because a pairing between nearly-disjoint posteriors teaches the
  // model little about either entrant.
  const strength = (entrant: PowerEntrant): number => {
    const theta = config.btd?.strength?.[entrant.id];
    return Number.isFinite(theta) ? Number(theta) * config.btdSkillScale : powerMu(entrant);
  };
  const gap = strength(first) - strength(second);
  const overlapValue = config.btd
    ? config.btd.overlap?.[first.id]?.[second.id] ?? config.btd.overlap?.[second.id]?.[first.id] ?? 1
    : 1;
  const terms: PairCostTerms = {
    skill: config.skillWeight * gap * gap,
    rematch: repeat ? config.rematchWeight : 0,
    side: config.sideWeight * pairSideImbalance(first, second),
    club: sameClub(first, second) ? config.clubWeight : 0,
    overlap: config.btd ? config.btdOverlapWeight * (1 - Math.max(0, Math.min(1, overlapValue))) : 0,
  };
  return { cost: round(terms.skill + terms.rematch + terms.side + terms.club + terms.overlap, 6), terms };
}

/** Cost of sitting out: weakest first, never twice while an alternative exists. */
export function powerByeCost(entrant: PowerEntrant, options: PowerPairingOptions = {}): number {
  const config = { ...DEFAULTS, ...options };
  return round(config.byeWeight + (entrant.hadBye ? config.byeWeight * 4 : 0) + powerPoints(entrant) * config.rematchWeight * 0.01, 6);
}

/**
 * Speaker points to award a bye. The default is the field average, so a bye
 * neither inflates nor deflates the tab; `own` keeps the entrant's own average
 * when it is known. Both are rounded to two places like a printed tab.
 */
export function byeSpeakerPoints(field: PowerEntrant[], byeId: string, options: { mode?: 'field-average' | 'own' } = {}): number {
  const values = (Array.isArray(field) ? field : [])
    .map(entrant => Number(entrant.speakerPoints))
    .filter(value => Number.isFinite(value) && value > 0);
  const average = values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : 0;
  if ((options.mode ?? 'field-average') === 'own') {
    const own = Number(field.find(entrant => entrant.id === byeId)?.speakerPoints);
    return round(Number.isFinite(own) && own > 0 ? own : average, 2);
  }
  return round(average, 2);
}

/**
 * Cut a sorted field into even score brackets. A group with an odd head count
 * is merged into the next group, exactly like a Swiss float, so bracket order
 * can never invert.
 */
export function scoreBrackets(entrants: PowerEntrant[]): ScoreBracket[] {
  const sorted = [...entrants].sort((left, right) =>
    powerPoints(right) - powerPoints(left)
    || (Number(right.speakerPoints) || 0) - (Number(left.speakerPoints) || 0)
    || left.id.localeCompare(right.id));
  const groups: { points: number; entrants: PowerEntrant[] }[] = [];
  for (const entrant of sorted) {
    const points = powerPoints(entrant);
    const last = groups[groups.length - 1];
    if (last && last.points === points) last.entrants.push(entrant);
    else groups.push({ points, entrants: [entrant] });
  }
  const brackets: ScoreBracket[] = [];
  let pending: PowerEntrant[] = [];
  let pendingMerged = false;
  for (const group of groups) {
    pending = [...pending, ...group.entrants];
    if (pending.length % 2 === 0) {
      brackets.push({
        points: Math.max(...pending.map(powerPoints)),
        entrants: pending.map(entrant => entrant.id),
        merged: pendingMerged || new Set(pending.map(powerPoints)).size > 1,
      });
      pending = [];
      pendingMerged = false;
    } else {
      pendingMerged = true;
    }
  }
  if (pending.length) {
    brackets.push({ points: Math.max(...pending.map(powerPoints)), entrants: pending.map(entrant => entrant.id), merged: true });
  }
  return brackets;
}

// ---- Weighted matching -----------------------------------------------------

/**
 * Minimum-weight maximum-cardinality matching on a general graph.
 * Exact for small graphs, blossom + 2-opt above the exact limit.
 */
export function minWeightMaxMatching(
  size: number,
  cost: (first: number, second: number) => number,
  options: { exactLimit?: number; maxSearchNodes?: number } = {},
): MatchingResult | null {
  if (size <= 0) return { pairs: [], total: 0, optimal: true, method: 'exact' };
  const exactLimit = Math.max(2, Math.min(30, options.exactLimit ?? DEFAULTS.exactLimit));
  const maxSearchNodes = Math.max(1, options.maxSearchNodes ?? DEFAULTS.maxSearchNodes);
  if (size % 2 === 0 && size <= exactLimit) {
    const exact = minimumWeightMatching(size, cost, maxSearchNodes);
    if (exact) return { pairs: exact.pairs, total: exact.total, optimal: true, method: 'exact' };
  }
  // Build a sparse legal-edge graph and find a maximum matching first.
  const adjacency = Array.from({ length: size }, () => [] as number[]);
  const edges: { first: number; second: number; cost: number }[] = [];
  for (let first = 0; first < size; first += 1) {
    for (let second = first + 1; second < size; second += 1) {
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
  const perfect = completed.every(partner => partner !== -1);
  if (perfect) {
    twoOpt(completed, size, cost);
    let total = 0;
    for (let vertex = 0; vertex < size; vertex += 1) if (completed[vertex] > vertex) total += cost(vertex, completed[vertex]);
    return {
      pairs: Array.from({ length: size }, (_, vertex) => vertex).filter(vertex => completed[vertex] > vertex).map(vertex => [vertex, completed[vertex]] as [number, number]),
      total: round(total, 6),
      optimal: false,
      method: 'blossom-2opt',
    };
  }
  let total = 0;
  for (let vertex = 0; vertex < size; vertex += 1) if (greedy[vertex] > vertex) total += cost(vertex, greedy[vertex]);
  return {
    pairs: Array.from({ length: size }, (_, vertex) => vertex).filter(vertex => greedy[vertex] > vertex).map(vertex => [vertex, greedy[vertex]] as [number, number]),
    total: round(total, 6),
    optimal: false,
    method: 'greedy',
  };
}

function twoOpt(match: number[], size: number, cost: (first: number, second: number) => number, maxPasses = 40): void {
  for (let pass = 0; pass < maxPasses; pass += 1) {
    let improved = false;
    const edges: [number, number][] = [];
    for (let vertex = 0; vertex < size; vertex += 1) if (match[vertex] > vertex) edges.push([vertex, match[vertex]]);
    for (let left = 0; left < edges.length && !improved; left += 1) {
      for (let right = left + 1; right < edges.length; right += 1) {
        const [x1, y1] = edges[left];
        const [x2, y2] = edges[right];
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

// ---- Side orientation ------------------------------------------------------

export type OrientedPair = { prop: PowerEntrant; opp: PowerEntrant; propBalance: number; oppBalance: number };

/**
 * Orient every pair. Each pair starts with the flattest local choice, then a
 * flip pass minimises the worst |Prop - Opp| over the whole field (ties break
 * on the summed absolute imbalance and then on prop id, so the result is
 * deterministic).
 */
export function orientPairs(pairs: [PowerEntrant, PowerEntrant][]): OrientedPair[] {
  const oriented: OrientedPair[] = pairs.map(([first, second]) => {
    const firstBalance = powerSideBalance(first);
    const secondBalance = powerSideBalance(second);
    const firstProp = Math.abs(firstBalance + 1) + Math.abs(secondBalance - 1);
    const secondProp = Math.abs(firstBalance - 1) + Math.abs(secondBalance + 1);
    const firstGetsProp = firstProp < secondProp || (firstProp === secondProp && (firstBalance < secondBalance || (firstBalance === secondBalance && first.id <= second.id)));
    const prop = firstGetsProp ? first : second;
    const opp = firstGetsProp ? second : first;
    return { prop, opp, propBalance: powerSideBalance(prop) + 1, oppBalance: powerSideBalance(opp) - 1 };
  });
  const quality = (rows: OrientedPair[]): [number, number] => [
    Math.max(0, ...rows.map(row => Math.max(Math.abs(row.propBalance), Math.abs(row.oppBalance)))),
    rows.reduce((total, row) => total + Math.abs(row.propBalance) + Math.abs(row.oppBalance), 0),
  ];
  for (let pass = 0; pass < 50; pass += 1) {
    const [worst, sum] = quality(oriented);
    let improved = false;
    for (let index = 0; index < oriented.length; index += 1) {
      const row = oriented[index];
      const flipped: OrientedPair = {
        prop: row.opp,
        opp: row.prop,
        propBalance: powerSideBalance(row.opp) + 1,
        oppBalance: powerSideBalance(row.prop) - 1,
      };
      const candidate = oriented.map((entry, position) => position === index ? flipped : entry);
      const [nextWorst, nextSum] = quality(candidate);
      if (nextWorst < worst || (nextWorst === worst && nextSum < sum)) {
        oriented[index] = flipped;
        improved = true;
      }
    }
    if (!improved) break;
  }
  return oriented;
}

// ---- Public engine ---------------------------------------------------------

/**
 * Pair a Swiss field with the four-term power objective. Entrants are
 * de-duplicated by id, brackets are even, and repeat matchups or conflicts are
 * hard constraints only while a legal perfect pairing exists; the result
 * reports when they had to soften.
 */
export function powerPair(entrants: PowerEntrant[], options: PowerPairingOptions = {}): PowerPairingResult {
  const config = { ...DEFAULTS, ...options };
  const seen = new Set<string>();
  const field = (Array.isArray(entrants) ? entrants : [])
    .filter(entrant => entrant && String(entrant.id ?? '').trim())
    .map(entrant => ({ ...entrant, id: String(entrant.id).trim() }))
    .filter(entrant => {
      if (seen.has(entrant.id)) return false;
      seen.add(entrant.id);
      return true;
    });
  if (field.length < 2) {
    return {
      pairs: [], bye: field[0]?.id ?? null, unpaired: [], totalCost: 0, optimal: true, method: 'exact',
      brackets: [], floats: [], rematches: 0, clubClashes: 0, maxSideImbalance: 0, sideBalanced: true, bracketMonotone: true, warnings: [],
    };
  }

  const warnings: string[] = [];
  const conflictKeys = new Set((Array.isArray(config.conflicts) ? config.conflicts : [])
    .filter(edge => Array.isArray(edge) && edge.length === 2)
    .map(([first, second]) => [String(first), String(second)].sort().join('~')));
  const isConflict = (first: PowerEntrant, second: PowerEntrant): boolean => conflictKeys.has([first.id, second.id].sort().join('~'));

  // The bye is chosen before the matching: a team that already sat out is only
  // considered when everyone has, so byes cannot repeat while an alternative
  // exists. The remaining field is even, which keeps every bracket even too.
  const byeOrder = (left: PowerEntrant, right: PowerEntrant): number =>
    Number(Boolean(left.hadBye)) - Number(Boolean(right.hadBye))
    || powerPoints(left) - powerPoints(right)
    || (Number(left.speakerPoints) || 0) - (Number(right.speakerPoints) || 0)
    || left.id.localeCompare(right.id);
  const preassignedBye = field.length % 2 === 1 ? [...field].sort(byeOrder)[0] : null;
  const pairingField = preassignedBye ? field.filter(entrant => entrant.id !== preassignedBye.id) : field;
  const bracketList = scoreBrackets(pairingField);
  const bracketOf = new Map<string, number>();
  bracketList.forEach((bracket, index) => bracket.entrants.forEach(id => bracketOf.set(id, index)));

  const allPairs: { first: PowerEntrant; second: PowerEntrant; bracket: number }[] = [];
  const unpaired: string[] = [];
  let bye: string | null = preassignedBye?.id ?? null;
  let optimal = true;
  let method: PowerPairingResult['method'] = 'exact';
  let totalCost = 0;

  let carry: PowerEntrant[] = [];
  for (let bracketIndex = 0; bracketIndex < bracketList.length; bracketIndex += 1) {
    const byId = new Map(field.map(entrant => [entrant.id, entrant]));
    let group = [...carry, ...bracketList[bracketIndex].entrants.map(id => byId.get(id) as PowerEntrant)];
    carry = [];
    const lastBracket = bracketIndex === bracketList.length - 1;
    if (group.length % 2 === 1) {
      if (lastBracket) {
        // The bye is chosen by the matching itself through a dummy vertex.
      } else {
        // Float the lowest-points entrant down to the next bracket.
        const sorted = [...group].sort((left, right) => powerPoints(left) - powerPoints(right) || left.id.localeCompare(right.id));
        const floater = sorted[0];
        carry.push(floater);
        group = group.filter(entrant => entrant.id !== floater.id);
      }
    }

    const solve = (hard: boolean): MatchingResult | null => {
      const nodes: (PowerEntrant | null)[] = [...group];
      if (group.length % 2 === 1) nodes.push(null);
      const size = nodes.length;
      const cost = (first: number, second: number): number => {
        const a = nodes[first];
        const b = nodes[second];
        if (!a && !b) return Infinity;
        if (!a || !b) return powerByeCost((a ?? b) as PowerEntrant, config);
        if (isConflict(a, b)) return Infinity;
        return powerPairCost(a, b, config, hard).cost;
      };
      const result = minWeightMaxMatching(size, cost, { exactLimit: config.exactLimit, maxSearchNodes: config.maxSearchNodes });
      // A maximum-cardinality matching can still leave vertices unmatched when
      // conflicts make a perfect matching impossible. Report that as "no
      // pairing" so the whole group floats instead of silently dropping teams.
      return result && result.pairs.length === Math.floor(size / 2) ? result : null;
    };

    let matched = config.avoidRematches ? solve(true) : null;
    if (!matched && config.avoidRematches) {
      const soft = solve(false);
      if (soft) {
        warnings.push(`Bracket ${bracketIndex + 1}: repeat matchups were unavoidable; the closest rematches were chosen.`);
        matched = soft;
      }
    }
    if (!matched) matched = solve(false);
    if (!matched) {
      warnings.push(`Bracket ${bracketIndex + 1}: no legal pairing exists; every entrant floats to the next bracket.`);
      carry.push(...group);
      optimal = false;
      continue;
    }
    if (matched.method !== 'exact') method = method === 'exact' ? matched.method : method;
    if (!matched.optimal) optimal = false;
    totalCost += matched.total;

    const nodesForPairs: (PowerEntrant | null)[] = [...group];
    if (group.length % 2 === 1) nodesForPairs.push(null);
    for (const [first, second] of matched.pairs) {
      const a = nodesForPairs[first];
      const b = nodesForPairs[second];
      if (!a || !b) {
        bye = (a ?? b)?.id ?? null;
        continue;
      }
      allPairs.push({ first: a, second: b, bracket: bracketOf.get(a.id) === bracketOf.get(b.id) ? bracketOf.get(a.id) ?? -1 : -1 });
    }
  }

  if (carry.length) {
    unpaired.push(...carry.map(entrant => entrant.id));
    warnings.push('Entrants left unpaired after the last bracket: ' + carry.map(entrant => entrant.id).join(', '));
  }
  if (field.length % 2 === 1 && !bye) {
    // A bye must exist for an odd field; hand it to the lowest-ranked entrant.
    const sorted = [...field].sort((left, right) => powerPoints(left) - powerPoints(right) || left.id.localeCompare(right.id));
    bye = sorted[0]?.id ?? null;
    if (bye) warnings.push('The bye was assigned outside the matcher to the lowest-ranked entrant.');
  }

  const pairTuples = allPairs.map(pair => [pair.first, pair.second] as [PowerEntrant, PowerEntrant]);
  const sides = orientPairs(pairTuples);
  const pairs: PowerPair[] = allPairs.map((pair, index) => {
    const side = sides[index];
    const { cost, terms } = powerPairCost(pair.first, pair.second, config);
    return {
      prop: side.prop.id,
      opp: side.opp.id,
      cost,
      terms,
      bracket: pair.bracket,
      pointsGap: Math.abs(powerPoints(pair.first) - powerPoints(pair.second)),
    };
  });
  pairs.sort((left, right) =>
    (bracketOf.get(right.prop) ?? -1) - (bracketOf.get(left.prop) ?? -1)
    || right.terms.skill - left.terms.skill
    || left.prop.localeCompare(right.prop));

  const maxSideImbalance = Math.max(0, ...sides.map(row => Math.max(Math.abs(row.propBalance), Math.abs(row.oppBalance))));
  const floats: BracketFloat[] = [];
  for (const pair of pairs) {
    const firstPoints = field.find(entrant => entrant.id === pair.prop)?.points ?? 0;
    const secondPoints = field.find(entrant => entrant.id === pair.opp)?.points ?? 0;
    if (firstPoints === secondPoints) continue;
    const lower = firstPoints < secondPoints ? pair.prop : pair.opp;
    floats.push({ entrant: lower, from: Math.min(firstPoints, secondPoints), to: Math.max(firstPoints, secondPoints), direction: 'up' });
  }
  const bracketMonotone = pairs.every(pair => pair.bracket >= 0) && pairs.every((pair, index) => index === 0 || (bracketOf.get(pairs[index - 1].prop) ?? -1) >= (bracketOf.get(pair.prop) ?? -1));
  if (maxSideImbalance > 1) warnings.push(`Side history cannot be balanced to |Prop - Opp| <= 1 for every entrant (worst ${maxSideImbalance}).`);
  if (!optimal) warnings.push('Pairing is a strong local optimum, not a proven minimum (large bracket).');
  if (bye) {
    const byeEntrant = field.find(entrant => entrant.id === bye);
    if (byeEntrant?.hadBye) warnings.push('Every entrant has already had a bye; the bye repeated.');
  }

  return {
    pairs,
    bye,
    unpaired,
    totalCost: round(totalCost, 6),
    optimal,
    method,
    brackets: bracketList,
    floats,
    rematches: pairs.filter(pair => pair.terms.rematch > 0).length,
    clubClashes: pairs.filter(pair => pair.terms.club > 0).length,
    maxSideImbalance,
    sideBalanced: maxSideImbalance <= 1,
    bracketMonotone,
    warnings,
  };
}

/** Verify the side invariant independently of the solver's own bookkeeping. */
export function verifySideBalance(entrants: PowerEntrant[], pairs: { prop: string; opp: string }[]): { balanced: boolean; worst: number; byEntrant: Record<string, number> } {
  const history = new Map(entrants.map(entrant => [entrant.id, powerSideBalance(entrant)]));
  for (const pair of pairs) {
    if (!history.has(pair.prop) || !history.has(pair.opp)) continue;
    history.set(pair.prop, (history.get(pair.prop) ?? 0) + 1);
    history.set(pair.opp, (history.get(pair.opp) ?? 0) - 1);
  }
  const byEntrant = Object.fromEntries([...history.entries()]);
  const worst = Math.max(0, ...[...history.values()].map(Math.abs));
  return { balanced: worst <= 1, worst, byEntrant };
}

/** Kept for callers that already speak the swissPairing option shape. */
export type PowerPairingCompatOptions = PowerPairingOptions & Pick<SwissOptions, 'bracketWeight' | 'rematchPenalty'>;

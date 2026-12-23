// Debate rating and power pairing kernel.
//
// Everything here is pure, deterministic and dependency-free: the same input
// always produces the same output, no argument is mutated and no clock or
// randomness is read.
//
// Ratings are Glicko-shaped (mu = 1500, sigma = 250 by default). A British
// Parliamentary room is scored as a Plackett-Luce ranking: the four teams are
// drawn one at a time without replacement, so the likelihood of a finishing
// order is a product of conditional choice probabilities. The gradient of that
// likelihood and its Fisher information give a per-team posterior update with a
// sigma floor, which stops a veteran team from becoming overconfident.
//
// Power pairing sorts the field deterministically, groups it into rooms of
// four, repairs repeat-opponent / same-club collisions with strictly improving
// swaps, then assigns OG/OO/CG/CO with the exact Hungarian solver so seat
// history stays balanced.

export type BpPosition = 'OG' | 'OO' | 'CG' | 'CO';

/** Seat order used by the Hungarian assignment (columns of the cost matrix). */
export const BP_POSITIONS: readonly BpPosition[] = ['OG', 'OO', 'CG', 'CO'];

/** British Parliamentary tournament points for 1st, 2nd, 3rd and 4th. */
export const BP_POINTS_BY_RANK: readonly number[] = [3, 2, 1, 0];

export type BpPositionCounts = Record<BpPosition, number>;

export type TeamRatingState = {
  teamId: string;
  clubId: string;
  /** Skill mean, 1500 is average. */
  mu: number;
  /** Skill standard deviation, 250 is the fresh-team prior. */
  sigma: number;
  roundsPlayed: number;
  /** Ids already faced; kept unique and sorted for deterministic output. */
  pastOpponentIds: string[];
  /** How often the team has spoken in each BP seat. */
  bpPositionCounts: BpPositionCounts;
};

export type BpRoomExpectation = {
  /** Probability of finishing the room first. */
  firstPlaceProb: number;
  /** Expected BP points (3/2/1/0). Sums to 6 across a room. */
  expectedPoints: number;
};

export type BpRoomResult = {
  /** Team ids from first to last place. Unknown or repeated ids are ignored. */
  ranking: readonly string[];
  /** Optional seat map; the third argument of the updater overrides it. */
  positions?: Partial<Record<string, BpPosition>>;
};

export type TwoTeamOutcome = 'a' | 'b' | 'draw';

export type TwoTeamMatch = {
  teamAId: string;
  teamBId: string;
  /** `a` (default) means team A won, `b` team B won, `draw` is a half point. */
  outcome?: TwoTeamOutcome;
};

export type BpPairing = {
  roomNumber: number;
  /** Seat per team id in this room. */
  positions: Record<string, BpPosition>;
  /** Sum of the Hungarian cell costs (seat history + row tie-break). */
  pairingCost: number;
};

export const DEFAULT_MU = 1500;
export const DEFAULT_SIGMA = 250;
/** A BP rating never becomes tighter than this; one hot room cannot lock it. */
export const MIN_BP_SIGMA = 45;
/** Ratings are clamped to a sane display range instead of running away. */
export const MAX_RATING_MU = 4000;

/** How far a single room may move a mean, in logistic-natural units. */
const BP_MEAN_LEARNING_RATE = 0.12;
/** Elo-style logistic scale on the 1500-centred mu axis. */
const TWO_TEAM_SCALE = 400;
/** Damping so one 1v1 result cannot overshoot. */
const TWO_TEAM_LEARNING_RATE = 0.25;
const MIN_TWO_TEAM_SIGMA = 1;

const clamp = (value: number, low: number, high: number): number => Math.min(high, Math.max(low, value));

const round = (value: number, places = 6): number => Math.round(value * 10 ** places) / 10 ** places;

const byId = (left: string, right: string): number => (left < right ? -1 : left > right ? 1 : 0);

export function emptyBpPositionCounts(): BpPositionCounts {
  return { OG: 0, OO: 0, CG: 0, CO: 0 };
}

export function createInitialTeamRating(teamId: string, clubId = 'independent'): TeamRatingState {
  return {
    teamId: String(teamId || 'team'),
    clubId: String(clubId || 'independent'),
    mu: DEFAULT_MU,
    sigma: DEFAULT_SIGMA,
    roundsPlayed: 0,
    pastOpponentIds: [],
    bpPositionCounts: emptyBpPositionCounts(),
  };
}

function isBpPosition(value: unknown): value is BpPosition {
  return value === 'OG' || value === 'OO' || value === 'CG' || value === 'CO';
}

/** Copy a state and repair anything that could leak a NaN into the maths. */
function sanitiseState(state: TeamRatingState | null | undefined): TeamRatingState {
  const counts = emptyBpPositionCounts();
  for (const position of BP_POSITIONS) {
    const value = Number(state?.bpPositionCounts?.[position]);
    counts[position] = Number.isFinite(value) && value > 0 ? Math.floor(value) : 0;
  }
  const mu = Number(state?.mu);
  const sigma = Number(state?.sigma);
  const roundsPlayed = Number(state?.roundsPlayed);
  return {
    teamId: String(state?.teamId ?? 'team'),
    clubId: String(state?.clubId ?? 'independent'),
    mu: Number.isFinite(mu) ? mu : DEFAULT_MU,
    sigma: Number.isFinite(sigma) && sigma > 0 ? sigma : DEFAULT_SIGMA,
    roundsPlayed: Number.isFinite(roundsPlayed) && roundsPlayed > 0 ? Math.floor(roundsPlayed) : 0,
    pastOpponentIds: Array.isArray(state?.pastOpponentIds)
      ? [...new Set(state.pastOpponentIds.map(String))].sort(byId)
      : [],
    bpPositionCounts: counts,
  };
}

function cloneRatings(ratingsMap: ReadonlyMap<string, TeamRatingState> | null | undefined): Map<string, TeamRatingState> {
  const next = new Map<string, TeamRatingState>();
  if (!ratingsMap || typeof ratingsMap.forEach !== 'function') return next;
  ratingsMap.forEach((state, key) => {
    const id = String(key);
    next.set(id, { ...sanitiseState(state), teamId: id });
  });
  return next;
}

function mergeIds(existing: readonly string[], additions: readonly string[]): string[] {
  return [...new Set([...existing.map(String), ...additions.map(String)])].sort(byId);
}

/**
 * How much a rating gap counts, in (0, 1]. A team with the prior sigma (250)
 * gets about 0.707; a very uncertain team is pulled towards an even field
 * because its mu is less trustworthy.
 */
export function bpStrengthScale(sigma: number): number {
  const safeSigma = Number.isFinite(sigma) && sigma > 0 ? sigma : DEFAULT_SIGMA;
  return clamp(DEFAULT_SIGMA / Math.sqrt(DEFAULT_SIGMA ** 2 + safeSigma ** 2), 0.02, 1);
}

/** Plackett-Luce strength: exp(c * (mu - 1500) / 250), exponent clamped. */
export function bpTeamStrength(state: TeamRatingState): number {
  const safe = sanitiseState(state);
  const scale = bpStrengthScale(safe.sigma);
  return Math.exp(clamp((scale * (safe.mu - DEFAULT_MU)) / DEFAULT_SIGMA, -50, 50));
}

/**
 * Exact Plackett-Luce expectations for one BP room.
 *
 * All 4! = 24 finishing orders are enumerated with an explicit used-set walk
 * (not the `6 - i0 - i1 - i2` shortcut, which is only valid when the remaining
 * index is inferred correctly). Probabilities sum to 1 and expected points to
 * 6 by construction. Returns `{}` unless there are exactly four unique teams.
 */
export function predictBpRoomExpectations(teams: readonly TeamRatingState[]): Record<string, BpRoomExpectation> {
  const room = (Array.isArray(teams) ? teams : []).slice(0, 4).map(sanitiseState);
  const ids = new Set(room.map(team => team.teamId));
  if (room.length !== 4 || ids.size !== 4) return {};

  const strengths = room.map(bpTeamStrength);
  const totals: Record<string, BpRoomExpectation> = {};
  for (const team of room) totals[team.teamId] = { firstPlaceProb: 0, expectedPoints: 0 };

  // Straightforward used-set enumeration of every rank permutation.
  const permutations: number[][] = [];
  const used = [false, false, false, false];
  const current: number[] = [];
  const walk = (): void => {
    if (current.length === 4) {
      permutations.push([...current]);
      return;
    }
    for (let index = 0; index < 4; index += 1) {
      if (used[index]) continue;
      used[index] = true;
      current.push(index);
      walk();
      current.pop();
      used[index] = false;
    }
  };
  walk();

  for (const permutation of permutations) {
    // suffix[stage] = strength mass still available at that choice stage.
    const suffix = [0, 0, 0, 0, 0];
    for (let index = 3; index >= 0; index -= 1) suffix[index] = suffix[index + 1] + strengths[permutation[index]];
    if (!(suffix[0] > 0)) continue;
    let probability = 1;
    for (let index = 0; index < 4; index += 1) {
      const denominator = suffix[index];
      if (!(denominator > 0)) {
        probability = 0;
        break;
      }
      probability *= strengths[permutation[index]] / denominator;
    }
    if (!(probability > 0)) continue;
    for (let rank = 0; rank < 4; rank += 1) {
      const entry = totals[room[permutation[rank]].teamId];
      entry.expectedPoints += probability * BP_POINTS_BY_RANK[rank];
      if (rank === 0) entry.firstPlaceProb += probability;
    }
  }

  for (const entry of Object.values(totals)) {
    entry.firstPlaceProb = round(entry.firstPlaceProb, 12);
    entry.expectedPoints = round(entry.expectedPoints, 12);
  }
  return totals;
}

/**
 * Rate one BP room from its finishing order.
 *
 * The three sequential choice stages give the Plackett-Luce log-likelihood
 *   L = sum_k [log s_{w_k} - log sum_{j in R_k} s_j]
 * whose gradient for team i is  sum_k ([i = w_k] - p_i,k [i in R_k]).
 * The diagonal Fisher information is sum_k p_i,k (1 - p_i,k); mapped through
 * dtheta/dmu it updates each team's precision, and the mean takes a damped
 * gradient step. Sigma is clamped at MIN_BP_SIGMA.
 *
 * Behaviour at the edges, documented rather than thrown:
 *   * team ids missing from `ratingsMap` (or repeated) are ignored;
 *   * fewer than two known teams means the map comes back untouched;
 *   * seat counts only move for a valid OG/OO/CG/CO entry.
 */
export function updateBpRoomRatings(
  ratingsMap: ReadonlyMap<string, TeamRatingState>,
  result: BpRoomResult,
  assignedPositions?: Partial<Record<string, BpPosition>>,
): Map<string, TeamRatingState> {
  const next = cloneRatings(ratingsMap);
  const seen = new Set<string>();
  const ranking: string[] = [];
  for (const entry of Array.isArray(result?.ranking) ? result.ranking : []) {
    const id = String(entry);
    if (seen.has(id) || !next.has(id)) continue;
    seen.add(id);
    ranking.push(id);
  }
  if (ranking.length < 2) return next;

  const strengths = ranking.map(id => bpTeamStrength(next.get(id) as TeamRatingState));
  const gradient = new Map<string, number>();
  const information = new Map<string, number>();
  for (const id of ranking) {
    gradient.set(id, 0);
    information.set(id, 0);
  }

  for (let stage = 0; stage < ranking.length - 1; stage += 1) {
    let total = 0;
    for (let index = stage; index < ranking.length; index += 1) total += strengths[index];
    if (!(total > 0) || !Number.isFinite(total)) continue;
    for (let index = stage; index < ranking.length; index += 1) {
      const probability = strengths[index] / total;
      const id = ranking[index];
      gradient.set(id, (gradient.get(id) ?? 0) + (index === stage ? 1 - probability : -probability));
      information.set(id, (information.get(id) ?? 0) + probability * (1 - probability));
    }
  }

  const updates = new Map<string, TeamRatingState>();
  for (const id of ranking) {
    const state = next.get(id) as TeamRatingState;
    const scale = bpStrengthScale(state.sigma);
    const fisher = Math.max(0, information.get(id) ?? 0) * (scale / DEFAULT_SIGMA) ** 2;
    const precision = 1 / state.sigma ** 2 + fisher;
    const sigma = Math.max(MIN_BP_SIGMA, 1 / Math.sqrt(precision));
    const mu = clamp(
      state.mu + BP_MEAN_LEARNING_RATE * (DEFAULT_SIGMA / scale) * (gradient.get(id) ?? 0),
      0,
      MAX_RATING_MU,
    );
    updates.set(id, { ...state, mu: round(mu), sigma: round(sigma), roundsPlayed: state.roundsPlayed + 1 });
  }

  const seats: Partial<Record<string, BpPosition>> = assignedPositions ?? result?.positions ?? {};
  for (const id of ranking) {
    const state = updates.get(id) as TeamRatingState;
    const counts = { ...state.bpPositionCounts };
    const seat = seats[id];
    if (isBpPosition(seat)) counts[seat] += 1;
    updates.set(id, {
      ...state,
      pastOpponentIds: mergeIds(state.pastOpponentIds, ranking.filter(other => other !== id)),
      bpPositionCounts: counts,
    });
  }
  updates.forEach((state, id) => next.set(id, state));
  return next;
}

/**
 * Bayesian logistic update for a 1v1 (or a two-team debate).
 *
 * P(A beats B) = logistic((muA - muB) / 400); the observed score is 1, 0.5 for a
 * draw or 0, and the residual moves the means by a damped natural-gradient step
 * while p(1-p)/400^2 raises both precisions (sigma shrinks). Unknown or equal
 * team ids are ignored and the map comes back untouched.
 */
export function updateTwoTeamRating(
  ratingsMap: ReadonlyMap<string, TeamRatingState>,
  match: TwoTeamMatch,
): Map<string, TeamRatingState> {
  const next = cloneRatings(ratingsMap);
  const teamAId = String(match?.teamAId ?? '');
  const teamBId = String(match?.teamBId ?? '');
  if (!teamAId || !teamBId || teamAId === teamBId) return next;
  const teamA = next.get(teamAId);
  const teamB = next.get(teamBId);
  if (!teamA || !teamB) return next;

  const requested = match?.outcome;
  const outcome: TwoTeamOutcome = requested === 'b' || requested === 'draw' ? requested : 'a';
  const expected = 1 / (1 + Math.exp(clamp((teamB.mu - teamA.mu) / TWO_TEAM_SCALE, -60, 60)));
  const score = outcome === 'b' ? 0 : outcome === 'draw' ? 0.5 : 1;
  const residual = score - expected;
  const fisher = (expected * (1 - expected)) / TWO_TEAM_SCALE ** 2;
  const sigmaA = Math.max(MIN_TWO_TEAM_SIGMA, 1 / Math.sqrt(1 / teamA.sigma ** 2 + fisher));
  const sigmaB = Math.max(MIN_TWO_TEAM_SIGMA, 1 / Math.sqrt(1 / teamB.sigma ** 2 + fisher));
  const muA = clamp(teamA.mu + (TWO_TEAM_LEARNING_RATE * sigmaA ** 2 * residual) / TWO_TEAM_SCALE, 0, MAX_RATING_MU);
  const muB = clamp(teamB.mu - (TWO_TEAM_LEARNING_RATE * sigmaB ** 2 * residual) / TWO_TEAM_SCALE, 0, MAX_RATING_MU);

  next.set(teamAId, {
    ...teamA,
    mu: round(muA),
    sigma: round(sigmaA),
    roundsPlayed: teamA.roundsPlayed + 1,
    pastOpponentIds: mergeIds(teamA.pastOpponentIds, [teamBId]),
  });
  next.set(teamBId, {
    ...teamB,
    mu: round(muB),
    sigma: round(sigmaB),
    roundsPlayed: teamB.roundsPlayed + 1,
    pastOpponentIds: mergeIds(teamB.pastOpponentIds, [teamAId]),
  });
  return next;
}

/**
 * Exact minimum-cost assignment by the Kuhn-Munkres algorithm.
 *
 * The matrix may be rectangular (m >= n columns is the supported case) and
 * jagged. It is normalised to a square: missing cells and non-finite entries
 * (Infinity, NaN) become one large finite cost, so a "forbidden" edge is simply
 * expensive instead of poisoning the potentials. When there are fewer columns
 * than rows the extra rows are matched to virtual columns and reported as -1.
 * Returns one column index per input row; `[]` for an empty matrix.
 *
 * Complexity: O(n^2 m), i.e. O(n^3) for a square matrix.
 */
export function solveHungarianAssignment(costMatrix: readonly (readonly number[])[]): number[] {
  const rows = Array.isArray(costMatrix) ? costMatrix.length : 0;
  if (rows === 0) return [];

  let columns = 0;
  let finiteMax = 0;
  for (const row of costMatrix) {
    if (!Array.isArray(row)) continue;
    columns = Math.max(columns, row.length);
    for (const cell of row) {
      const value = Number(cell);
      if (Number.isFinite(value)) finiteMax = Math.max(finiteMax, Math.abs(value));
    }
  }

  const size = Math.max(rows, columns);
  const large = Math.max(1, finiteMax) * (size + 1) * 4 + 1;
  const cost = (row: number, column: number): number => {
    if (row >= rows || column >= columns) return large;
    const value = Number(costMatrix[row]?.[column]);
    return Number.isFinite(value) ? value : large;
  };

  const span = large + finiteMax + 1;
  const infinity = span * (size + 2);
  const u = new Array<number>(size + 1).fill(0);
  const v = new Array<number>(size + 1).fill(0);
  const p = new Array<number>(size + 1).fill(0);
  const way = new Array<number>(size + 1).fill(0);

  for (let row = 1; row <= size; row += 1) {
    p[0] = row;
    let column0 = 0;
    const minv = new Array<number>(size + 1).fill(infinity);
    const used = new Array<boolean>(size + 1).fill(false);
    do {
      used[column0] = true;
      const row0 = p[column0];
      let delta = infinity;
      let column1 = 0;
      for (let column = 1; column <= size; column += 1) {
        if (used[column]) continue;
        const current = cost(row0 - 1, column - 1) - u[row0] - v[column];
        if (current < minv[column]) {
          minv[column] = current;
          way[column] = column0;
        }
        if (minv[column] < delta) {
          delta = minv[column];
          column1 = column;
        }
      }
      for (let column = 0; column <= size; column += 1) {
        if (used[column]) {
          u[p[column]] += delta;
          v[column] -= delta;
        } else {
          minv[column] -= delta;
        }
      }
      column0 = column1;
    } while (p[column0] !== 0);
    do {
      const column1 = way[column0];
      p[column0] = p[column1];
      column0 = column1;
    } while (column0 !== 0);
  }

  const assignment = new Array<number>(rows).fill(-1);
  for (let column = 1; column <= size; column += 1) {
    const row = p[column];
    if (row >= 1 && row <= rows) assignment[row - 1] = column - 1 < columns ? column - 1 : -1;
  }
  return assignment;
}

/**
 * Pair and seat one BP power round.
 *
 * Sort is deterministic: standings points descending, then mu descending, then
 * team id ascending. The field is grouped into rooms of four. Any swap between
 * two rooms that strictly lowers the collision cost (2 per repeat opponent,
 * 1 per same-club pair) is applied, best improvement first, until no swap helps.
 * The `independent` club sentinel is not a real club, so two unaffiliated teams
 * are never counted as a same-club collision.
 * Seats are then assigned by the Hungarian solver with
 *   cost = positionCount * 100 + rowIndex * 0.01
 * so a team that has already spoken OG twice is pushed to another seat.
 *
 * A field whose size is not a positive multiple of four returns `[]`
 * (documented total behaviour, never an exception).
 */
export function pairBpPowerRound(
  teams: readonly TeamRatingState[],
  standingsPoints: Readonly<Record<string, number>> | ReadonlyMap<string, number>,
): BpPairing[] {
  const seen = new Set<string>();
  const field: TeamRatingState[] = [];
  for (const team of Array.isArray(teams) ? teams : []) {
    const clean = sanitiseState(team);
    if (seen.has(clean.teamId)) continue;
    seen.add(clean.teamId);
    field.push(clean);
  }
  if (field.length === 0 || field.length % 4 !== 0) return [];

  const lookupPoints = (id: string): number => {
    const source = standingsPoints as ReadonlyMap<string, number> | Record<string, number> | undefined;
    const raw = source && typeof (source as ReadonlyMap<string, number>).get === 'function'
      ? (source as ReadonlyMap<string, number>).get(id)
      : (source as Record<string, number> | undefined)?.[id];
    const value = Number(raw);
    return Number.isFinite(value) ? value : 0;
  };
  const pointsById = new Map(field.map(team => [team.teamId, lookupPoints(team.teamId)]));

  const sorted = [...field].sort((left, right) => {
    const pointGap = (pointsById.get(right.teamId) ?? 0) - (pointsById.get(left.teamId) ?? 0);
    if (pointGap !== 0) return pointGap;
    if (right.mu !== left.mu) return right.mu - left.mu;
    return byId(left.teamId, right.teamId);
  });

  const rooms: TeamRatingState[][] = [];
  for (let index = 0; index < sorted.length; index += 4) rooms.push(sorted.slice(index, index + 4));

  const collisionCost = (room: readonly TeamRatingState[]): number => {
    let total = 0;
    for (let first = 0; first < room.length; first += 1) {
      for (let second = first + 1; second < room.length; second += 1) {
        if (room[first].clubId === room[second].clubId && room[first].clubId !== 'independent') total += 1;
        if (
          room[first].pastOpponentIds.includes(room[second].teamId)
          || room[second].pastOpponentIds.includes(room[first].teamId)
        ) total += 2;
      }
    }
    return total;
  };

  // Best-improvement swaps between rooms. Cost only decreases, so this ends.
  for (;;) {
    let bestDelta = 0;
    let best: { firstRoom: number; firstIndex: number; secondRoom: number; secondIndex: number } | null = null;
    for (let firstRoom = 0; firstRoom < rooms.length; firstRoom += 1) {
      for (let secondRoom = firstRoom + 1; secondRoom < rooms.length; secondRoom += 1) {
        for (let firstIndex = 0; firstIndex < rooms[firstRoom].length; firstIndex += 1) {
          for (let secondIndex = 0; secondIndex < rooms[secondRoom].length; secondIndex += 1) {
            const before = collisionCost(rooms[firstRoom]) + collisionCost(rooms[secondRoom]);
            const held = rooms[firstRoom][firstIndex];
            rooms[firstRoom][firstIndex] = rooms[secondRoom][secondIndex];
            rooms[secondRoom][secondIndex] = held;
            const after = collisionCost(rooms[firstRoom]) + collisionCost(rooms[secondRoom]);
            rooms[secondRoom][secondIndex] = rooms[firstRoom][firstIndex];
            rooms[firstRoom][firstIndex] = held;
            const delta = after - before;
            if (delta < bestDelta) {
              bestDelta = delta;
              best = { firstRoom, firstIndex, secondRoom, secondIndex };
            }
          }
        }
      }
    }
    if (!best) break;
    const held = rooms[best.firstRoom][best.firstIndex];
    rooms[best.firstRoom][best.firstIndex] = rooms[best.secondRoom][best.secondIndex];
    rooms[best.secondRoom][best.secondIndex] = held;
  }

  return rooms.map((room, index) => {
    const costs = room.map((team, row) => BP_POSITIONS.map(position => (team.bpPositionCounts[position] ?? 0) * 100 + row * 0.01));
    const assignment = solveHungarianAssignment(costs);
    const positions: Record<string, BpPosition> = {};
    let pairingCost = 0;
    assignment.forEach((column, row) => {
      const seat = column >= 0 && column < BP_POSITIONS.length ? BP_POSITIONS[column] : 'OG';
      positions[room[row].teamId] = seat;
      const cell = column >= 0 ? costs[row][column] : 0;
      pairingCost += Number.isFinite(cell) ? cell : 0;
    });
    return { roomNumber: index + 1, positions, pairingCost: round(pairingCost) };
  });
}

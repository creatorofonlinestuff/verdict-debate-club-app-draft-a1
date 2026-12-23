// Tournament tabulation and power pairing - the TypeScript mirror of the Go
// ballot engine (go-engine/) used when the Go function is unreachable.

import { swissPair } from './math/swissPairing';
import { minWeightMaxMatching } from './math/swissBlossom';

export type TournamentTeam = {
  id: string;
  name: string;
  /** Club or society name (kept for backwards compatibility). */
  club?: string;
  /** School / university / organisation; the club is used when this is absent. */
  institution?: string;
  /** Withdrawn mid-tournament: excluded from every later pairing. */
  dropped?: boolean;
  /** Joined after the first round: included with zero rounds and paired from the bottom. */
  lateEntry?: boolean;
  /** A one-speaker team ("iron person"): paired without rematch restrictions and never preferred for a bye. */
  ironPerson?: boolean;
  /** Non-competing filler team: can fill a missing seat but never receives a bye. */
  swing?: boolean;
};
export type TournamentBallot = { judge?: string; ranks: string[]; speakerPoints?: Record<string, number>; round?: number; room?: number | string; motion?: string };
export type TeamStanding = {
  team: string;
  name: string;
  wins: number;
  points: number;
  rankSum: number;
  ballots: number;
  opponents: string[];
  /** Metadata copied from the tournament team entry, when it was provided. */
  club?: string;
  institution?: string;
  dropped?: boolean;
  lateEntry?: boolean;
  ironPerson?: boolean;
  swing?: boolean;
};
export type Pairing = { room: number; government: string; opposition: string };
export type PairingResult = { round: number; pairings: Pairing[]; bye: string | null };
export type BracketMatch = { a: string; b: string; winner?: string };
export type BracketRound = { round: number; label: string; matches: BracketMatch[] };

/** Standings with the same tie-breaks as the Go engine: wins, speaker points, rank sum, then name. */
export function computeStandings(teams: TournamentTeam[], ballots: TournamentBallot[]): TeamStanding[] {
  const byTeam = new Map<string, TeamStanding>();
  const get = (team: string): TeamStanding => {
    const existing = byTeam.get(team);
    if (existing) return existing;
    const info = teams.find(item => item.id === team);
    const created: TeamStanding = { team, name: info?.name ?? team, wins: 0, points: 0, rankSum: 0, ballots: 0, opponents: [] };
    // Only copy metadata that exists: a row without a club stays without the
    // key so existing deep-equality callers keep their exact shape.
    if (info?.club !== undefined) created.club = info.club;
    if (info?.institution !== undefined) created.institution = info.institution;
    if (info?.dropped !== undefined) created.dropped = info.dropped;
    if (info?.lateEntry !== undefined) created.lateEntry = info.lateEntry;
    if (info?.ironPerson !== undefined) created.ironPerson = info.ironPerson;
    if (info?.swing !== undefined) created.swing = info.swing;
    byTeam.set(team, created);
    return created;
  };
  for (const team of teams) get(team.id);
  for (const ballot of Array.isArray(ballots) ? ballots : []) {
    const ranks = (Array.isArray(ballot?.ranks) ? ballot.ranks : []).filter(Boolean);
    ranks.forEach((team, index) => {
      const row = get(team);
      row.rankSum += index + 1;
      row.ballots += 1;
      if (index === 0) row.wins += 1;
      row.points += Number(ballot.speakerPoints?.[team]) || 0;
      for (const opponent of ranks) if (opponent !== team && !row.opponents.includes(opponent)) row.opponents.push(opponent);
    });
  }
  return [...byTeam.values()].sort((a, b) => b.wins - a.wins || b.points - a.points || a.rankSum - b.rankSum || a.name.localeCompare(b.name));
}

export function hasMet(standings: TeamStanding[], first: string, second: string): boolean {
  return standings.find(row => row.team === first)?.opponents.includes(second) ?? false;
}

/**
 * Power pairing: teams on equal records meet, and an immediate rematch is
 * avoided by a single swap with the next pair when possible. Odd fields give
 * the bye to the lowest-ranked team that has not already had one.
 */
export function powerPair(standings: TeamStanding[], options: { round?: number; byesTaken?: string[]; avoidRematches?: boolean } = {}): PairingResult {
  const round = Math.max(1, Math.round(options.round ?? 1));
  const byesTaken = new Set(options.byesTaken ?? []);
  const avoid = options.avoidRematches !== false;
  const order = standings.map(row => row.team);
  let bye: string | null = null;
  if (order.length % 2 === 1) {
    for (let index = order.length - 1; index >= 0; index -= 1) {
      if (!byesTaken.has(order[index])) { bye = order[index]; order.splice(index, 1); break; }
    }
    if (bye === null) { bye = order.pop() ?? null; }
  }
  const pairs: [string, string][] = [];
  for (let index = 0; index + 1 < order.length; index += 2) pairs.push([order[index], order[index + 1]]);
  if (avoid) {
    for (let index = 0; index < pairs.length; index += 1) {
      if (!hasMet(standings, pairs[index][0], pairs[index][1])) continue;
      const next = pairs[index + 1];
      if (next && !hasMet(standings, pairs[index][0], next[1]) && !hasMet(standings, next[0], pairs[index][1])) {
        pairs[index] = [pairs[index][0], next[1]];
        pairs[index + 1] = [next[0], pairs[index][1]];
      }
    }
  }
  return {
    round, bye,
    pairings: pairs.map(([government, opposition], index) => ({ room: index + 1, government, opposition })),
  };
}

/** Parse pasted ballots: one line per judge, teams in rank order (comma, semicolon or > separated).
 * A team may carry speaker points as `Name:75` or `Name (75)`; ranks stay the same either way. */
export function parseBallotLines(text: string): TournamentBallot[] {
  return String(text ?? '').split('\n')
    .map(line => line.split(/[,;|>]/).map(part => part.trim()).filter(Boolean))
    .filter(parts => parts.length >= 2)
    .slice(0, 100)
    .map(parts => {
      const speakerPoints: Record<string, number> = {};
      const ranks = parts.map(part => {
        const match = part.match(/^(.*?)(?:\s*[:(]\s*(\d{1,3}(?:\.\d)?)\s*\)?)$/);
        const name = (match?.[1] ?? part).trim();
        const score = Number(match?.[2]);
        if (name && Number.isFinite(score) && score > 0) speakerPoints[name] = score;
        return name;
      }).filter(Boolean);
      return Object.keys(speakerPoints).length ? { ranks, speakerPoints } : { ranks };
    });
}

/** Break-round name for a round with this many matches: Octos -> Quarters -> Semis -> Finals as the field allows. */
export function bracketLabel(matches: number): string {
  if (matches === 1) return 'Final';
  if (matches === 2) return 'Semi-finals';
  if (matches === 4) return 'Quarter-finals';
  if (matches === 8) return 'Octo-finals';
  return `Round of ${matches * 2}`;
}

/** Seeded single-elimination bracket (1v n, 2v n-1, ...) with placeholder winners. */
export function seedBracket(teamIds: string[]): BracketRound[] {
  const seeds = [...new Set((Array.isArray(teamIds) ? teamIds : []).filter(Boolean))].slice(0, 32);
  if (seeds.length < 2) return [];
  const size = 2 ** Math.ceil(Math.log2(seeds.length));
  const slots = Array.from({ length: size }, (_, index) => seeds[index] ?? 'BYE');
  const rounds: BracketRound[] = [];
  const first: BracketMatch[] = Array.from({ length: size / 2 }, (_, index) => ({ a: slots[index], b: slots[size - 1 - index] }));
  rounds.push({ round: 1, label: bracketLabel(size / 2), matches: first });
  let remaining = first.length;
  while (remaining > 1) {
    remaining = Math.ceil(remaining / 2);
    rounds.push({
      round: rounds.length + 1,
      label: bracketLabel(remaining),
      matches: Array.from({ length: remaining }, () => ({ a: 'TBD', b: 'TBD' })),
    });
  }
  return rounds;
}

// ---- Glicko-2 Bayesian ratings ----------------------------------------------
// Standard Glicko-2 (Glickman): each team carries a rating mu, a rating
// deviation phi and volatility sigma. Updates shrink deviation as evidence
// accumulates, so a lucky round moves an established team less than a new one.
export type GlickoRating = { rating: number; deviation: number; volatility: number };

const GLICKO_SCALE = 173.7178;

export function glickoUpdate(player: GlickoRating, results: { opponent: GlickoRating; score: 0 | 0.5 | 1 }[], tau = 0.5): GlickoRating {
  const round = (value: number, places: number) => Math.round(value * 10 ** places) / 10 ** places;
  if (!results.length) return { ...player, deviation: round(Math.min(350, Math.sqrt(player.deviation ** 2 + player.volatility ** 2)), 2) };
  const mu = (player.rating - 1500) / GLICKO_SCALE;
  const phi = player.deviation / GLICKO_SCALE;
  const sigma = player.volatility;
  const g = (phiJ: number) => 1 / Math.sqrt(1 + (3 * phiJ * phiJ) / (Math.PI * Math.PI));
  let varianceInverse = 0;
  let improvementSum = 0;
  for (const result of results) {
    const muJ = (result.opponent.rating - 1500) / GLICKO_SCALE;
    const gJ = g(result.opponent.deviation / GLICKO_SCALE);
    const expectation = 1 / (1 + Math.exp(-gJ * (mu - muJ)));
    varianceInverse += gJ * gJ * expectation * (1 - expectation);
    improvementSum += gJ * (result.score - expectation);
  }
  const v = 1 / varianceInverse;
  const delta = v * improvementSum;
  const a = Math.log(sigma * sigma);
  const f = (x: number) => (Math.exp(x) * (delta * delta - phi * phi - v - Math.exp(x))) / (2 * (phi * phi + v + Math.exp(x)) ** 2) - (x - a) / (tau * tau);
  let A = a;
  let B = delta * delta > phi * phi + v ? Math.log(delta * delta - phi * phi - v) : (() => { let k = 1; while (f(a - k * tau) < 0) k += 1; return a - k * tau; })();
  let fA = f(A);
  let fB = f(B);
  while (Math.abs(B - A) > 0.000001) {
    const C = A + ((A - B) * fA) / (fB - fA);
    const fC = f(C);
    if (fC * fB <= 0) { A = B; fA = fB; } else { fA /= 2; }
    B = C;
    fB = fC;
  }
  const sigmaPrime = Math.exp(A / 2);
  const phiStar = Math.sqrt(phi * phi + sigmaPrime * sigmaPrime);
  const phiPrime = 1 / Math.sqrt(1 / (phiStar * phiStar) + 1 / v);
  const muPrime = mu + phiPrime * phiPrime * improvementSum;
  return {
    rating: round(muPrime * GLICKO_SCALE + 1500, 2),
    deviation: round(phiPrime * GLICKO_SCALE, 2),
    volatility: round(sigmaPrime, 4),
  };
}

/** Default Glicko rating for a new team (1500 ± 350, moderate volatility). */
export const newGlickoRating = (): GlickoRating => ({ rating: 1500, deviation: 350, volatility: 0.06 });

// ---- Speaker-scale analytics ------------------------------------------------
export type SpeakerPointBand = { label: string; lower: number; upper: number; count: number };

/**
 * Histogram of every recorded speaker point, bucketed into fixed-width bands.
 * Empty ballots return no bands so the UI can show an honest empty state.
 */
export function speakerPointDistribution(ballots: TournamentBallot[], bandWidth = 2): SpeakerPointBand[] {
  const values = (Array.isArray(ballots) ? ballots : [])
    .flatMap(ballot => Object.values(ballot?.speakerPoints ?? {}))
    .map(Number)
    .filter(value => Number.isFinite(value) && value > 0);
  if (!values.length) return [];
  const width = Math.max(1, Math.min(10, Math.round(bandWidth)));
  const minimum = Math.floor(Math.min(...values) / width) * width;
  const maximum = Math.floor(Math.max(...values) / width) * width + width;
  const bands: SpeakerPointBand[] = [];
  for (let lower = minimum; lower < maximum; lower += width) {
    bands.push({ label: `${lower}-${lower + width}`, lower, upper: lower + width, count: values.filter(value => value >= lower && value < lower + width).length });
  }
  return bands;
}

// ---- Repeat-free perfect matching -------------------------------------------
/**
 * Pair every team exactly once while avoiding rematches (bounded backtracking,
 * which is exact for realistic field sizes). Odd fields leave the lowest
 * unpaired team out.
 */
export function perfectMatching(teamIds: string[], forbidden: [string, string][] = []): { matches: [string, string][]; unmatched: string[] } {
  const teams = [...new Set((Array.isArray(teamIds) ? teamIds : []).filter(Boolean))].slice(0, 20);
  const blocked = new Set(forbidden.map(([a, b]) => [a, b].sort().join('~')));
  const isBlocked = (a: string, b: string) => blocked.has([a, b].sort().join('~'));
  let attempts = 0;
  const search = (remaining: string[]): [string, string][] | null => {
    attempts += 1;
    if (attempts > 20000) return null;
    if (!remaining.length) return [];
    const [first, ...rest] = remaining;
    for (let index = 0; index < rest.length; index += 1) {
      if (isBlocked(first, rest[index])) continue;
      const solved = search(rest.filter((_, position) => position !== index));
      if (solved) return [[first, rest[index]], ...solved];
    }
    return null;
  };
  if (teams.length % 2 === 0) {
    const solved = search(teams);
    return solved ? { matches: solved, unmatched: [] } : { matches: [], unmatched: teams };
  }
  for (let index = teams.length - 1; index >= 0; index -= 1) {
    const solved = search(teams.filter((_, position) => position !== index));
    if (solved) return { matches: solved, unmatched: [teams[index]] };
  }
  return { matches: [], unmatched: teams };
}

// ---- Round pairing engine ---------------------------------------------------
// Deterministic power pairing for a live round. It layers tournament metadata
// (drops, late entries, iron persons, swings, institutions), bye rotation,
// judge conflict screening and position (side) balance on top of the Swiss /
// blossom matching in math/swissPairing.ts. Every sort has an explicit
// tie-breaker and nothing uses Math.random, so the same inputs always produce
// the same draw.

/** Supported room layouts. Only BP seats four teams; the other formats are two-team rooms. */
export type DebateFormat = 'bp' | 'wsdc' | 'pf' | 'ld';

export type Position = 'Government' | 'Opposition' | 'OG' | 'OO' | 'CG' | 'CO';

/** Rounds spent in each position, carried between rounds. */
export type PositionCounts = Partial<Record<Position, number>>;

export const ROOM_SIZE: Record<DebateFormat, number> = { bp: 4, wsdc: 2, pf: 2, ld: 2 };

export const BP_POSITIONS: readonly Position[] = ['OG', 'OO', 'CG', 'CO'];
export const TWO_TEAM_POSITIONS: readonly Position[] = ['Government', 'Opposition'];

/** Government-bench rounds: WSDC Government, or BP's OG + CG. */
export function governmentRounds(counts: PositionCounts = {}): number {
  return (counts.Government ?? 0) + (counts.OG ?? 0) + (counts.CG ?? 0);
}

/** Opposition-bench rounds: WSDC Opposition, or BP's OO + CO. */
export function oppositionRounds(counts: PositionCounts = {}): number {
  return (counts.Opposition ?? 0) + (counts.OO ?? 0) + (counts.CO ?? 0);
}

/**
 * Government minus Opposition rounds. The pairing engine keeps |delta| <= 1
 * for every team whenever the field's history makes it possible.
 */
export function positionDelta(counts: PositionCounts = {}): number {
  return governmentRounds(counts) - oppositionRounds(counts);
}

/** Immutably fold one round of seats into a team's position history. */
export function recordPositions(counts: PositionCounts | undefined, positions: readonly Position[]): PositionCounts {
  const next: PositionCounts = { ...(counts ?? {}) };
  for (const position of positions) next[position] = (next[position] ?? 0) + 1;
  return next;
}

// ---- Judge metadata and conflict screening ---------------------------------

export type JudgeConflictReason = 'unavailable' | 'self' | 'declared' | 'prior-round' | 'institution' | 'club';

/** Judge metadata. Institution/team conflicts are hard, exactly like Tabbycat. */
export type JudgeProfile = {
  id: string;
  name?: string;
  institution?: string;
  club?: string;
  /** Team ids the judge must never judge (coaching, family, declared). */
  conflicts?: string[];
  /** Team ids the judge has already judged: a prior-round conflict. */
  judgedTeams?: string[];
  /** False removes the judge from this round entirely. */
  available?: boolean;
};

const normId = (value: unknown): string => String(value ?? '').trim().toLowerCase();

/**
 * Hard conflict-of-interest predicate. Returns null when the judge may take
 * the room, otherwise the reason. A judge never sits in a room containing a
 * team from their own institution or club, a team they declared a conflict
 * with, a team they already judged, or themselves.
 */
export function judgeConflict(judge: JudgeProfile, teams: TournamentTeam[]): JudgeConflictReason | null {
  if (!judge || judge.available === false) return 'unavailable';
  const declared = new Set((judge.conflicts ?? []).map(normId));
  const judged = new Set((judge.judgedTeams ?? []).map(normId));
  const judgeInstitution = normId(judge.institution);
  const judgeClub = normId(judge.club);
  for (const team of Array.isArray(teams) ? teams : []) {
    const id = normId(team?.id);
    if (!id) continue;
    if (id === normId(judge.id)) return 'self';
    if (declared.has(id)) return 'declared';
    if (judged.has(id)) return 'prior-round';
    const institution = normId(team.institution);
    const club = normId(team.club);
    if (judgeInstitution && (judgeInstitution === institution || judgeInstitution === club)) return 'institution';
    if (judgeClub && (judgeClub === institution || judgeClub === club)) return 'club';
  }
  return null;
}

// ---- pairRound --------------------------------------------------------------

export type PairRoundOptions = {
  /** 1-based round number, recorded on byes and returned with the draw. */
  round?: number;
  /** Room layout (default 'wsdc'). */
  format?: DebateFormat;
  /** Team metadata; overrides the metadata carried on the standings rows. */
  teams?: TournamentTeam[];
  /** Seat history keyed by team id (see PositionCounts). */
  positions?: Record<string, PositionCounts>;
  /** Rounds each team has already had a bye, keyed by team id. */
  byes?: Record<string, number[]>;
  /** Available judges. A room with no legal judge is left unassigned (null). */
  judges?: JudgeProfile[];
  /** Judges per room (default 1). */
  judgesPerRoom?: number;
  /**
   * Seat swing teams to fill missing seats instead of giving byes (default
   * true). A swing is never given a bye.
   */
  pullUp?: boolean;
};

export type RoundPairing = Pairing & {
  /**
   * Teams in seat order; `positions[i]` is the seat of `teams[i]`. In BP
   * `government`/`opposition` hold the opening seats (OG/OO) and this array
   * carries the whole room.
   */
  teams: string[];
  /** Seat labels: Government/Opposition, or OG/OO/CG/CO for BP. */
  positions: Position[];
  /** Panel seats in order; a null seat could not be filled without a conflict. */
  judges: (string | null)[];
  /** First panel seat (the chair), or null when the room is unassigned. */
  judge: string | null;
};

export type ByeRecord = { team: string; round: number };

export type PairRoundResult = Omit<PairingResult, 'pairings'> & {
  round: number;
  pairings: RoundPairing[];
  bye: string | null;
  /** Every bye given this round, with its round number. */
  byes: ByeRecord[];
  /**
   * A bye is recorded as a bye, never as a win: this engine does not touch the
   * standings. Tabs that award a bye win must add it explicitly.
   */
  byeCountsAsWin: false;
  /** The bye history merged with this round, ready to pass back next round. */
  byeHistory: Record<string, number[]>;
  /** Team ids seated in rooms this round (byes excluded). */
  field: string[];
  /** Teams the matching could not seat (only when constraints make it impossible). */
  unpaired: string[];
  warnings: string[];
  /** Worst |Government - Opposition| after assigning seats; 0-1 is balanced. */
  maxSideImbalance: number;
  sideBalanced: boolean;
};

function metadataFromStanding(row: TeamStanding): TournamentTeam {
  const meta: TournamentTeam = { id: row.team, name: row.name };
  if (row.club !== undefined) meta.club = row.club;
  if (row.institution !== undefined) meta.institution = row.institution;
  if (row.dropped !== undefined) meta.dropped = row.dropped;
  if (row.lateEntry !== undefined) meta.lateEntry = row.lateEntry;
  if (row.ironPerson !== undefined) meta.ironPerson = row.ironPerson;
  if (row.swing !== undefined) meta.swing = row.swing;
  return meta;
}

function mergeTeam(base: TournamentTeam, patch: TournamentTeam): TournamentTeam {
  const merged: TournamentTeam = { id: patch.id, name: patch.name ?? base.name };
  const club = patch.club ?? base.club;
  if (club !== undefined) merged.club = club;
  const institution = patch.institution ?? base.institution;
  if (institution !== undefined) merged.institution = institution;
  const dropped = patch.dropped ?? base.dropped;
  if (dropped !== undefined) merged.dropped = dropped;
  const lateEntry = patch.lateEntry ?? base.lateEntry;
  if (lateEntry !== undefined) merged.lateEntry = lateEntry;
  const ironPerson = patch.ironPerson ?? base.ironPerson;
  if (ironPerson !== undefined) merged.ironPerson = ironPerson;
  const swing = patch.swing ?? base.swing;
  if (swing !== undefined) merged.swing = swing;
  return merged;
}

function resolveMetadata(rows: TeamStanding[], teams?: TournamentTeam[]): Map<string, TournamentTeam> {
  const map = new Map<string, TournamentTeam>();
  for (const row of rows) map.set(row.team, metadataFromStanding(row));
  for (const team of Array.isArray(teams) ? teams : []) {
    if (!team || !String(team.id ?? '').trim()) continue;
    const id = String(team.id).trim();
    map.set(id, mergeTeam(map.get(id) ?? { id, name: id }, { ...team, id }));
  }
  return map;
}

function normaliseByeHistory(byes?: Record<string, number[]>): Record<string, number[]> {
  const result: Record<string, number[]> = {};
  for (const [team, rounds] of Object.entries(byes ?? {})) {
    const cleaned = [...new Set((Array.isArray(rounds) ? rounds : []).map(Number).filter(value => Number.isFinite(value) && value > 0))]
      .sort((left, right) => left - right);
    if (cleaned.length) result[team] = cleaned;
  }
  return result;
}

const isGovernmentSeat = (seat: Position): boolean => seat === 'Government' || seat === 'OG' || seat === 'CG';

/** Cost of giving `team` `seat`: hard-ish violation first, then |delta|, then seat variety. */
function seatCost(team: string, seat: Position, positions: Record<string, PositionCounts>): number {
  const counts = positions[team] ?? {};
  const next = positionDelta(counts) + (isGovernmentSeat(seat) ? 1 : -1);
  const violation = Math.max(0, Math.abs(next) - 1);
  return violation * 1_000_000 + Math.abs(next) * 100 + (counts[seat] ?? 0);
}

/** Every ordering of the four BP seats, generated once in lexicographic order. */
const SEAT_PERMUTATIONS: readonly (readonly number[])[] = (() => {
  const result: number[][] = [];
  const walk = (prefix: number[], rest: number[]): void => {
    if (!rest.length) { result.push(prefix); return; }
    rest.forEach((value, index) => walk([...prefix, value], rest.filter((_, position) => position !== index)));
  };
  walk([], [0, 1, 2, 3]);
  return result;
})();

/** Cheapest OG/OO/CG/CO assignment for a BP room (24 permutations, deterministic ties). */
function assignBpPositions(teams: string[], positions: Record<string, PositionCounts>): Position[] {
  const seats = BP_POSITIONS;
  if (teams.length !== seats.length) {
    // Defensive: a partial room gets the cheapest free seat for each team.
    const used = new Set<number>();
    return teams.map(team => {
      let bestIndex = 0;
      let bestCost = Infinity;
      seats.forEach((seat, index) => {
        if (used.has(index)) return;
        const cost = seatCost(team, seat, positions);
        if (cost < bestCost) { bestCost = cost; bestIndex = index; }
      });
      used.add(bestIndex);
      return seats[bestIndex] ?? 'OG';
    });
  }
  let best: Position[] = [...seats];
  let bestCost = Infinity;
  for (const permutation of SEAT_PERMUTATIONS) {
    let cost = 0;
    for (let index = 0; index < seats.length; index += 1) cost += seatCost(teams[index], seats[permutation[index]], positions);
    if (cost < bestCost) {
      bestCost = cost;
      best = permutation.map(index => seats[index]);
    }
  }
  return best;
}

function orientTwoTeam(first: string, second: string, positions: Record<string, PositionCounts>): [string, string] {
  const firstGovernment = seatCost(first, 'Government', positions) + seatCost(second, 'Opposition', positions);
  const secondGovernment = seatCost(second, 'Government', positions) + seatCost(first, 'Opposition', positions);
  return firstGovernment <= secondGovernment ? [first, second] : [second, first];
}

/** Re-pair two-team rooms by swapping partners while that improves side balance and stays rematch-free. */
function improveTwoTeamSides(pairs: [string, string][], positions: Record<string, PositionCounts>, hasMet: (first: string, second: string) => boolean): [string, string][] {
  const rooms = pairs.map(([first, second]) => orientTwoTeam(first, second, positions));
  const cost = (room: [string, string]): number => seatCost(room[0], 'Government', positions) + seatCost(room[1], 'Opposition', positions);
  for (let pass = 0; pass < 8; pass += 1) {
    let bestGain = 0;
    let bestMove: { left: number; right: number; leftPair: [string, string]; rightPair: [string, string] } | null = null;
    for (let left = 0; left < rooms.length; left += 1) {
      for (let right = left + 1; right < rooms.length; right += 1) {
        const before = cost(rooms[left]) + cost(rooms[right]);
        const recombinations: [[string, string], [string, string]][] = [
          [orientTwoTeam(rooms[left][0], rooms[right][1], positions), orientTwoTeam(rooms[right][0], rooms[left][1], positions)],
          [orientTwoTeam(rooms[left][0], rooms[right][0], positions), orientTwoTeam(rooms[left][1], rooms[right][1], positions)],
        ];
        for (const [leftPair, rightPair] of recombinations) {
          if (hasMet(leftPair[0], leftPair[1]) || hasMet(rightPair[0], rightPair[1])) continue;
          const gain = before - (cost(leftPair) + cost(rightPair));
          if (gain > bestGain + 1e-9) {
            bestGain = gain;
            bestMove = { left, right, leftPair, rightPair };
          }
        }
      }
    }
    if (!bestMove) break;
    rooms[bestMove.left] = bestMove.leftPair;
    rooms[bestMove.right] = bestMove.rightPair;
  }
  return rooms;
}

type RoomContext = {
  positions: Record<string, PositionCounts>;
  rankOf: Map<string, number>;
  hasMet: (first: string, second: string) => boolean;
};

/**
 * Combine rematch-free Swiss pairs into BP rooms with a minimum-cost perfect
 * matching over the pairs: combining two pairs costs repeats (dominant), bench
 * excess, then seat balance. Since every pair holds at most one team per bench
 * (the matching forbids same-sign pairs), a room assembled this way can never
 * hold three teams that need the same bench.
 */
function assembleBpRooms(pairs: [string, string][], context: RoomContext): string[][] {
  if (pairs.length <= 1) return pairs.map(pair => [...pair]);
  const cost = (first: number, second: number): number => {
    const metrics = bpRoomMetrics([...pairs[first], ...pairs[second]], context);
    return metrics.rematches * 1_000_000 + metrics.excess * 1_000 + metrics.seat;
  };
  const matching = minWeightMaxMatching(pairs.length, cost, { exactLimit: 16 });
  const rooms: string[][] = [];
  const used = new Set<number>();
  for (const [first, second] of matching?.pairs ?? []) {
    rooms.push([...pairs[first], ...pairs[second]]);
    used.add(first);
    used.add(second);
  }
  // Defensive: an odd pair count leaves a partial room.
  for (let index = 0; index < pairs.length; index += 1) if (!used.has(index)) rooms.push([...pairs[index]]);
  return rooms;
}

type RoomMetrics = { rematches: number; excess: number; seat: number };

function bpRoomMetrics(teams: string[], context: RoomContext): RoomMetrics {
  const rematches = roomRematchCount(teams, context.hasMet);
  const signs = teams.map(team => Math.sign(positionDelta(context.positions[team] ?? {})));
  const excess = [1, -1].reduce((total, sign) => total + Math.max(0, signs.filter(value => value === sign).length - 2), 0);
  const seats = assignBpPositions(teams, context.positions);
  const seat = teams.reduce((total, team, index) => total + seatCost(team, seats[index], context.positions), 0);
  return { rematches, excess, seat };
}

/**
 * Local-search repair of BP rooms. A swap is only taken when it does not
 * increase repeat matchups AND does not increase bench excess (a room holding
 * three teams that all need the same bench); within that Pareto rule it
 * improves rematches first, then side seats, then seat variety. Deterministic:
 * the first strictly-best move wins ties.
 */
function improveBpRooms(initial: string[][], context: RoomContext): string[][] {
  const rooms = initial.map(teams => [...teams]);
  const cache = new Map<string, RoomMetrics>();
  const metricsOf = (teams: string[]): RoomMetrics => {
    const key = JSON.stringify(teams);
    const cached = cache.get(key);
    if (cached !== undefined) return cached;
    const value = bpRoomMetrics(teams, context);
    cache.set(key, value);
    return value;
  };
  for (let pass = 0; pass < 6; pass += 1) {
    let bestGain = 0;
    let bestMove: { left: number; right: number; x: number; y: number } | null = null;
    for (let left = 0; left < rooms.length; left += 1) {
      for (let right = left + 1; right < rooms.length; right += 1) {
        const beforeLeft = metricsOf(rooms[left]);
        const beforeRight = metricsOf(rooms[right]);
        const beforeRematches = beforeLeft.rematches + beforeRight.rematches;
        const beforeExcess = beforeLeft.excess + beforeRight.excess;
        const beforeSeat = beforeLeft.seat + beforeRight.seat;
        for (let x = 0; x < rooms[left].length; x += 1) {
          for (let y = 0; y < rooms[right].length; y += 1) {
            const candidateLeft = [...rooms[left]];
            const candidateRight = [...rooms[right]];
            [candidateLeft[x], candidateRight[y]] = [candidateRight[y], candidateLeft[x]];
            const afterLeft = metricsOf(candidateLeft);
            const afterRight = metricsOf(candidateRight);
            const afterRematches = afterLeft.rematches + afterRight.rematches;
            const afterExcess = afterLeft.excess + afterRight.excess;
            // Pareto rule: never trade one invariant for the other.
            if (afterRematches > beforeRematches || afterExcess > beforeExcess) continue;
            const gain = (beforeRematches - afterRematches) * 1_000_000_000
              + (beforeExcess - afterExcess) * 1_000_000
              + (beforeSeat - (afterLeft.seat + afterRight.seat));
            if (gain > bestGain + 1e-9) {
              bestGain = gain;
              bestMove = { left, right, x, y };
            }
          }
        }
      }
    }
    if (!bestMove) break;
    const { left, right, x, y } = bestMove;
    [rooms[left][x], rooms[right][y]] = [rooms[right][y], rooms[left][x]];
  }
  return rooms;
}

function roomRematchCount(teams: string[], hasMet: (first: string, second: string) => boolean): number {
  let total = 0;
  for (let first = 0; first < teams.length; first += 1) {
    for (let second = first + 1; second < teams.length; second += 1) if (hasMet(teams[first], teams[second])) total += 1;
  }
  return total;
}

/**
 * Redistribute BP teams so no room holds three teams wanting the same bench.
 * A team sitting on +1 can only take Opposition and a team on -1 only
 * Government, so a room with three of one sign cannot keep everybody within
 * |Government - Opposition| <= 1. Surplus teams are swapped into rooms that
 * are short of that sign, nearest room first, and only when the swap does not
 * add a repeat matchup.
 */
function repairBpRooms(initial: string[][], context: RoomContext): string[][] {
  const rooms = initial.map(teams => [...teams]);
  const signOf = (team: string): number => Math.sign(positionDelta(context.positions[team] ?? {}));
  const countSign = (teams: string[], sign: number): number => teams.filter(team => signOf(team) === sign).length;
  for (let pass = 0; pass < 8; pass += 1) {
    let changed = false;
    for (const sign of [1, -1]) {
      for (let index = 0; index < rooms.length; index += 1) {
        while (countSign(rooms[index], sign) > 2) {
          const surplus = rooms[index].find(team => signOf(team) === sign);
          if (!surplus) break;
          let done = false;
          const targets = rooms
            .map((teams, target) => ({ target, deficit: 2 - countSign(teams, sign) }))
            .filter(row => row.target !== index && row.deficit > 0)
            .sort((left, right) => Math.abs(left.target - index) - Math.abs(right.target - index) || left.target - right.target);
          for (const { target } of targets) {
            for (let position = 0; position < rooms[target].length && !done; position += 1) {
              const incoming = rooms[target][position];
              if (signOf(incoming) === sign) continue;
              const left = rooms[index].map(team => (team === surplus ? incoming : team));
              const right = rooms[target].map(team => (team === incoming ? surplus : team));
              if (roomRematchCount(left, context.hasMet) > roomRematchCount(rooms[index], context.hasMet)) continue;
              if (roomRematchCount(right, context.hasMet) > roomRematchCount(rooms[target], context.hasMet)) continue;
              rooms[index] = left;
              rooms[target] = right;
              done = true;
              changed = true;
            }
            if (done) break;
          }
          if (!done) break;
        }
      }
    }
    if (!changed) break;
  }
  return rooms;
}

function assignJudgePanels(rooms: string[][], judges: JudgeProfile[], metadata: Map<string, TournamentTeam>, perRoom: number): (string | null)[][] {
  const ordered = judges
    .filter(judge => judge && String(judge.id ?? '').trim() && judge.available !== false)
    .map(judge => ({ ...judge, id: String(judge.id).trim() }))
    .sort((left, right) => left.id.localeCompare(right.id));
  const seated = new Set<string>();
  return rooms.map(teams => {
    const roomTeams = teams.map(id => metadata.get(id) ?? { id, name: id });
    const panel: (string | null)[] = [];
    for (let seat = 0; seat < perRoom; seat += 1) {
      const pick = ordered.find(judge => !seated.has(judge.id) && !panel.includes(judge.id) && judgeConflict(judge, roomTeams) === null);
      if (pick) seated.add(pick.id);
      panel.push(pick?.id ?? null);
    }
    return panel;
  });
}

/**
 * Pair one round from a ranked tab.
 *
 * - Dropped teams are excluded. Late entries are included once the caller has
 *   added them to the tab (with zero rounds) and are then moved to the bottom.
 * - An odd field (or, in BP, the remainder after filling rooms) receives byes.
 *   The bye goes to the lowest-ranked team that has not had one, is recorded
 *   with its round (`byes`, `byeHistory`) and is excluded from pairing. A bye
 *   is never given to a swing team while any other team could take it. A bye
 *   does NOT count as a win here (`byeCountsAsWin: false`) - award points
 *   explicitly if the tab policy does.
 * - Iron-person and swing teams are paired without rematch restrictions;
 *   available swing teams fill missing seats instead of byes (pull-up).
 * - Judges are seated only where `judgeConflict` is null; otherwise the room
 *   is left unassigned (null).
 * - Seats keep |Government - Opposition| <= 1 wherever the history allows it.
 *
 * Deterministic: no randomness and every sort has an explicit tie-breaker.
 */
export function pairRound(standings: TeamStanding[], options: PairRoundOptions = {}): PairRoundResult {
  const round = Math.max(1, Math.round(options.round ?? 1));
  const format = options.format ?? 'wsdc';
  const roomSize = ROOM_SIZE[format];
  const warnings: string[] = [];
  const rows = (Array.isArray(standings) ? standings : []).filter(row => row && String(row.team ?? '').trim());
  const metadata = resolveMetadata(rows, options.teams);
  const byeHistory = normaliseByeHistory(options.byes);
  const positions = options.positions ?? {};

  // Ranking order: the caller's standings order, dropped teams removed and
  // late entries moved to the bottom of the tab.
  // A team only enters the field through the standings: a late entry must be
  // added there (with zero rounds) by the caller, so the engine always has its
  // opponent history. Metadata alone never invents an entrant.
  const ranked: string[] = [];
  const seen = new Set<string>();
  for (const row of rows) if (!seen.has(row.team)) { seen.add(row.team); ranked.push(row.team); }
  const active = ranked.filter(id => metadata.get(id)?.dropped !== true);
  const late = active.filter(id => metadata.get(id)?.lateEntry === true);
  const lateSet = new Set(late);
  const ordered = [...active.filter(id => !lateSet.has(id)), ...late];

  // Swing teams are fillers: seat only as many as it takes to remove byes.
  const real = ordered.filter(id => metadata.get(id)?.swing !== true);
  const swings = ordered.filter(id => metadata.get(id)?.swing === true);
  const swingOnly = real.length === 0;
  let seatedSwings = 0;
  if (swingOnly) {
    seatedSwings = swings.length;
  } else if (options.pullUp !== false && swings.length) {
    let bestRemainder = real.length % roomSize;
    for (let count = 1; count <= swings.length; count += 1) {
      const remainder = (real.length + count) % roomSize;
      if (remainder < bestRemainder) { bestRemainder = remainder; seatedSwings = count; }
    }
  }
  const participants = [...real, ...swings.slice(0, seatedSwings)];
  const rankOf = new Map(participants.map((id, index) => [id, index]));

  const byeCount = participants.length % roomSize;
  const byeCandidates = participants
    .filter(id => swingOnly || metadata.get(id)?.swing !== true)
    .sort((left, right) =>
      (byeHistory[left]?.length ?? 0) - (byeHistory[right]?.length ?? 0)
      || Number(metadata.get(left)?.ironPerson === true) - Number(metadata.get(right)?.ironPerson === true)
      || (rankOf.get(right) ?? 0) - (rankOf.get(left) ?? 0)
      || left.localeCompare(right));
  let byesTaken = byeCandidates.slice(0, byeCount);

  // Side balance is a hard invariant in BP: a bye keeps its team's delta, so a
  // bye on a +1 team can leave one bench over-subscribed. When the documented
  // bye would make |delta| <= 1 impossible, the bye rotates to the next
  // eligible team and the move is reported.
  const keepsBalance = (byeTeams: string[]): boolean => {
    if (roomSize !== 4) return true;
    const byeSet = new Set(byeTeams);
    const remaining = participants.filter(id => !byeSet.has(id));
    const roomCount = remaining.length / 4;
    let plus = 0;
    let minus = 0;
    for (const id of remaining) {
      const delta = positionDelta(positions[id] ?? {});
      if (delta > 0) plus += 1;
      else if (delta < 0) minus += 1;
    }
    return plus <= roomCount * 2 && minus <= roomCount * 2;
  };
  if (byeCount && !keepsBalance(byesTaken)) {
    const alternatives = byeCandidates.slice(byeCount);
    let repaired = false;
    for (const alternative of alternatives) {
      for (let index = byesTaken.length - 1; index >= 0 && !repaired; index -= 1) {
        // Never give the moved bye to a team that has had more byes already.
        if ((byeHistory[alternative]?.length ?? 0) > (byeHistory[byesTaken[index]]?.length ?? 0)) continue;
        const candidate = byesTaken.map((team, position) => (position === index ? alternative : team));
        if (keepsBalance(candidate)) {
          byesTaken = candidate;
          repaired = true;
        }
      }
      if (repaired) break;
    }
    if (repaired) warnings.push('A bye moved one place to keep |Government - Opposition| <= 1 for every team.');
  }
  const byeSet = new Set(byesTaken);
  const field = participants.filter(id => !byeSet.has(id));

  const rowById = new Map(rows.map(row => [row.team, row]));
  const relaxed = (id: string): boolean => metadata.get(id)?.ironPerson === true || metadata.get(id)?.swing === true;
  const entrants = field.map(id => {
    const row = rowById.get(id);
    const counts = positions[id] ?? {};
    return {
      id,
      points: row?.wins ?? 0,
      speakerPoints: row?.points ?? 0,
      propCount: governmentRounds(counts),
      oppCount: oppositionRounds(counts),
      pastOpponents: relaxed(id) ? [] : (row?.opponents ?? []).filter(opponent => opponent !== id && !relaxed(opponent)),
      hadBye: (byeHistory[id]?.length ?? 0) > 0,
    };
  });
  // A pair of two +1 teams (or two -1 teams) cannot be seated without pushing
  // one of them to ±2, so those pairs are hard conflicts in the matching. In BP
  // this also caps every pair at one team per bench, which caps every room at
  // two. They are relaxed only if that leaves somebody unpaired.
  const sideConflicts: [string, string][] = [];
  for (let first = 0; first < field.length; first += 1) {
    for (let second = first + 1; second < field.length; second += 1) {
      const a = positionDelta(positions[field[first]] ?? {});
      const b = positionDelta(positions[field[second]] ?? {});
      if ((a > 0 && b > 0) || (a < 0 && b < 0)) sideConflicts.push([field[first], field[second]]);
    }
  }
  let solved = field.length >= 2
    ? swissPair(entrants, { avoidRematches: true, conflicts: sideConflicts })
    : { pairs: [], bye: null, unpaired: field, totalCost: 0, optimal: true, method: 'exact' as const, warnings: [] as string[] };
  if (field.length >= 2 && sideConflicts.length && solved.unpaired.length) {
    solved = swissPair(entrants, { avoidRematches: true });
    warnings.push('Side balance had to yield to a complete draw; a team may exceed |Government - Opposition| 1.');
  }
  warnings.push(...solved.warnings);
  const pairs: [string, string][] = solved.pairs.map(pair => [pair.prop, pair.opp]);

  const hasMet = (first: string, second: string): boolean => {
    if (relaxed(first) || relaxed(second)) return false;
    return (rowById.get(first)?.opponents ?? []).includes(second) || (rowById.get(second)?.opponents ?? []).includes(first);
  };

  let roomTeams: string[][];
  if (roomSize === 4) {
    const context: RoomContext = { positions, rankOf, hasMet };
    const hasExcess = (groups: string[][]): boolean => groups.some(teams => {
      const signs = teams.map(team => Math.sign(positionDelta(positions[team] ?? {})));
      return signs.filter(sign => sign > 0).length > 2 || signs.filter(sign => sign < 0).length > 2;
    });
    let repaired = assembleBpRooms(pairs, context);
    if (hasExcess(repaired)) repaired = repairBpRooms(repaired, context);
    if (repaired.some(teams => roomRematchCount(teams, hasMet) > 0)) repaired = improveBpRooms(repaired, context);
    if (hasExcess(repaired)) repaired = repairBpRooms(repaired, context);
    roomTeams = repaired;
  } else {
    roomTeams = improveTwoTeamSides(pairs, positions, hasMet);
  }

  const rooms = roomTeams.map(teams => ({
    teams,
    positions: roomSize === 4 ? assignBpPositions(teams, positions) : [...TWO_TEAM_POSITIONS],
  }));

  const perRoom = Math.max(1, Math.min(5, Math.round(options.judgesPerRoom ?? 1)));
  const panels = assignJudgePanels(rooms.map(room => room.teams), Array.isArray(options.judges) ? options.judges : [], metadata, perRoom);

  const pairings: RoundPairing[] = rooms.map((room, index) => {
    const panel = panels[index] ?? [];
    return {
      room: index + 1,
      government: room.teams[0] ?? '',
      opposition: room.teams[1] ?? '',
      teams: room.teams,
      positions: room.positions,
      judges: panel,
      judge: panel.find(id => id !== null) ?? null,
    };
  });

  const byeRecords: ByeRecord[] = byesTaken.map(team => ({ team, round }));
  const nextByeHistory: Record<string, number[]> = { ...byeHistory };
  for (const record of byeRecords) {
    nextByeHistory[record.team] = [...(nextByeHistory[record.team] ?? []), round].sort((left, right) => left - right);
  }

  const deltas = new Map<string, number>();
  for (const id of participants) deltas.set(id, positionDelta(positions[id] ?? {}));
  for (const room of rooms) {
    room.teams.forEach((team, index) => {
      const seat = room.positions[index];
      if (!seat) return;
      deltas.set(team, (deltas.get(team) ?? 0) + (isGovernmentSeat(seat) ? 1 : -1));
    });
  }
  const imbalance = [...deltas.values()].map(value => Math.abs(value));
  const maxSideImbalance = imbalance.length ? Math.max(...imbalance) : 0;
  if (maxSideImbalance > 1) warnings.push(`Side history could not be balanced to |Government - Opposition| <= 1 for every team (worst ${maxSideImbalance}).`);
  if (byeRecords.length && byeRecords.every(record => (byeHistory[record.team]?.length ?? 0) > 0)) {
    warnings.push('Every team eligible for a bye has already had one; the bye repeated.');
  }

  return {
    round,
    pairings,
    bye: byeRecords[0]?.team ?? null,
    byes: byeRecords,
    byeCountsAsWin: false,
    byeHistory: nextByeHistory,
    field: rooms.flatMap(room => room.teams),
    unpaired: [...solved.unpaired],
    warnings,
    maxSideImbalance,
    sideBalanced: maxSideImbalance <= 1,
  };
}

// Tournament tabulation for British Parliamentary (four-team rooms) and the
// two-team formats (WSDC / AP / PF / LD). Everything here is pure: junk input
// (empty fields, NaN, negatives) is normalised into a bounded table instead of
// throwing, and every tie-break ends in a stable hash so repeated calls agree.

export type BpPosition = 'OG' | 'OO' | 'CG' | 'CO';

export type BpTeamResult = {
  team: string;
  /** 1..4, best to worst in the room. */
  rank: number;
  /** Speaker points, one entry per speaker. */
  speakerPoints?: number[];
  position?: BpPosition;
};

export type BpRoomResult = {
  round: number;
  room?: number | string;
  teams: BpTeamResult[];
};

export type BpStanding = {
  team: string;
  teamPoints: number;
  rounds: number;
  speakerTotal: number;
  /** Mean after dropping the best and worst score once there are 4+ scores. */
  trimmedMean: number;
  firsts: number;
  seconds: number;
  thirds: number;
  fourths: number;
  opponents: string[];
  seed: number;
  rank: number;
};

export type BpStandingsOptions = { seed?: number };

export type BpPairingTeam = { team: string; position: BpPosition };
export type BpRoom = { room: number; teams: BpPairingTeam[] };
export type BpPairingResult = { round: number; rooms: BpRoom[]; sittingOut: string[] };

export type BpPairOptions = {
  round?: number;
  avoidRematches?: boolean;
  /** Position history per team, used to keep each team's seats balanced. */
  positionCounts?: Record<string, Partial<Record<BpPosition, number>>>;
};

export type TwoTeamSide = 'prop' | 'opp';

export type TwoTeamResult = {
  round: number;
  team: string;
  opponent: string;
  side: TwoTeamSide;
  won: boolean;
  speakerPoints: number;
};

export type TwoTeamStanding = {
  team: string;
  wins: number;
  ballots: number;
  speakerTotal: number;
  /** Speaker total minus the average opponent speaker total, clamped at 0. */
  adjustedSpeaker: number;
  buchholz: number;
  sideBalance: { prop: number; opp: number };
  opponents: string[];
  seed: number;
};

export type TwoTeamTeam = string | { id: string };

export type TwoTeamPairing = { room: number; prop: string; opp: string };
export type TwoTeamPairingResult = { round: number; pairings: TwoTeamPairing[]; bye: string | null };

export type TwoTeamPairOptions = { round?: number; byesTaken?: readonly string[]; avoidRematches?: boolean };

const BP_POSITIONS: BpPosition[] = ['OG', 'OO', 'CG', 'CO'];

function finite(value: unknown, fallback = 0): number {
  const number = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(number) ? number : fallback;
}

function boundedPoints(value: unknown): number {
  return Math.max(0, finite(value));
}

function cleanId(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function opponentIds(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((id): id is string => typeof id === 'string' && id.length > 0) : [];
}

/** FNV-1a over UTF-16 code units: stable across runs and platforms. */
export function stableHash(text: string): number {
  let hash = 0x811c9dc5;
  const input = String(text ?? '');
  for (let index = 0; index < input.length; index += 1) {
    hash ^= input.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

/** A team's deterministic tie-break seed, optionally salted by a numeric seed. */
export function teamSeed(team: string, seed = 0): number {
  return stableHash(`${String(team ?? '')}#${Number.isFinite(seed) ? Math.trunc(seed) : 0}`);
}

function validBpRank(rank: number): number | null {
  if (!Number.isFinite(rank)) return null;
  const seat = Math.round(rank);
  return seat >= 1 && seat <= 4 ? seat : null;
}

/** British Parliamentary team points: 1st = 3, 2nd = 2, 3rd = 1, 4th = 0. */
export function bpTeamPoints(rank: number): number {
  const seat = validBpRank(rank);
  return seat === null ? 0 : 4 - seat;
}

function speakerScores(value: unknown): number[] {
  const raw = Array.isArray(value) ? value : value === undefined || value === null ? [] : [value];
  return raw.map(boundedPoints);
}

function meanScores(scores: readonly number[]): number {
  if (scores.length === 0) return 0;
  if (scores.length < 4) return scores.reduce((total, score) => total + score, 0) / scores.length;
  const sorted = [...scores].sort((first, second) => first - second);
  const kept = sorted.slice(1, -1);
  return kept.reduce((total, score) => total + score, 0) / kept.length;
}

function headToHeadKey(winner: string, loser: string): string {
  return `${winner}\u0000${loser}`;
}

export function computeBpStandings(results: readonly BpRoomResult[], options: BpStandingsOptions = {}): BpStanding[] {
  type Row = {
    team: string;
    teamPoints: number;
    rounds: number;
    scores: number[];
    counts: number[];
    opponents: string[];
    opponentSet: Set<string>;
  };
  const rows = new Map<string, Row>();
  const headToHead = new Map<string, number>();
  const extraSeed = finite(options.seed, 0);
  const get = (team: string): Row => {
    let row = rows.get(team);
    if (!row) {
      row = { team, teamPoints: 0, rounds: 0, scores: [], counts: [0, 0, 0, 0], opponents: [], opponentSet: new Set() };
      rows.set(team, row);
    }
    return row;
  };
  for (const room of Array.isArray(results) ? results : []) {
    const entries = new Map<string, BpTeamResult>();
    for (const entry of Array.isArray(room?.teams) ? room.teams : []) {
      const team = cleanId(entry?.team);
      if (team && !entries.has(team)) entries.set(team, entry);
    }
    const seated = [...entries.entries()];
    for (const [team, entry] of seated) {
      const row = get(team);
      row.rounds += 1;
      row.teamPoints += bpTeamPoints(entry.rank);
      const seat = validBpRank(entry.rank);
      if (seat !== null) row.counts[seat - 1] += 1;
      row.scores.push(...speakerScores(entry.speakerPoints));
      for (const [other] of seated) {
        if (other === team || row.opponentSet.has(other)) continue;
        row.opponentSet.add(other);
        row.opponents.push(other);
      }
    }
    // Only decisive meetings count toward head-to-head.
    for (const [team, entry] of seated) {
      const seat = validBpRank(entry.rank);
      if (seat === null) continue;
      for (const [other, otherEntry] of seated) {
        if (other === team) continue;
        const otherSeat = validBpRank(otherEntry.rank);
        if (otherSeat === null || otherSeat === seat) continue;
        if (seat < otherSeat) {
          const key = headToHeadKey(team, other);
          headToHead.set(key, (headToHead.get(key) ?? 0) + 1);
        }
      }
    }
  }
  const table: BpStanding[] = [...rows.values()].map(row => ({
    team: row.team,
    teamPoints: row.teamPoints,
    rounds: row.rounds,
    speakerTotal: row.scores.reduce((total, score) => total + score, 0),
    trimmedMean: meanScores(row.scores),
    firsts: row.counts[0],
    seconds: row.counts[1],
    thirds: row.counts[2],
    fourths: row.counts[3],
    opponents: [...row.opponents],
    seed: teamSeed(row.team, extraSeed),
    rank: 0,
  }));
  const wins = (first: string, second: string) => headToHead.get(headToHeadKey(first, second)) ?? 0;
  table.sort((first, second) => (
    second.teamPoints - first.teamPoints
    || second.trimmedMean - first.trimmedMean
    || second.speakerTotal - first.speakerTotal
    // Head-to-head only matters once the teams are tied on everything above.
    || wins(second.team, first.team) - wins(first.team, second.team)
    || first.seed - second.seed
    || first.team.localeCompare(second.team)
  ));
  table.forEach((row, index) => { row.rank = index + 1; });
  return table;
}

function bpMet(first: BpStanding, second: BpStanding): boolean {
  return first.opponents.includes(second.team) || second.opponents.includes(first.team);
}

function bpRematchCount(room: readonly BpStanding[]): number {
  let count = 0;
  for (let first = 0; first < room.length; first += 1) {
    for (let second = first + 1; second < room.length; second += 1) {
      if (bpMet(room[first], room[second])) count += 1;
    }
  }
  return count;
}

/** Swap equal-points teams between rooms while that reduces repeat matchups. */
function repairBpRematches(rooms: BpStanding[][]): void {
  let guard = rooms.length * 6 + 6;
  while (guard-- > 0) {
    let applied = false;
    for (let index = 0; index < rooms.length && !applied; index += 1) {
      if (bpRematchCount(rooms[index]) === 0) continue;
      for (let other = 0; other < rooms.length && !applied; other += 1) {
        if (other === index) continue;
        const before = bpRematchCount(rooms[index]) + bpRematchCount(rooms[other]);
        for (let first = 0; first < rooms[index].length && !applied; first += 1) {
          for (let second = 0; second < rooms[other].length && !applied; second += 1) {
            const a = rooms[index][first];
            const b = rooms[other][second];
            if (a.teamPoints !== b.teamPoints) continue;
            rooms[index][first] = b;
            rooms[other][second] = a;
            const after = bpRematchCount(rooms[index]) + bpRematchCount(rooms[other]);
            if (after < before) applied = true;
            else {
              rooms[index][first] = a;
              rooms[other][second] = b;
            }
          }
        }
      }
    }
    if (!applied) break;
  }
}

export function bpPowerPair(standings: readonly BpStanding[], options: BpPairOptions = {}): BpPairingResult {
  const round = Math.max(1, Math.round(finite(options.round, 1)));
  const avoid = options.avoidRematches !== false;
  const byId = new Map<string, BpStanding>();
  for (const raw of Array.isArray(standings) ? standings : []) {
    const team = cleanId(raw?.team);
    if (!team || byId.has(team)) continue;
    byId.set(team, {
      ...raw,
      team,
      teamPoints: finite(raw.teamPoints),
      trimmedMean: finite(raw.trimmedMean),
      speakerTotal: finite(raw.speakerTotal),
      seed: finite(raw.seed),
      opponents: opponentIds(raw.opponents),
    });
  }
  const ordered = [...byId.values()].sort((first, second) => (
    second.teamPoints - first.teamPoints
    || second.trimmedMean - first.trimmedMean
    || second.speakerTotal - first.speakerTotal
    || first.seed - second.seed
    || first.team.localeCompare(second.team)
  ));
  const rooms: BpStanding[][] = [];
  const pool: BpStanding[] = [];
  for (const row of ordered) {
    pool.push(row);
    // A full room is cut immediately; leftovers float into the next points band.
    while (pool.length >= 4) rooms.push(pool.splice(0, 4));
  }
  if (avoid) repairBpRematches(rooms);

  const counts = new Map<string, Record<BpPosition, number>>();
  for (const team of byId.keys()) counts.set(team, { OG: 0, OO: 0, CG: 0, CO: 0 });
  for (const [team, partial] of Object.entries(options.positionCounts ?? {})) {
    const target = counts.get(team);
    if (!target || !partial) continue;
    for (const position of BP_POSITIONS) target[position] = Math.max(0, Math.round(finite(partial[position], 0)));
  }

  const paired = rooms.map((members, index) => {
    // Rotate the seat order by room so no team keeps the same seat every round.
    const rotation = BP_POSITIONS.map((_, offset) => BP_POSITIONS[(offset + index) % BP_POSITIONS.length]);
    const available = members.map(member => member.team);
    const assigned: BpPairingTeam[] = [];
    for (const position of rotation) {
      available.sort((first, second) => {
        const firstCount = counts.get(first)?.[position] ?? 0;
        const secondCount = counts.get(second)?.[position] ?? 0;
        return firstCount - secondCount
          || (byId.get(first)?.seed ?? 0) - (byId.get(second)?.seed ?? 0)
          || first.localeCompare(second);
      });
      const team = available.shift();
      if (!team) continue;
      const teamCounts = counts.get(team) ?? { OG: 0, OO: 0, CG: 0, CO: 0 };
      teamCounts[position] += 1;
      counts.set(team, teamCounts);
      assigned.push({ team, position });
    }
    assigned.sort((first, second) => BP_POSITIONS.indexOf(first.position) - BP_POSITIONS.indexOf(second.position));
    return { room: index + 1, teams: assigned };
  });
  return { round, rooms: paired, sittingOut: pool.map(row => row.team) };
}

export function computeTwoTeamStandings(teams: readonly TwoTeamTeam[], results: readonly TwoTeamResult[]): TwoTeamStanding[] {
  type Row = {
    team: string;
    wins: number;
    ballots: number;
    speakerTotal: number;
    prop: number;
    opp: number;
    opponents: string[];
    opponentSet: Set<string>;
  };
  const rows = new Map<string, Row>();
  const get = (team: string): Row => {
    let row = rows.get(team);
    if (!row) {
      row = { team, wins: 0, ballots: 0, speakerTotal: 0, prop: 0, opp: 0, opponents: [], opponentSet: new Set() };
      rows.set(team, row);
    }
    return row;
  };
  for (const entry of Array.isArray(teams) ? teams : []) {
    const id = cleanId(typeof entry === 'string' ? entry : entry?.id);
    if (id) get(id);
  }
  for (const result of Array.isArray(results) ? results : []) {
    const team = cleanId(result?.team);
    if (!team) continue;
    const row = get(team);
    row.ballots += 1;
    if (result.won) row.wins += 1;
    row.speakerTotal += boundedPoints(result.speakerPoints);
    if (result.side === 'opp') row.opp += 1;
    else row.prop += 1;
    const opponent = cleanId(result.opponent);
    if (opponent && opponent !== team && !row.opponentSet.has(opponent)) {
      row.opponentSet.add(opponent);
      row.opponents.push(opponent);
      get(opponent);
    }
  }
  const table: TwoTeamStanding[] = [...rows.values()].map(row => {
    const opponentSpeaker = row.opponents.reduce((total, opponent) => total + (rows.get(opponent)?.speakerTotal ?? 0), 0);
    const averageOpponent = row.opponents.length ? opponentSpeaker / row.opponents.length : 0;
    return {
      team: row.team,
      wins: row.wins,
      ballots: row.ballots,
      speakerTotal: row.speakerTotal,
      adjustedSpeaker: Math.max(0, row.speakerTotal - averageOpponent),
      buchholz: row.opponents.reduce((total, opponent) => total + (rows.get(opponent)?.wins ?? 0), 0),
      sideBalance: { prop: row.prop, opp: row.opp },
      opponents: [...row.opponents],
      seed: teamSeed(row.team),
    };
  });
  table.sort((first, second) => (
    second.wins - first.wins
    || second.ballots - first.ballots
    || second.speakerTotal - first.speakerTotal
    || second.adjustedSpeaker - first.adjustedSpeaker
    || second.buchholz - first.buchholz
    || first.seed - second.seed
    || first.team.localeCompare(second.team)
  ));
  return table;
}

export function twoTeamPowerPair(standings: readonly TwoTeamStanding[], options: TwoTeamPairOptions = {}): TwoTeamPairingResult {
  const round = Math.max(1, Math.round(finite(options.round, 1)));
  const avoid = options.avoidRematches !== false;
  const byesTaken = new Set((options.byesTaken ?? []).filter(id => typeof id === 'string'));
  const seen = new Set<string>();
  const rows: TwoTeamStanding[] = [];
  for (const raw of Array.isArray(standings) ? standings : []) {
    const team = cleanId(raw?.team);
    if (!team || seen.has(team)) continue;
    seen.add(team);
    rows.push({
      ...raw,
      team,
      sideBalance: {
        prop: Math.max(0, Math.round(finite(raw.sideBalance?.prop))),
        opp: Math.max(0, Math.round(finite(raw.sideBalance?.opp))),
      },
      opponents: opponentIds(raw.opponents),
      seed: finite(raw.seed),
    });
  }

  const order = rows.map(row => row.team);
  let bye: string | null = null;
  if (order.length % 2 === 1) {
    let picked = -1;
    for (let index = order.length - 1; index >= 0; index -= 1) {
      if (!byesTaken.has(order[index])) { picked = index; break; }
    }
    if (picked < 0) picked = order.length - 1;
    bye = order[picked];
    order.splice(picked, 1);
  }

  const pairs: [string, string][] = [];
  for (let index = 0; index + 1 < order.length; index += 2) pairs.push([order[index], order[index + 1]]);

  const met = (first: string, second: string): boolean => {
    const a = rows.find(row => row.team === first);
    const b = rows.find(row => row.team === second);
    return Boolean(a?.opponents.includes(second) || b?.opponents.includes(first));
  };
  if (avoid) {
    // One swap with the next pair is enough to break most immediate rematches.
    for (let index = 0; index + 1 < pairs.length; index += 1) {
      const [first, second] = pairs[index];
      if (!met(first, second)) continue;
      const [nextFirst, nextSecond] = pairs[index + 1];
      if (!met(first, nextSecond) && !met(nextFirst, second)) {
        pairs[index] = [first, nextSecond];
        pairs[index + 1] = [nextFirst, second];
      } else if (!met(first, nextFirst) && !met(nextSecond, second)) {
        pairs[index] = [first, nextFirst];
        pairs[index + 1] = [nextSecond, second];
      }
    }
  }

  const counts = new Map(rows.map(row => [row.team, { prop: row.sideBalance.prop, opp: row.sideBalance.opp }]));
  const seedOf = (team: string) => rows.find(row => row.team === team)?.seed ?? 0;
  const pairings = pairs.map(([first, second], index) => {
    const firstCounts = counts.get(first) ?? { prop: 0, opp: 0 };
    const secondCounts = counts.get(second) ?? { prop: 0, opp: 0 };
    let prop: string;
    if (firstCounts.prop !== secondCounts.prop) {
      prop = firstCounts.prop < secondCounts.prop ? first : second;
    } else {
      const seedGap = seedOf(first) - seedOf(second);
      prop = seedGap !== 0 ? (seedGap < 0 ? first : second) : (first.localeCompare(second) <= 0 ? first : second);
    }
    const opp = prop === first ? second : first;
    const propCounts = counts.get(prop) ?? { prop: 0, opp: 0 };
    propCounts.prop += 1;
    counts.set(prop, propCounts);
    const oppCounts = counts.get(opp) ?? { prop: 0, opp: 0 };
    oppCounts.opp += 1;
    counts.set(opp, oppCounts);
    return { room: index + 1, prop, opp };
  });
  return { round, pairings, bye };
}

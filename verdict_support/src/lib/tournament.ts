// Tournament tabulation and power pairing - the TypeScript mirror of the Go
// ballot engine (go-engine/) used when the Go function is unreachable.

export type TournamentTeam = { id: string; name: string; club?: string };
export type TournamentBallot = { judge?: string; ranks: string[]; speakerPoints?: Record<string, number> };
export type TeamStanding = { team: string; name: string; wins: number; points: number; rankSum: number; ballots: number; opponents: string[] };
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
    const created: TeamStanding = { team, name: teams.find(item => item.id === team)?.name ?? team, wins: 0, points: 0, rankSum: 0, ballots: 0, opponents: [] };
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

/** Parse pasted ballots: one line per judge, teams in rank order (comma, semicolon or > separated). */
export function parseBallotLines(text: string): TournamentBallot[] {
  return String(text ?? '').split('\n')
    .map(line => line.split(/[,;|>]/).map(part => part.trim()).filter(Boolean))
    .filter(parts => parts.length >= 2)
    .slice(0, 100)
    .map(parts => ({ ranks: parts }));
}

/** Seeded single-elimination bracket (1v n, 2v n-1, ...) with placeholder winners. */
export function seedBracket(teamIds: string[]): BracketRound[] {
  const seeds = [...new Set((Array.isArray(teamIds) ? teamIds : []).filter(Boolean))].slice(0, 32);
  if (seeds.length < 2) return [];
  const size = 2 ** Math.ceil(Math.log2(seeds.length));
  const slots = Array.from({ length: size }, (_, index) => seeds[index] ?? 'BYE');
  const rounds: BracketRound[] = [];
  const first: BracketMatch[] = Array.from({ length: size / 2 }, (_, index) => ({ a: slots[index], b: slots[size - 1 - index] }));
  rounds.push({ round: 1, label: size === 2 ? 'Final' : size === 4 ? 'Semi-finals' : size === 8 ? 'Quarter-finals' : `Round of ${size}`, matches: first });
  let remaining = first.length;
  while (remaining > 1) {
    remaining = Math.ceil(remaining / 2);
    const isFinal = remaining === 1;
    rounds.push({
      round: rounds.length + 1,
      label: isFinal ? 'Final' : remaining === 2 ? 'Semi-finals' : remaining === 4 ? 'Quarter-finals' : `Round of ${remaining * 2}`,
      matches: Array.from({ length: remaining }, () => ({ a: 'TBD', b: 'TBD' })),
    });
  }
  return rounds;
}

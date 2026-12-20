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

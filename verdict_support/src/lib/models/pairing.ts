// Combinatorial power pairing. Minimises a cost over every possible pairing:
// bracket distance (3-point teams meet 0-point teams only when unavoidable),
// rematches, same-club clashes and side imbalance. Exact bitmask DP up to 16
// teams, greedy + local improvement beyond that.

export type PairingTeam = { id: string; power: number; propCount?: number; oppCount?: number; school?: string };
export type PairingOptions = { rematches?: [string, string][]; byeHistory?: string[]; bracketWeight?: number; schoolPenalty?: number; rematchPenalty?: number; sidePenalty?: number };
export type PairingOutcome = { pairings: [string, string][]; bye: string | null; cost: number; exact: boolean };

const key = (a: string, b: string): string => [a, b].sort().join('~');

export function prefersProposition(team: PairingTeam): boolean {
  return (team.propCount ?? 0) <= (team.oppCount ?? 0);
}

export function pairingCost(first: PairingTeam, second: PairingTeam, rematches: Set<string>, options: PairingOptions = {}): number {
  const bracketWeight = options.bracketWeight ?? 10;
  const schoolPenalty = options.schoolPenalty ?? 60;
  const rematchPenalty = options.rematchPenalty ?? 120;
  const sidePenalty = options.sidePenalty ?? 30;
  let cost = Math.abs(first.power - second.power) * bracketWeight;
  if (rematches.has(key(first.id, second.id))) cost += rematchPenalty;
  if (first.school && second.school && first.school === second.school) cost += schoolPenalty;
  if (prefersProposition(first) === prefersProposition(second)) cost += sidePenalty;
  return cost;
}

export function optimalPairings(teams: PairingTeam[], options: PairingOptions = {}): PairingOutcome {
  const rematches = new Set((options.rematches ?? []).map(([a, b]) => key(a, b)));
  const pool = (Array.isArray(teams) ? teams : []).filter(team => team && typeof team.id === 'string' && team.id).slice(0, 20);
  let bye: string | null = null;
  const field = [...pool];
  if (field.length % 2 === 1) {
    const byeHistory = new Set(options.byeHistory ?? []);
    const eligible = field.filter(team => !byeHistory.has(team.id)).sort((a, b) => a.power - b.power || a.id.localeCompare(b.id));
    const chosen = eligible[0] ?? [...field].sort((a, b) => a.power - b.power || a.id.localeCompare(b.id))[0];
    bye = chosen?.id ?? null;
    const index = field.indexOf(chosen);
    if (index >= 0) field.splice(index, 1);
  }
  if (field.length < 2) return { pairings: [], bye, cost: 0, exact: true };
  const count = field.length;
  if (count <= 16) {
    const full = (1 << count) - 1;
    const memo = new Map<number, { cost: number; choice: number }>();
    const solve = (mask: number): { cost: number; choice: number } => {
      if (mask === full) return { cost: 0, choice: -1 };
      const cached = memo.get(mask);
      if (cached) return cached;
      let first = 0;
      while (mask & (1 << first)) first += 1;
      let best = { cost: Number.POSITIVE_INFINITY, choice: -1 };
      for (let second = first + 1; second < count; second += 1) {
        if (mask & (1 << second)) continue;
        const rest = solve(mask | (1 << first) | (1 << second));
        const cost = pairingCost(field[first], field[second], rematches, options) + rest.cost;
        if (cost < best.cost) best = { cost, choice: second };
      }
      memo.set(mask, best);
      return best;
    };
    const pairings: [string, string][] = [];
    let mask = 0;
    while (mask !== full) {
      let first = 0;
      while (mask & (1 << first)) first += 1;
      const { choice } = solve(mask);
      if (choice < 0) break;
      pairings.push([field[first].id, field[choice].id]);
      mask |= (1 << first) | (1 << choice);
    }
    return { pairings, bye, cost: solve(0).cost, exact: true };
  }
  // Large fields: greedy by cost, then 2-opt swaps.
  const remaining = [...field];
  const pairs: [PairingTeam, PairingTeam][] = [];
  while (remaining.length >= 2) {
    let best: { a: number; b: number; cost: number } = { a: 0, b: 1, cost: Number.POSITIVE_INFINITY };
    for (let a = 0; a < remaining.length; a += 1) {
      for (let b = a + 1; b < remaining.length; b += 1) {
        const cost = pairingCost(remaining[a], remaining[b], rematches, options);
        if (cost < best.cost) best = { a, b, cost };
      }
    }
    pairs.push([remaining[best.a], remaining[best.b]]);
    remaining.splice(best.b, 1);
    remaining.splice(best.a, 1);
  }
  let improved = true;
  while (improved) {
    improved = false;
    for (let i = 0; i < pairs.length; i += 1) {
      for (let j = i + 1; j < pairs.length; j += 1) {
        const current = pairingCost(pairs[i][0], pairs[i][1], rematches, options) + pairingCost(pairs[j][0], pairs[j][1], rematches, options);
        const swapped = pairingCost(pairs[i][0], pairs[j][0], rematches, options) + pairingCost(pairs[i][1], pairs[j][1], rematches, options);
        if (swapped < current) {
          pairs[j] = [pairs[i][1], pairs[j][0]];
          pairs[i] = [pairs[i][0], pairs[j][1]];
          improved = true;
        }
      }
    }
  }
  const pairings = pairs.map(([a, b]) => [a.id, b.id] as [string, string]);
  return { pairings, bye, cost: pairs.reduce((sum, [a, b]) => sum + pairingCost(a, b, rematches, options), 0), exact: false };
}

/** Side assignment for a pairing: the team with fewer proposition rounds speaks prop. */
export function assignSides(first: PairingTeam, second: PairingTeam): { proposition: string; opposition: string } {
  const firstProp = (first.propCount ?? 0) - (first.oppCount ?? 0);
  const secondProp = (second.propCount ?? 0) - (second.oppCount ?? 0);
  if (firstProp !== secondProp) return firstProp < secondProp ? { proposition: first.id, opposition: second.id } : { proposition: second.id, opposition: first.id };
  return (first.oppCount ?? 0) >= (second.oppCount ?? 0) ? { proposition: first.id, opposition: second.id } : { proposition: second.id, opposition: first.id };
}

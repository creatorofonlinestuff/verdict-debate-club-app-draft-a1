// Social choice for verdicts, Best Speaker awards and club elections.
//
// Ranked ballots are aggregated with the Schulze beatpath method: the full
// pairwise victory matrix is public, and the strongest path p[A, B] is the
// maximum over chains A -> ... -> B of the weakest pairwise victory on the
// chain. A candidate wins a beatpath comparison when p[A, B] > p[B, A], which
// is Condorcet-consistent without ever discarding a ballot or a candidate.
//
// Unranked candidates sit below every ranked one; a ballot that ranks neither
// of two candidates expresses no preference between them.

export type RankedBallot = readonly string[];

export type PairwiseMatrix = {
  candidates: string[];
  /** victories[i][j] = ballots ranking i above j. */
  victories: number[][];
};

export type SchulzeResult = PairwiseMatrix & {
  /** Strongest beatpath between every ordered pair. */
  strongestPaths: number[][];
  /** Candidates from best to worst by beatpath wins. */
  ranking: string[];
  /** Beatpath win count per candidate. */
  wins: Record<string, number>;
  condorcetWinner: string | null;
  /** Smith set: the top cycle every chain of defeats flows into. */
  topCycle: string[];
  /** Pairs whose strongest paths are equal in both directions. */
  tied: [string, string][];
};

function uniqueCandidates(ballots: RankedBallot[], explicit?: string[]): string[] {
  const seen = new Set<string>();
  const candidates: string[] = [];
  const add = (name: unknown) => {
    const id = String(name ?? '').trim();
    if (!id || seen.has(id)) return;
    seen.add(id);
    candidates.push(id);
  };
  for (const name of explicit ?? []) add(name);
  for (const ballot of Array.isArray(ballots) ? ballots : []) {
    for (const name of Array.isArray(ballot) ? ballot : []) add(name);
  }
  return candidates;
}

/** Pairwise victory counts over every ballot (one ballot, one vote per pair). */
export function pairwiseMatrix(ballots: RankedBallot[], candidates?: string[]): PairwiseMatrix {
  const list = uniqueCandidates(ballots, candidates);
  const victories = list.map(() => new Array<number>(list.length).fill(0));
  for (const ballot of Array.isArray(ballots) ? ballots : []) {
    const order = new Map<string, number>();
    for (const name of Array.isArray(ballot) ? ballot : []) {
      const id = String(name ?? '').trim();
      if (!order.has(id)) order.set(id, order.size);
    }
    for (let first = 0; first < list.length; first += 1) {
      for (let second = 0; second < list.length; second += 1) {
        if (first === second) continue;
        const rankFirst = order.get(list[first]);
        const rankSecond = order.get(list[second]);
        if (rankFirst === undefined && rankSecond === undefined) continue;
        if (rankFirst !== undefined && (rankSecond === undefined || rankFirst < rankSecond)) {
          victories[first][second] += 1;
        }
      }
    }
  }
  return { candidates: list, victories };
}

/**
 * Strongest paths via the Floyd-Warshall max-min closure. On a tie in the
 * direct pairwise count the path capacity is 0 (no defeat either way).
 */
export function strongestPaths(matrix: PairwiseMatrix): number[][] {
  const { victories } = matrix;
  const size = victories.length;
  const paths = victories.map((row, first) => row.map((count, second) => (
    first !== second && count > victories[second][first] ? count : 0
  )));
  for (let via = 0; via < size; via += 1) {
    for (let first = 0; first < size; first += 1) {
      for (let second = 0; second < size; second += 1) {
        const through = Math.min(paths[first][via], paths[via][second]);
        if (through > paths[first][second]) paths[first][second] = through;
      }
    }
  }
  return paths;
}

/** Source strongly connected component of the majority graph (Smith set). */
export function topCycle(matrix: PairwiseMatrix): string[] {
  const size = matrix.candidates.length;
  const edges = matrix.victories.map((row, first) => row.map((count, second) => (
    first !== second && count >= matrix.victories[second][first] ? second : -1
  )).filter(second => second >= 0));

  // Tarjan's SCC over the majority graph (ties become both directions).
  let index = 0;
  const indices = new Array<number>(size).fill(-1);
  const low = new Array<number>(size).fill(0);
  const onStack = new Array<boolean>(size).fill(false);
  const stack: number[] = [];
  const components: number[][] = [];
  const visit = (vertex: number) => {
    indices[vertex] = index;
    low[vertex] = index;
    index += 1;
    stack.push(vertex);
    onStack[vertex] = true;
    for (const next of edges[vertex]) {
      if (indices[next] === -1) {
        visit(next);
        low[vertex] = Math.min(low[vertex], low[next]);
      } else if (onStack[next]) {
        low[vertex] = Math.min(low[vertex], indices[next]);
      }
    }
    if (low[vertex] === indices[vertex]) {
      const component: number[] = [];
      let member: number;
      do {
        member = stack.pop() as number;
        onStack[member] = false;
        component.push(member);
      } while (member !== vertex);
      components.push(component);
    }
  };
  for (let vertex = 0; vertex < size; vertex += 1) if (indices[vertex] === -1) visit(vertex);

  const componentOf = new Map<number, number>();
  components.forEach((component, id) => component.forEach(vertex => componentOf.set(vertex, id)));
  const hasIncoming = new Array<boolean>(components.length).fill(false);
  for (let first = 0; first < size; first += 1) {
    for (const second of edges[first]) {
      const a = componentOf.get(first);
      const b = componentOf.get(second);
      if (a !== undefined && b !== undefined && a !== b) hasIncoming[b] = true;
    }
  }
  const source = components.findIndex((_, id) => !hasIncoming[id]);
  return (source >= 0 ? components[source] : []).map(vertex => matrix.candidates[vertex]).sort();
}

export function condorcetWinner(matrix: PairwiseMatrix): string | null {
  const { candidates, victories } = matrix;
  return candidates.find((_, first) => victories[first].every((count, second) => (
    first === second || count > victories[second][first]
  ))) ?? null;
}

/** Full Schulze tabulation: matrix, beatpaths, ranking and audit fields. */
export function schulzeRank(ballots: RankedBallot[], candidates?: string[]): SchulzeResult {
  const matrix = pairwiseMatrix(ballots, candidates);
  const paths = strongestPaths(matrix);
  const size = matrix.candidates.length;
  const wins = paths.map((row, first) => row.reduce((total, strength, second) => (
    first !== second && (strength > paths[second][first] || (strength === paths[second][first] && matrix.victories[first][second] > matrix.victories[second][first]))
      ? total + 1
      : total
  ), 0));
  const ranking = matrix.candidates
    .map((name, index) => ({ name, wins: wins[index] }))
    .sort((left, right) => right.wins - left.wins || left.name.localeCompare(right.name))
    .map(row => row.name);
  const tied: [string, string][] = [];
  for (let first = 0; first < size; first += 1) {
    for (let second = first + 1; second < size; second += 1) {
      if (paths[first][second] === paths[second][first] && matrix.victories[first][second] === matrix.victories[second][first]) {
        tied.push([matrix.candidates[first], matrix.candidates[second]]);
      }
    }
  }
  return {
    ...matrix,
    strongestPaths: paths,
    ranking,
    wins: Object.fromEntries(matrix.candidates.map((name, index) => [name, wins[index]])),
    condorcetWinner: condorcetWinner(matrix),
    topCycle: topCycle(matrix),
    tied,
  };
}

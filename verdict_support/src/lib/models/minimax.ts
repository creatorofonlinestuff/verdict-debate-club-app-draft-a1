// Minimax and Nash equilibrium for two-player zero-sum decisions: POI timing
// and prep-time allocation against unknown opponent case archetypes. Solved
// with fictitious play (deterministic, converges to the game value).

export type ZeroSumSolution = { value: number; rowStrategy: number[]; colStrategy: number[]; iterations: number };

export function solveZeroSum(payoff: number[][], iterations = 4000): ZeroSumSolution {
  const matrix = (Array.isArray(payoff) ? payoff : []).filter(row => Array.isArray(row) && row.length).map(row => row.map(value => Number.isFinite(Number(value)) ? Number(value) : 0));
  const rows = matrix.length;
  const cols = rows ? matrix[0].length : 0;
  if (!rows || !cols) return { value: 0, rowStrategy: [], colStrategy: [], iterations: 0 };
  const uniform = (size: number) => new Array<number>(size).fill(1 / size);
  const rowCounts = new Array<number>(rows).fill(0);
  const colCounts = new Array<number>(cols).fill(0);
  const rowSum = () => colCounts.map((_, column) => rowCounts.reduce((sum, count, row) => sum + count * matrix[row][column], 0) / Math.max(1, rowCounts.reduce((a, b) => a + b, 0)));
  const colSum = () => rowCounts.map((_, row) => colCounts.reduce((sum, count, column) => sum + count * matrix[row][column], 0) / Math.max(1, colCounts.reduce((a, b) => a + b, 0)));
  for (let iteration = 0; iteration < iterations; iteration += 1) {
    const rowPayoff = rowSum();
    const colPayoff = colSum();
    // Smooth best response (softmax with decaying temperature) keeps the
    // average strategy interior instead of locking onto a tie-broken corner.
    const temperature = Math.max(0.005, 0.5 / Math.sqrt(iteration + 1));
    const softmax = (values: number[], sign: number): number[] => {
      const scaled = values.map(value => Math.exp(Math.max(-40, Math.min(40, (sign * value) / temperature))));
      const scale = scaled.reduce((sum, value) => sum + value, 0) || 1;
      return scaled.map(value => value / scale);
    };
    const rowMix = softmax(rowPayoff, 1);
    const colMix = softmax(colPayoff, -1);
    for (let row = 0; row < rows; row += 1) rowCounts[row] += rowMix[row];
    for (let column = 0; column < cols; column += 1) colCounts[column] += colMix[column];
  }
  const rowTotal = rowCounts.reduce((a, b) => a + b, 0) || 1;
  const colTotal = colCounts.reduce((a, b) => a + b, 0) || 1;
  const rowStrategy = rowCounts.map(count => count / rowTotal);
  const colStrategy = colCounts.map(count => count / colTotal);
  const value = rowStrategy.reduce((sum, probability, row) => sum + probability * colStrategy.reduce((inner, opponent, column) => inner + opponent * matrix[row][column], 0), 0);
  void uniform;
  return { value: Math.round(value * 1000) / 1000, rowStrategy, colStrategy, iterations };
}

export type PrepAllocation = {
  tasks: { task: string; minutes: number; share: number }[];
  expectedValue: number;
  opponentWeights: Record<string, number>;
  guidance: string;
};

/**
 * Allocate a prep budget across tasks against uncertain opponent archetypes.
 * `payoff[task][archetype]` is how much a minute of that task is worth.
 */
export function prepAllocation(timeBudgetMinutes: number, tasks: string[], archetypes: string[], payoff: number[][]): PrepAllocation {
  const solution = solveZeroSum(payoff);
  const budget = Math.max(0, Math.round(Number(timeBudgetMinutes) || 0));
  const rows = tasks.length ? tasks : ['Case', 'Rebuttal'];
  const strategy = solution.rowStrategy.length === rows.length ? solution.rowStrategy : new Array(rows.length).fill(1 / rows.length);
  const raw = strategy.map(probability => probability * budget);
  const minutes = raw.map(value => Math.floor(value));
  let remainder = budget - minutes.reduce((a, b) => a + b, 0);
  const order = strategy.map((probability, index) => ({ index, fraction: probability * budget - minutes[index] })).sort((a, b) => b.fraction - a.fraction);
  for (const entry of order) { if (remainder <= 0) break; minutes[entry.index] += 1; remainder -= 1; }
  const topOpponent = (solution.colStrategy.length ? solution.colStrategy : []).reduce((best, value, index) => value > (solution.colStrategy[best] ?? 0) ? index : best, 0);
  return {
    tasks: rows.map((task, index) => ({ task, minutes: minutes[index], share: Math.round(strategy[index] * 100) / 100 })),
    expectedValue: solution.value,
    opponentWeights: Object.fromEntries((archetypes.length ? archetypes : ['Unknown']).map((name, index) => [name, Math.round((solution.colStrategy[index] ?? 1 / Math.max(1, archetypes.length)) * 100) / 100])),
    guidance: budget <= 0 ? 'Set a prep budget to see an allocation.' : `Spend most of the budget on ${rows[minutes.indexOf(Math.max(...minutes))] ?? rows[0]} - it holds up against ${archetypes[topOpponent] ?? 'the likeliest opponent'} and the other archetypes you named.`,
  };
}

export type PoiDecision = { recommend: 'accept' | 'decline'; expectedAccept: number; expectedDecline: number; margin: number };

/**
 * POI accept/decline as a decision under uncertainty: weigh the expected gain
 * of answering against the cost of losing 15 seconds of your own speech.
 */
export function recommendPoi(input: { answerStrength: number; opponentSkill: number; timeLeftSeconds: number; pointsBehind: boolean }): PoiDecision {
  const clarity = Math.min(1, Math.max(0, input.answerStrength));
  const pressure = Math.min(1, Math.max(0, input.opponentSkill));
  const timeFactor = Math.min(1, Math.max(0, input.timeLeftSeconds / 120));
  const expectedAccept = clarity * (1 - pressure * 0.5) * 3 - (1 - timeFactor) * 1.5 + (input.pointsBehind ? 0.8 : 0);
  const expectedDecline = 0.6 * pressure - 0.4 * clarity;
  const margin = Math.round((expectedAccept - expectedDecline) * 100) / 100;
  return { recommend: margin > 0 ? 'accept' : 'decline', expectedAccept: Math.round(expectedAccept * 100) / 100, expectedDecline: Math.round(expectedDecline * 100) / 100, margin };
}

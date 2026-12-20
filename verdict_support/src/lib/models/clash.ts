// Clash responsiveness: BM25 retrieval weight for the opponent's core terms,
// then Jensen-Shannon divergence between the two term distributions. Low
// divergence means the speaker is engaging the actual concepts; high
// divergence means ships passing in the night.

const STOP_WORDS = new Set('a an and are as at be because but by can could do does for from had has have how i if in into is it its just like may might more most must my no not of on or our should so some than that the their them then there these they this to too us was we were what when where which while who why will with would you your'.split(' '));

export type ClashDocument = { id: string; text: string };

export function clashTokens(text: string): string[] {
  return String(text ?? '').toLowerCase().match(/[a-z][a-z'-]{1,}/g)?.filter(token => !STOP_WORDS.has(token)) ?? [];
}

export function documentFrequency(documents: ClashDocument[]): Map<string, number> {
  const frequency = new Map<string, number>();
  for (const document of documents) {
    for (const term of new Set(clashTokens(document.text))) frequency.set(term, (frequency.get(term) ?? 0) + 1);
  }
  return frequency;
}

export function bm25(query: string, documents: ClashDocument[], options: { k1?: number; b?: number } = {}): { id: string; score: number }[] {
  const k1 = options.k1 ?? 1.5;
  const b = options.b ?? 0.75;
  const terms = clashTokens(query);
  if (!documents.length || !terms.length) return documents.map(document => ({ id: document.id, score: 0 }));
  const averageLength = documents.reduce((sum, document) => sum + clashTokens(document.text).length, 0) / documents.length || 1;
  const df = documentFrequency(documents);
  const scored = documents.map(document => {
    const tokens = clashTokens(document.text);
    const counts = new Map<string, number>();
    for (const token of tokens) counts.set(token, (counts.get(token) ?? 0) + 1);
    let score = 0;
    for (const term of new Set(terms)) {
      const tf = counts.get(term) ?? 0;
      if (!tf) continue;
      const idf = Math.log(1 + (documents.length - (df.get(term) ?? 0) + 0.5) / ((df.get(term) ?? 0) + 0.5));
      score += idf * (tf * (k1 + 1)) / (tf + k1 * (1 - b + b * tokens.length / averageLength));
    }
    return { id: document.id, score: Math.round(score * 1000) / 1000 };
  });
  return scored.sort((left, right) => right.score - left.score);
}

export function termDistribution(text: string, vocabulary: string[]): number[] {
  const counts = new Map<string, number>();
  for (const token of clashTokens(text)) counts.set(token, (counts.get(token) ?? 0) + 1);
  const total = [...counts.values()].reduce((sum, value) => sum + value, 0);
  if (!total) return vocabulary.map(() => 0);
  return vocabulary.map(term => (counts.get(term) ?? 0) / total);
}

const kl = (p: number[], q: number[], smoothing: number): number => p.reduce((sum, value, index) => {
  const left = value + smoothing;
  const right = q[index] + smoothing;
  return value > 0 ? sum + left * Math.log2(left / right) : sum;
}, 0);

/** Jensen-Shannon divergence in bits, base-2 normalised to 0..1. */
export function jensenShannonDivergence(p: number[], q: number[]): number {
  const length = Math.min(p.length, q.length);
  if (!length) return 0;
  const smoothing = 0.5 / length;
  const left = p.slice(0, length);
  const right = q.slice(0, length);
  const sumLeft = left.reduce((sum, value) => sum + value, 0) || 1;
  const sumRight = right.reduce((sum, value) => sum + value, 0) || 1;
  const normalLeft = left.map(value => value / sumLeft);
  const normalRight = right.map(value => value / sumRight);
  const middle = normalLeft.map((value, index) => (value + normalRight[index]) / 2);
  return Math.round((0.5 * kl(normalLeft, middle, smoothing) + 0.5 * kl(normalRight, middle, smoothing)) * 1000) / 1000;
}

export type ClashAnalysis = { divergence: number; responsiveness: number; sharedTerms: string[]; verdict: 'squarely engaged' | 'partial clash' | 'talking past' };

export function clashAnalysis(opponent: string, response: string): ClashAnalysis {
  const vocabulary = [...new Set([...clashTokens(opponent), ...clashTokens(response)])];
  const divergence = jensenShannonDivergence(termDistribution(opponent, vocabulary), termDistribution(response, vocabulary));
  const opponentTerms = new Set(clashTokens(opponent));
  const sharedTerms = [...new Set(clashTokens(response))].filter(term => opponentTerms.has(term) && term.length > 3).slice(0, 8);
  const responsiveness = Math.round(Math.max(0, 1 - Math.sqrt(Math.min(1, divergence))) * 100) / 100;
  return { divergence, responsiveness, sharedTerms, verdict: responsiveness >= 0.55 ? 'squarely engaged' : responsiveness >= 0.3 ? 'partial clash' : 'talking past' };
}

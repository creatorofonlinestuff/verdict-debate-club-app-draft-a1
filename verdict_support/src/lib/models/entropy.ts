// Information-theoretic novelty: Shannon entropy of a speech and the marginal
// information gain H(S_t | S_1..t-1). A summary or whip that re-hashes earlier
// material has low conditional entropy; genuinely new extension content has high.

const STOP_WORDS = new Set('a an and are as at be because but by can could do does for from had has have how i if in into is it its just like may might more most must my no not of on or our should so some than that the their them then there these they this to too us was we were what when where which while who why will with would you your'.split(' '));

export function contentTokens(text: string): string[] {
  return String(text ?? '').toLowerCase().match(/[a-z][a-z'-]{1,}/g)?.filter(token => !STOP_WORDS.has(token)) ?? [];
}

function distribution(tokens: string[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const token of tokens) counts.set(token, (counts.get(token) ?? 0) + 1);
  return counts;
}

/** Shannon entropy in bits per token. */
export function shannonEntropy(text: string): number {
  const tokens = contentTokens(text);
  if (!tokens.length) return 0;
  const counts = distribution(tokens);
  let entropy = 0;
  for (const count of counts.values()) {
    const probability = count / tokens.length;
    entropy -= probability * Math.log2(probability);
  }
  return Math.round(entropy * 1000) / 1000;
}

export function bigrams(tokens: string[]): string[] {
  const result: string[] = [];
  for (let index = 0; index + 1 < tokens.length; index += 1) result.push(`${tokens[index]} ${tokens[index + 1]}`);
  return result;
}

/** Longest repeated word sequence shared between a speech and its predecessors. */
export function repeatedPhrases(previous: string[], current: string, minimum = 3): string[] {
  const history = new Set<string>();
  for (const text of previous) {
    const tokens = contentTokens(text);
    for (let size = minimum; size <= Math.min(8, tokens.length); size += 1) {
      for (let index = 0; index + size <= tokens.length; index += 1) history.add(tokens.slice(index, index + size).join(' '));
    }
  }
  const tokens = contentTokens(current);
  const repeats = new Set<string>();
  for (let size = Math.min(8, tokens.length); size >= minimum; size -= 1) {
    for (let index = 0; index + size <= tokens.length; index += 1) {
      const phrase = tokens.slice(index, index + size).join(' ');
      if (history.has(phrase)) repeats.add(phrase);
    }
  }
  return [...repeats].filter(phrase => ![...repeats].some(other => other !== phrase && other.includes(phrase))).slice(0, 8);
}

export type NoveltyReport = {
  entropy: number;
  conditionalEntropy: number;
  novelty: number;
  redundancy: number;
  repeatedPhrases: string[];
  verdict: 'fresh extension' | 'some re-hashing' | 'mostly repetitive';
};

/**
 * Conditional entropy estimated from bigram overlap: H(S_t | past) ≈
 * H(S_t) × (1 - shared bigram mass). Novelty is the normalised gain.
 */
export function marginalNovelty(previousTexts: string[], currentText: string): NoveltyReport {
  const currentTokens = contentTokens(currentText);
  const entropy = shannonEntropy(currentText);
  if (!currentTokens.length) return { entropy: 0, conditionalEntropy: 0, novelty: 0, redundancy: 1, repeatedPhrases: [], verdict: 'mostly repetitive' };
  const historyBigrams = new Set(previousTexts.flatMap(text => bigrams(contentTokens(text))));
  const currentBigrams = bigrams(currentTokens);
  const shared = currentBigrams.filter(bigram => historyBigrams.has(bigram)).length;
  const overlap = currentBigrams.length ? shared / currentBigrams.length : 0;
  const conditionalEntropy = Math.round(entropy * (1 - overlap) * 1000) / 1000;
  const novelty = entropy ? Math.round((conditionalEntropy / entropy) * 100) / 100 : 0;
  const redundancy = Math.round(overlap * 100) / 100;
  return {
    entropy,
    conditionalEntropy,
    novelty,
    redundancy,
    repeatedPhrases: repeatedPhrases(previousTexts, currentText),
    verdict: novelty >= 0.65 ? 'fresh extension' : novelty >= 0.35 ? 'some re-hashing' : 'mostly repetitive',
  };
}

/** Cross-entropy of one speech under another's distribution - a "talking past" signal. */
export function crossEntropy(reference: string, candidate: string): number {
  const referenceCounts = distribution(contentTokens(reference));
  const candidateTokens = contentTokens(candidate);
  if (!referenceCounts.size || !candidateTokens.length) return 0;
  const total = [...referenceCounts.values()].reduce((sum, value) => sum + value, 0);
  const vocabulary = Math.max(1, referenceCounts.size);
  let value = 0;
  for (const token of candidateTokens) {
    const probability = ((referenceCounts.get(token) ?? 0) + 0.5) / (total + 0.5 * vocabulary);
    value -= Math.log2(probability);
  }
  return Math.round((value / candidateTokens.length) * 1000) / 1000;
}

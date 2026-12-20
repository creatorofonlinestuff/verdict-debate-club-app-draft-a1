// Readability, syntactic complexity and rhetorical cadence. Flesch-Kincaid is
// combined with a clause-depth estimate, anaphora/parallelism detection and
// MTLD lexical diversity to describe how a speech carries, not just what it says.

const words = (text: string): string[] => String(text ?? '').match(/[A-Za-z][A-Za-z'-]*/g) ?? [];
const sentences = (text: string): string[] => String(text ?? '').split(/(?<=[.!?])\s+/).map(sentence => sentence.trim()).filter(Boolean);

export function countSyllables(word: string): number {
  const clean = word.toLowerCase().replace(/[^a-z]/g, '');
  if (!clean) return 0;
  if (clean.length <= 3) return 1;
  const groups = clean.replace(/(?:[^laeiouy]es|ed|[^laeiouy]e)$/, '').replace(/^y/, '').match(/[aeiouy]{1,2}/g);
  return Math.max(1, groups?.length ?? 1);
}

export function fleschKincaid(text: string): { readingEase: number; grade: number; words: number; sentences: number; syllables: number } {
  const tokens = words(text);
  const sentenceList = sentences(text);
  if (!tokens.length || !sentenceList.length) return { readingEase: 0, grade: 0, words: 0, sentences: 0, syllables: 0 };
  const syllables = tokens.reduce((sum, token) => sum + countSyllables(token), 0);
  const wordsPerSentence = tokens.length / sentenceList.length;
  const syllablesPerWord = syllables / tokens.length;
  return {
    readingEase: Math.round((206.835 - 1.015 * wordsPerSentence - 84.6 * syllablesPerWord) * 10) / 10,
    grade: Math.round((0.39 * wordsPerSentence + 11.8 * syllablesPerWord - 15.59) * 10) / 10,
    words: tokens.length,
    sentences: sentenceList.length,
    syllables,
  };
}

const SUBORDINATORS = /\b(because|although|though|while|whereas|which|that|if|unless|since|after|before|when|who|whose|until|so that|even if|given that)\b/gi;

/** Approximate dependency depth from subordinators and comma-chained clauses. */
export function clauseDepth(text: string): { average: number; deepest: number } {
  const depths = sentences(text).map(sentence => {
    const subordinateCount = (sentence.match(SUBORDINATORS) ?? []).length;
    const commaClauses = (sentence.match(/,/g) ?? []).length;
    return 1 + subordinateCount + Math.floor(commaClauses / 2);
  });
  if (!depths.length) return { average: 0, deepest: 0 };
  return { average: Math.round((depths.reduce((sum, value) => sum + value, 0) / depths.length) * 10) / 10, deepest: Math.max(...depths) };
}

/** MTLD-style lexical diversity: mean segmental type-token ratio over 50-token windows. */
export function lexicalDiversity(text: string, window = 50): number {
  const tokens = words(text).map(token => token.toLowerCase());
  if (tokens.length < window) return tokens.length ? Math.round((new Set(tokens).size / tokens.length) * 100) / 100 : 0;
  const ratios: number[] = [];
  for (let start = 0; start + window <= tokens.length; start += window) {
    ratios.push(new Set(tokens.slice(start, start + window)).size / window);
  }
  return Math.round((ratios.reduce((sum, value) => sum + value, 0) / ratios.length) * 100) / 100;
}

export function detectAnaphora(text: string): { device: 'anaphora' | 'parallelism'; example: string }[] {
  const sentenceList = sentences(text);
  const found: { device: 'anaphora' | 'parallelism'; example: string }[] = [];
  const starters = new Map<string, string[]>();
  for (const sentence of sentenceList) {
    const starter = words(sentence).slice(0, 2).join(' ').toLowerCase();
    if (!starter) continue;
    starters.set(starter, [...(starters.get(starter) ?? []), sentence]);
  }
  for (const [starter, group] of starters) {
    if (group.length >= 2) found.push({ device: 'anaphora', example: `${starter}… (${group.length} times)` });
  }
  const triples = new Map<string, number>();
  for (const sentence of sentenceList) {
    const tokens = words(sentence).map(token => token.toLowerCase());
    for (let index = 0; index + 3 <= tokens.length; index += 1) {
      const key = tokens.slice(index, index + 3).join(' ');
      triples.set(key, (triples.get(key) ?? 0) + 1);
    }
  }
  for (const [phrase, count] of triples) if (count >= 3) found.push({ device: 'parallelism', example: `"${phrase}" ×${count}` });
  return found.slice(0, 6);
}

export type CadenceReport = {
  readingEase: number;
  grade: number;
  averageClauseDepth: number;
  deepestClause: number;
  diversity: number;
  devices: { device: 'anaphora' | 'parallelism'; example: string }[];
  score: number;
  advice: string[];
};

/** 0-100 structural clarity score with concrete drills. */
export function cadenceReport(text: string): CadenceReport {
  const readability = fleschKincaid(text);
  const depth = clauseDepth(text);
  const diversity = lexicalDiversity(text);
  const devices = detectAnaphora(text);
  const easeScore = Math.max(0, Math.min(1, readability.readingEase / 70));
  const depthScore = depth.average <= 0 ? 0 : depth.average <= 4 ? 1 : Math.max(0, 1 - (depth.average - 4) / 6);
  const diversityScore = Math.min(1, diversity / 0.75);
  const deviceScore = Math.min(1, devices.length / 2);
  const score = Math.round((easeScore * 0.35 + depthScore * 0.25 + diversityScore * 0.25 + deviceScore * 0.15) * 100);
  const advice = [
    readability.grade > 12 ? 'Long sentences: split the worst one and front-load the claim.' : '',
    depth.average > 5 ? 'Clauses are nesting: one idea per sentence, then a signpost.' : '',
    diversity < 0.55 ? 'Vocabulary repeats: vary the verbs, not just the nouns.' : '',
    !devices.length ? 'Try one deliberate triad or repeated opener to make the structure heard.' : '',
  ].filter(Boolean);
  return {
    readingEase: readability.readingEase,
    grade: readability.grade,
    averageClauseDepth: depth.average,
    deepestClause: depth.deepest,
    diversity,
    devices,
    score,
    advice: advice.length ? advice : ['Structure is clear: keep the claim first and the impact last.'],
  };
}

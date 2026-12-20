// Lightweight natural-language inference: lexical cosine similarity plus
// polarity heuristics flag internal contradictions (including "knifing" where
// one team speaker undercuts another) and common fallacy shapes. Everything is
// deterministic; an AI provider can enrich the labels but never replaces this.

const STOP_WORDS = new Set('a an and are as at be because but by can could do does for from had has have how i if in into is it its just like may might more most must my no not of on or our should so some than that the their them then there these they this to too us was we were what when where which while who why will with would you your'.split(' '));

const NEGATION = /\b(not|no|never|none|neither|nor|cannot|can't|won't|shouldn't|isn't|aren't|doesn't|don't|without|fails?|avoid)\b/i;
const NORMATIVE = /\b(should|must|ought|good|bad|harm|benefit|just|unjust|right|wrong|fair|unfair|better|worse)\b/i;

export function tokenize(text: string): string[] {
  return String(text ?? '').toLowerCase().match(/[a-z][a-z'-]{1,}/g)?.filter(token => !STOP_WORDS.has(token)) ?? [];
}

export function termVector(text: string): Map<string, number> {
  const vector = new Map<string, number>();
  for (const token of tokenize(text)) vector.set(token, (vector.get(token) ?? 0) + 1);
  return vector;
}

export function cosineSimilarity(first: string, second: string): number {
  const a = termVector(first);
  const b = termVector(second);
  if (!a.size || !b.size) return 0;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (const [term, weight] of a) { dot += weight * (b.get(term) ?? 0); normA += weight * weight; }
  for (const weight of b.values()) normB += weight * weight;
  return dot / Math.sqrt(normA * normB);
}

export function polarity(text: string): -1 | 0 | 1 {
  const value = String(text ?? '');
  if (NEGATION.test(value)) return -1;
  if (NORMATIVE.test(value)) return 1;
  return 0;
}

function sharedContentTerms(first: string, second: string): string[] {
  const b = new Set(tokenize(second));
  return [...new Set(tokenize(first))].filter(term => b.has(term) && term.length > 4);
}

export type Contradiction = { a: string; b: string; similarity: number; reason: string };

/** Same-side statements that share ground but pull opposite ways. */
export function detectTeamContradictions(statements: { id: string; side: string; text: string }[]): Contradiction[] {
  const clean = statements.filter(item => item && typeof item.text === 'string' && item.text.trim().length > 12).slice(0, 40);
  const found: Contradiction[] = [];
  for (let i = 0; i < clean.length; i += 1) {
    for (let j = i + 1; j < clean.length; j += 1) {
      if (clean[i].side !== clean[j].side) continue;
      const similarity = cosineSimilarity(clean[i].text, clean[j].text);
      const shared = sharedContentTerms(clean[i].text, clean[j].text);
      const firstPolarity = polarity(clean[i].text);
      const secondPolarity = polarity(clean[j].text);
      if (similarity >= 0.3 && shared.length >= 1 && firstPolarity !== 0 && secondPolarity !== 0 && firstPolarity !== secondPolarity) {
        found.push({ a: clean[i].id, b: clean[j].id, similarity: Math.round(similarity * 100) / 100, reason: `Opposite polarity on shared ground (${shared.slice(0, 3).join(', ')}). Check for knifing.` });
      }
    }
  }
  return found.slice(0, 10);
}

export type FallacyFlag = { label: string; hint: string; evidence: string };

const FALLACY_RULES: { label: string; hint: string; test: (text: string) => RegExpMatchArray | null }[] = [
  { label: 'False dichotomy', hint: 'Only two options are offered; name the third policy or the status quo.', test: text => text.match(/\beither\b[^.]{0,140}\bor\b(?![^.]*(third|other option|both|status quo))/i) },
  { label: 'Strawman', hint: 'The opposing case may be simplified into something weaker than it is.', test: text => text.match(/\b(they|the other side|opposition)\s+(say|claim|argue|want)\b[^.]{0,100}\b(obviously|clearly|simply|just)\b/i) ?? text.match(/\bso you(?:'| a)re saying\b/i) },
  { label: 'Circular warrant', hint: 'The warrant restates the claim instead of supporting it.', test: text => {
    const match = text.match(/([a-z][a-z '-]{10,60})\bbecause\b([^.]{10,160})/i);
    if (!match) return null;
    const claimTerms = new Set(tokenize(match[1]));
    const supportTerms = tokenize(match[2]);
    const overlap = supportTerms.filter(term => claimTerms.has(term) && term.length > 4).length;
    return overlap >= 2 ? (match as unknown as RegExpMatchArray) : null;
  } },
  { label: 'Moving goalposts', hint: 'The standard of proof seems to shift after the argument was answered.', test: text => text.match(/\b(but what about|now you say|that's not what|even if that were true|you still haven't)\b/i) },
  { label: 'Hasty generalisation', hint: 'A single case is stretched to everyone.', test: text => text.match(/\b(all|every|always|never)\b[^.]{0,80}\b(one|a single|my friend|this case|once)\b/i) },
  { label: 'Slippery slope', hint: 'The chain of consequences needs a mechanism at each step.', test: text => text.match(/\bwill lead to\b[^.]{0,120}\b(then|eventually|collapse|chaos|disaster)\b/i) },
  { label: 'Appeal to popularity', hint: 'Widespread belief is not evidence that the policy works.', test: text => text.match(/\b(everyone|most people|nobody)\s+(knows|believes|thinks|agrees)\b/i) },
];

export function detectFallacyPatterns(text: string): FallacyFlag[] {
  const value = String(text ?? '').slice(0, 20000);
  return FALLACY_RULES.flatMap(rule => {
    const match = rule.test(value);
    return match ? [{ label: rule.label, hint: rule.hint, evidence: String(match[0]).trim().slice(0, 180) }] : [];
  });
}

/** Entailment-ish score between a response and the point it answers. */
export function responseAlignment(point: string, response: string): { score: number; verdict: 'engages' | 'partial' | 'tangent'; sharedTerms: string[] } {
  const similarity = cosineSimilarity(point, response);
  const sharedTerms = sharedContentTerms(point, response).slice(0, 6);
  const score = Math.round((similarity * 0.7 + Math.min(1, sharedTerms.length / 4) * 0.3) * 100) / 100;
  return { score, verdict: score >= 0.45 ? 'engages' : score >= 0.2 ? 'partial' : 'tangent', sharedTerms };
}

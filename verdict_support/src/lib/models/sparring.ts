// AI sparring partner: a tournament-level devil's advocate grounded in the
// current flow. The prompt builder is shared by the Arena; the offline counter
// cases keep the feature useful with no provider key.

export type SparringTurn = { role: 'opponent' | 'learner'; text: string };
export type SparringContext = {
  motion: string;
  side: 'proposition' | 'opposition' | string;
  flowClaims: string[];
  history: SparringTurn[];
  message: string;
};
export type CounterCase = { title: string; claim: string; warrant: string; impact: string; poi: string };

const clean = (value: unknown, max: number): string => String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, max);

export function buildSparringPrompt(context: SparringContext): { systemInstruction: string; conversation: string } {
  const side = context.side === 'opposition' ? 'opposition' : 'proposition';
  const flow = (context.flowClaims ?? []).map(claim => clean(claim, 240)).filter(Boolean).slice(0, 20);
  const history = (context.history ?? []).slice(-8).map(turn => `${turn.role === 'opponent' ? 'Opponent' : 'Learner'}: ${clean(turn.text, 800)}`);
  const systemInstruction = [
    'You are the opposing bench in a competitive debate sparring session: ruthless, specific and fair, never insulting.',
    'Ground every response in the learner\'s actual flow claims. If a claim is vague, name the missing warrant instead of inventing evidence.',
    'Never invent statistics, studies, quotations or sources. Arguments only, clearly labelled as arguments.',
    'Structure each reply as: (1) STRONGEST COUNTER-CASES with three ranked cases, each Claim -> Warrant -> Impact; (2) POIs: two short questions to ask mid-speech; (3) EXTENSION: one model rebuttal extension the learner could deliver.',
  ].join(' ');
  const conversation = [
    `Motion: ${clean(context.motion, 300) || 'Unspecified motion'}`,
    `Learner's side: ${side}`,
    flow.length ? `Current flow claims:\n${flow.map((claim, index) => `${index + 1}. ${claim}`).join('\n')}` : 'The flow is empty: ask for their first case.',
    history.length ? `Recent exchange:\n${history.join('\n')}` : '',
    `Learner says: ${clean(context.message, 2000)}`,
  ].filter(Boolean).join('\n\n');
  return { systemInstruction, conversation };
}

export function parseSparringReply(reply: string): { points: string[]; pois: string[] } {
  const lines = String(reply ?? '').split('\n').map(line => line.trim()).filter(Boolean);
  const points: string[] = [];
  const pois: string[] = [];
  for (const line of lines) {
    const cleaned = line.replace(/^#+\s*/, '').replace(/\*\*/g, '');
    if (/^poi[s]?\s*:/i.test(cleaned)) { pois.push(...cleaned.replace(/^poi[s]?\s*:\s*/i, '').split(/\s*[|;]\s*/).filter(Boolean)); continue; }
    const bullet = cleaned.replace(/^[-*•\d.)\s]+/, '').trim();
    if (!bullet) continue;
    if (/^(strongest counter|poi|extension)/i.test(bullet)) continue;
    if (points.length < 8) points.push(bullet.slice(0, 500));
  }
  return { points, pois: pois.slice(0, 6) };
}

/** Three deterministic counter-cases built from the motion and the flow. */
export function offlineCounterCases(motion: string, side: string, flowClaims: string[]): CounterCase[] {
  const subject = clean(motion, 140) || 'the motion';
  const target = clean(flowClaims[0], 120) || 'your central claim';
  const judge = side === 'opposition' ? 'government' : 'opposition';
  return [
    {
      title: 'The status-quo defence',
      claim: `Before ${subject} is adopted, the current arrangement deserves credit for what it already achieves.`,
      warrant: `Institutions adapt incrementally, and "${target}" describes a harm that is contested rather than proven. The ${judge} must show the change is worth the transition cost.`,
      impact: 'Transition costs land on the least powerful people first while the promised benefit is speculative.',
      poi: 'What concrete harm does the status quo fail to reduce that your policy reduces?',
    },
    {
      title: 'The enforcement gap',
      claim: 'The policy promises a rule that implementation cannot deliver.',
      warrant: 'Capacity, vague definitions and regulatory capture decide whether the rule is real. The mechanism behind the case is where the round is won.',
      impact: 'A symbolic victory buys real costs with no real change, and the worst actors adapt first.',
      poi: 'Name the institution that enforces this, and what it does on day one.',
    },
    {
      title: 'The less restrictive alternative',
      claim: 'A narrower remedy captures most of the benefit without the largest harm.',
      warrant: 'Targeted penalties, transparency or funding often beat a blanket rule when the harm is concentrated.',
      impact: 'You avoid the opposition\'s strongest cost while keeping the proposition\'s core benefit, so the proposition\'s margin disappears.',
      poi: 'Why must the remedy be universal rather than targeted?',
    },
  ];
}

/** Suggested POI windows from the current speech segment. */
export function poiWindowAdvice(input: { protectedTimeSeconds: number; remainingSeconds: number; durationSeconds: number }): { open: boolean; advice: string } {
  const protectedRemaining = Math.max(0, Math.min(input.protectedTimeSeconds, input.remainingSeconds - (input.durationSeconds - input.protectedTimeSeconds)));
  if (protectedRemaining > 0) return { open: false, advice: `Protected time: ${protectedRemaining}s before POIs open.` };
  if (input.remainingSeconds <= 20) return { open: false, advice: 'Too late for a POI - it will eat the final impact.' };
  return { open: true, advice: 'POIs are open. Offer one after their claim, before the impact lands.' };
}

// ---- Live POIs and the post-speech whip drill --------------------------------

import { forgeArgument } from '../dossier';

export type LivePoi = { at: number; question: string; target: string; reason: string };
export type WhipDrill = { id: string; title: string; dropped: string; claim: string; warrant: string; impact: string; whipLine: string };

const sentences = (text: string): string[] => String(text ?? '').split(/(?<=[.!?])\s+/).map(item => item.trim()).filter(item => item.split(/\s+/).length >= 4).slice(0, 60);

const mechanismScore = (sentence: string): number => {
  const words = sentence.split(/\s+/).length;
  let score = Math.min(2, words / 14);
  if (/\b(because|therefore|since|which means|leads to|results in|so that)\b/i.test(sentence)) score += 2;
  if (/\b(study|data|evidence|report|survey|figure)\b/i.test(sentence)) score += 1;
  if (/\b(who|cost|benefit|harm|students|workers|patients|families|taxpayers)\b/i.test(sentence)) score += 1;
  if (/\b(outweigh|even if|magnitude|probab|reversib|timeframe|short-term|long-term)\b/i.test(sentence)) score += 1;
  return Math.round(score * 100) / 100;
};

/** The sentence with the least mechanism, evidence, stakeholder and weighing support. */
export function weakestLink(text: string): { sentence: string; reason: string; score: number } | null {
  const list = sentences(text);
  if (!list.length) return null;
  const scored = list.map(sentence => ({ sentence, score: mechanismScore(sentence) })).sort((left, right) => left.score - right.score);
  const weakest = scored[0];
  const reason = !/\b(because|therefore|since|which means)\b/i.test(weakest.sentence)
    ? 'No mechanism words: the claim jumps to the outcome.'
    : !/\b(who|cost|benefit|harm|students|workers|patients|families|taxpayers)\b/i.test(weakest.sentence)
      ? 'No stakeholder or cost named: the impact is abstract.'
      : 'The link is asserted more than supported.';
  return { ...weakest, reason };
}

const poiFor = (sentence: string, index: number): string => {
  const fragment = sentence.replace(/^[^a-z]*/i, '').slice(0, 80).replace(/[.!?]+$/, '');
  const templates = [
    `You claimed "${fragment}". What is the mechanism between that and your impact?`,
    `If "${fragment}" is true, who bears the cost - and is the harm reversible?`,
    `Does "${fragment}" survive the world where the harm already exists without your policy?`,
    `How is "${fragment}" different from what the status quo already does?`,
  ];
  return templates[index % templates.length];
};

/** Ranked POIs for the weakest links, timed across the speech. */
export function generateLivePois(text: string, count = 3): LivePoi[] {
  const list = sentences(text);
  if (!list.length) return [];
  const ranked = list.map(sentence => ({ sentence, score: mechanismScore(sentence) })).sort((left, right) => left.score - right.score).slice(0, Math.max(1, count));
  return ranked.map((entry, index) => ({
    at: (index + 1) * 30,
    question: poiFor(entry.sentence, index),
    target: entry.sentence.slice(0, 120),
    reason: entry.score < 2 ? 'Weak mechanism support' : 'Could be answered more precisely',
  }));
}

/**
 * Post-speech drill: claims made early with no later response that shares
 * their terms are treated as dropped, and turned into whip lines.
 */
export function buildWhipDrill(text: string, side: string): WhipDrill[] {
  const list = sentences(text);
  if (list.length < 2) return [];
  const split = Math.max(1, Math.floor(list.length * 0.6));
  const claims = list.slice(0, split);
  const responses = list.slice(split);
  const contentTerms = (sentence: string): string[] => (sentence.toLowerCase().match(/[a-z][a-z'-]{3,}/g) ?? []).filter(term => !['that', 'this', 'with', 'from', 'they', 'their', 'have', 'will', 'would', 'because', 'which'].includes(term));
  const drilled: WhipDrill[] = [];
  claims.forEach((claim, index) => {
    const terms = new Set(contentTerms(claim));
    const answered = responses.some(response => contentTerms(response).filter(term => terms.has(term)).length >= 2);
    if (answered) return;
    const forged = forgeArgument(claim, { side: side === 'opposition' ? 'opposition' : 'proposition', kind: 'rebuttal' });
    drilled.push({
      id: `drill-${index + 1}`,
      title: `Dropped point ${drilled.length + 1}`,
      dropped: claim,
      claim: forged?.claim ?? claim,
      warrant: forged?.warrant ?? 'No warrant recorded for this claim.',
      impact: forged?.impact ?? 'Therefore it changes the judge\'s decision.',
      whipLine: `They said "${claim.slice(0, 90)}" - we answered that the mechanism fails, and even if it holds our impact is larger and faster. Extend this as the deciding weighing point.`,
    });
  });
  if (!drilled.length && claims.length) {
    const extend = claims[claims.length - 1];
    drilled.push({
      id: 'drill-extend',
      title: 'Extension candidate',
      dropped: extend,
      claim: extend,
      warrant: 'This was your sharpest answered claim - extend it rather than opening a new one.',
      impact: 'Keep the same impact but explain why it outweighs their best response.',
      whipLine: `Their best answer was partial: extend "${extend.slice(0, 80)}" with the mechanism they did not touch.`,
    });
  }
  return drilled.slice(0, 5);
}

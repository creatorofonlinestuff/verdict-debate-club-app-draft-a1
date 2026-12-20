import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  completeExtensions, extensionToLabelling, isCompleteLabelling, preferredFromComplete, semiStableExtension,
  stableExtensions, normalizeFramework,
} from '../src/lib/dung.ts';
import { analyseForAudience, normalizeVaf } from '../src/lib/models/vaf.ts';
import { applyRebuttal, compareImpacts, expectedUtility, logOddsUpdate, sanitizeChain } from '../src/lib/models/impact.ts';
import { betweennessCentrality, bottleneckArguments, pagerank } from '../src/lib/models/centrality.ts';
import { cosineSimilarity, detectFallacyPatterns, detectTeamContradictions, responseAlignment } from '../src/lib/models/nli.ts';
import { bm25, clashAnalysis, jensenShannonDivergence, termDistribution } from '../src/lib/models/clash.ts';
import { cadenceReport, countSyllables, fleschKincaid, lexicalDiversity } from '../src/lib/models/readability.ts';
import { crossEntropy, marginalNovelty, shannonEntropy } from '../src/lib/models/entropy.ts';
import { autocorrelationPitch, fillerDensity, pauseCadence, prosodySummary, speakingRate } from '../src/lib/models/prosody.ts';
import { conservativeRating, newSkillRating, plackettLuceUpdate, updateMultiTeamRatings } from '../src/lib/models/ratings.ts';
import { assignSides, optimalPairings } from '../src/lib/models/pairing.ts';
import { calibrateSpeakerPoints, estimateFacets } from '../src/lib/models/mfrm.ts';
import { fitBtlSideBias, motionBalanceAudit } from '../src/lib/models/btl.ts';
import { prepAllocation, recommendPoi, solveZeroSum } from '../src/lib/models/minimax.ts';
import { buildSparringPrompt, offlineCounterCases, parseSparringReply, poiWindowAdvice } from '../src/lib/models/sparring.ts';
import { scoreRubric, toSpeakerPoints } from '../src/lib/models/rubric.ts';

// ---- 1. Dung labellings ------------------------------------------------------

test('complete, stable and semi-stable extensions of a mutual attack', () => {
  const framework = normalizeFramework({ arguments: ['a', 'b'], attacks: [['a', 'b'], ['b', 'a']] });
  const complete = completeExtensions(framework).map(extension => extension.join(',')).sort();
  assert.deepEqual(complete, ['', 'a', 'b']);
  assert.deepEqual(stableExtensions(framework).map(extension => extension.join(',')).sort(), ['a', 'b']);
  assert.deepEqual(semiStableExtension(framework), ['a']);
});

test('a chain has one complete extension and an odd cycle has none stable', () => {
  const chain = normalizeFramework({ arguments: ['a', 'b', 'c'], attacks: [['a', 'b'], ['b', 'c']] });
  assert.deepEqual(completeExtensions(chain), [['a', 'c']]);
  assert.deepEqual(stableExtensions(chain), [['a', 'c']]);
  const cycle = normalizeFramework({ arguments: ['a', 'b', 'c'], attacks: [['a', 'b'], ['b', 'c'], ['c', 'a']] });
  assert.deepEqual(stableExtensions(cycle), []);
  assert.deepEqual(semiStableExtension(cycle), []);
});

test('labellings round-trip and validate', () => {
  const framework = normalizeFramework({ arguments: ['a', 'b'], attacks: [['a', 'b']] });
  const labelling = extensionToLabelling(framework, ['a']);
  assert.equal(labelling.a, 'in');
  assert.equal(labelling.b, 'out');
  assert.equal(isCompleteLabelling(framework, labelling), true);
  assert.equal(isCompleteLabelling(framework, extensionToLabelling(framework, ['b'])), false);
  assert.deepEqual(preferredFromComplete(framework), [['a']]);
});

// ---- 2. Value-Based Argumentation -------------------------------------------

test('audiences with different value orders reach different grounded extensions', () => {
  const vaf = normalizeVaf({
    framework: { arguments: ['a', 'b'], attacks: [['a', 'b'], ['b', 'a']] },
    argumentValues: { a: 'equity', b: 'security' },
    audiences: [
      { id: 'rights', name: 'Rights-first', values: ['dignity', 'equity', 'security', 'prosperity'] },
      { id: 'security', name: 'Security-first', values: ['security', 'prosperity', 'dignity', 'equity'] },
    ],
  });
  assert.deepEqual(analyseForAudience(vaf, 'rights').grounded, ['a']);
  assert.deepEqual(analyseForAudience(vaf, 'security').grounded, ['b']);
});

// ---- 3. Impact calculus -----------------------------------------------------

test('expected utility multiplies the chain and discounts by timeframe', () => {
  const chain = sanitizeChain({ link: 0.5, internalLink: 0.5, brink: 1, magnitude: 100, timeframeYears: 1 });
  assert.equal(expectedUtility(chain), 25);
  assert.ok(expectedUtility({ ...chain, magnitude: 80 }) > 0);
  assert.ok(expectedUtility({ ...chain, timeframeYears: 4 }) < expectedUtility(chain));
});

test('Bayesian updates and rebuttals move probability in the right direction', () => {
  assert.ok(logOddsUpdate(0.5, 4) > 0.5);
  assert.ok(logOddsUpdate(0.5, 0.25) < 0.5);
  const chain = sanitizeChain({ link: 0.8, internalLink: 0.7, brink: 0.9, magnitude: 50, timeframeYears: 2 });
  assert.ok(expectedUtility(applyRebuttal(chain, 'link', 0.3)) < expectedUtility(chain));
});

test('comparing impacts names a winner and a rationale', () => {
  const strong = { label: 'Strong', chain: sanitizeChain({ link: 0.9, internalLink: 0.9, brink: 0.9, magnitude: 90, timeframeYears: 1 }) };
  const weak = { label: 'Weak', chain: sanitizeChain({ link: 0.3, internalLink: 0.3, brink: 0.4, magnitude: 20, timeframeYears: 10 }) };
  const comparison = compareImpacts(strong, weak);
  assert.equal(comparison.winner, 'first');
  assert.ok(comparison.margin > 0);
  assert.match(comparison.rationale, /outweighs/);
});

// ---- 4. Centrality ----------------------------------------------------------

test('PageRank and betweenness find structural hubs', () => {
  const nodes = ['a', 'b', 'c'];
  const rank = pagerank(nodes, [['a', 'b'], ['a', 'c'], ['b', 'c']], { iterations: 60 });
  assert.ok(rank.c > rank.a);
  const between = betweennessCentrality(nodes, [['a', 'b'], ['b', 'c']]);
  assert.ok(between.b > 0);
  assert.equal(between.a, 0);
});

test('bottleneck arguments report downstream collapse', () => {
  const framework = normalizeFramework({ arguments: ['a', 'b', 'c'], attacks: [['a', 'b'], ['b', 'c']] });
  const [top] = bottleneckArguments(framework, 1);
  assert.equal(top.argument, 'b');
  assert.ok(top.betweenness > 0);
});

// ---- 5. NLI -----------------------------------------------------------------

test('cosine similarity and response alignment', () => {
  const similar = cosineSimilarity('school uniforms reduce distraction', 'school uniforms reduce distraction for students');
  assert.ok(similar > 0.6);
  const alignment = responseAlignment('ban phones to reduce distraction', 'phones distract students so a ban reduces distraction');
  assert.notEqual(alignment.verdict, 'tangent');
  assert.ok(alignment.sharedTerms.length > 0);
});

test('same-side contradictions flag knifing', () => {
  const contradictions = detectTeamContradictions([
    { id: 'p1', side: 'proposition', text: 'We should ban phones in schools because they distract students.' },
    { id: 'p2', side: 'proposition', text: 'We should not ban phones in schools because distraction evidence is weak.' },
    { id: 'o1', side: 'opposition', text: 'Phones are useful learning tools.' },
  ]);
  assert.equal(contradictions.length, 1);
  assert.equal(contradictions[0].a, 'p1');
  assert.match(contradictions[0].reason, /knifing|polarity/i);
});

test('fallacy patterns are detected with evidence', () => {
  const flags = detectFallacyPatterns('Either we ban it or nothing changes. All students cheat because one case was caught.');
  const labels = flags.map(flag => flag.label);
  assert.ok(labels.includes('False dichotomy'));
  assert.ok(labels.includes('Hasty generalisation'));
  assert.ok(flags.every(flag => flag.evidence.length > 0));
});

// ---- 11. Clash divergence ---------------------------------------------------

test('Jensen-Shannon divergence is zero for identical distributions', () => {
  const vocabulary = ['ai', 'school', 'outcome'];
  assert.equal(jensenShannonDivergence(termDistribution('ai school outcome', vocabulary), termDistribution('ai school outcome', vocabulary)), 0);
});

test('clash responsiveness separates engagement from talking past', () => {
  const engaged = clashAnalysis('AI improves learning outcomes in schools', 'AI in schools improves outcomes for students');
  const tangent = clashAnalysis('AI improves learning outcomes in schools', 'the cafeteria menu should change on fridays');
  assert.ok(engaged.responsiveness > tangent.responsiveness);
  assert.equal(tangent.verdict, 'talking past');
  assert.ok(engaged.sharedTerms.includes('schools') || engaged.sharedTerms.includes('improves') || engaged.sharedTerms.includes('outcomes'));
});

test('BM25 ranks the matching document first', () => {
  const ranked = bm25('public transport fares', [
    { id: 'match', text: 'free public transport fares for students' },
    { id: 'other', text: 'the cafeteria menu changes' },
  ]);
  assert.equal(ranked[0].id, 'match');
});

// ---- 12. Readability ---------------------------------------------------------

test('syllables, Flesch-Kincaid and lexical diversity', () => {
  assert.equal(countSyllables('cat'), 1);
  assert.equal(countSyllables('debate'), 2);
  const simple = fleschKincaid('The cat sat. The dog ran.');
  const complex = fleschKincaid('Notwithstanding the manifold complexities inherent in regulatory implementation, bureaucratic institutions systematically demonstrate considerable resistance to transformative policy architectures.');
  assert.ok(complex.grade > simple.grade);
  assert.ok(complex.readingEase < simple.readingEase);
  assert.ok(lexicalDiversity('alpha beta gamma delta epsilon zeta') > lexicalDiversity('alpha alpha alpha alpha alpha alpha'));
});

test('cadence report scores structure and gives drills', () => {
  const report = cadenceReport('We should act because the harm is real. We should act because delay costs lives. We should act now. Therefore the proposition wins.');
  assert.ok(report.score >= 0 && report.score <= 100);
  assert.ok(report.advice.length > 0);
  assert.ok(report.devices.some(device => device.device === 'anaphora'));
});

// ---- 16. Entropy -------------------------------------------------------------

test('Shannon entropy separates repetition from variety', () => {
  assert.equal(shannonEntropy('alpha alpha alpha'), 0);
  assert.equal(shannonEntropy('alpha beta alpha beta'), 1);
  assert.ok(shannonEntropy('alpha beta gamma delta') > shannonEntropy('alpha beta alpha beta'));
});

test('marginal novelty flags re-hashing', () => {
  const previous = ['The proposition claims that funding reduces harm because access improves outcomes.'];
  const repeat = marginalNovelty(previous, 'The proposition claims that funding reduces harm because access improves outcomes.');
  const fresh = marginalNovelty(previous, 'The extension turns to enforcement capacity: inspectors are underfunded and capture favours incumbents.');
  assert.ok(repeat.novelty < fresh.novelty);
  assert.equal(repeat.verdict, 'mostly repetitive');
  assert.equal(fresh.verdict, 'fresh extension');
  assert.ok(crossEntropy('alpha beta', 'zeta eta theta') > crossEntropy('alpha beta', 'alpha beta'));
});

// ---- 13. Prosody -------------------------------------------------------------

function tone(frequency: number, seconds = 0.5, sampleRate = 44100): Float32Array {
  const samples = new Float32Array(Math.floor(seconds * sampleRate));
  for (let index = 0; index < samples.length; index += 1) samples[index] = Math.sin((2 * Math.PI * frequency * index) / sampleRate) * 0.4;
  return samples;
}

function chirp(): Float32Array {
  const sampleRate = 44100;
  const samples = new Float32Array(Math.floor(0.5 * sampleRate));
  let phase = 0;
  for (let index = 0; index < samples.length; index += 1) {
    const frequency = index < samples.length / 2 ? 120 : 320;
    phase += (2 * Math.PI * frequency) / sampleRate;
    samples[index] = Math.sin(phase) * 0.4;
  }
  return samples;
}

test('autocorrelation pitch tracks synthetic tones', () => {
  const frame = tone(100).subarray(0, 1024);
  const pitch = autocorrelationPitch(frame, 44100);
  assert.ok(Math.abs(pitch - 100) < 6, `expected ~100Hz, got ${pitch}`);
  const high = autocorrelationPitch(tone(200).subarray(0, 1024), 44100);
  assert.ok(Math.abs(high - 200) < 10, `expected ~200Hz, got ${high}`);
  assert.equal(autocorrelationPitch(new Float32Array(1024), 44100), 0);
});

test('prosody summary separates monotone from varied delivery', () => {
  const flat = prosodySummary(tone(150), 44100);
  const varied = prosodySummary(chirp(), 44100);
  assert.ok(Math.abs(flat.meanPitch - 150) < 8, `mean pitch ${flat.meanPitch}`);
  assert.equal(flat.monotoneRisk, 'high');
  assert.ok(varied.pitchStdDev > flat.pitchStdDev);
});

test('speaking rate, fillers and pauses', () => {
  const transcript = Array.from({ length: 120 }, () => 'word').join(' ');
  assert.equal(speakingRate(transcript, 60).verdict, 'steady');
  const fillers = fillerDensity('um like basically this is um fine');
  assert.equal(fillers.total, 4);
  assert.ok(fillers.perHundredWords > 0);
  const samples = new Float32Array(44100);
  for (let index = 22050; index < 33000; index += 1) samples[index] = Math.sin((2 * Math.PI * 200 * index) / 44100) * 0.5;
  const pauses = pauseCadence(samples, 44100);
  assert.ok(pauses.pauses >= 1);
});

// ---- 6. Multi-team ratings ---------------------------------------------------

test('Plackett-Luce ranks a BP room and shrinks uncertainty', () => {
  const initial = [newSkillRating(), newSkillRating(), newSkillRating(), newSkillRating()];
  const updated = plackettLuceUpdate(initial, [0, 1, 2, 3]);
  assert.ok(updated[0].mu > updated[3].mu);
  assert.ok(updated[0].mu > initial[0].mu);
  assert.ok(updated[3].mu < initial[3].mu);
  assert.ok(updated.every((rating, index) => rating.sigma < initial[index].sigma));
  assert.ok(conservativeRating(updated[0]) < updated[0].mu);
});

test('multi-team updates keep unrelated ratings', () => {
  const next = updateMultiTeamRatings({ alpha: newSkillRating(), untouched: { mu: 30, sigma: 4 } }, ['alpha', 'beta', 'gamma', 'delta']);
  assert.deepEqual(next.untouched, { mu: 30, sigma: 4 });
  assert.ok(next.beta);
});

// ---- 7. Weighted pairing -----------------------------------------------------

test('optimal pairing matches brackets before raw order', () => {
  const teams = [
    { id: 'a', power: 10 }, { id: 'b', power: 9 }, { id: 'c', power: 1 }, { id: 'd', power: 0 },
  ];
  const outcome = optimalPairings(teams);
  assert.equal(outcome.exact, true);
  const pairs = outcome.pairings.map(([first, second]) => [first, second].sort().join('~')).sort();
  assert.deepEqual(pairs, ['a~b', 'c~d']);
});

test('pairing avoids rematches and gives the bye to the lowest un-byed team', () => {
  const teams = [
    { id: 'a', power: 5 }, { id: 'b', power: 5 }, { id: 'c', power: 5 }, { id: 'd', power: 5 },
  ];
  const outcome = optimalPairings(teams, { rematches: [['a', 'b']] });
  assert.ok(!outcome.pairings.some(([first, second]) => [first, second].sort().join('~') === 'a~b'));
  const odd = optimalPairings([{ id: 'x', power: 5 }, { id: 'y', power: 3 }, { id: 'z', power: 1 }], { byeHistory: ['z'] });
  assert.equal(odd.bye, 'y');
  const sides = assignSides({ id: 'p', power: 5, propCount: 3, oppCount: 0 }, { id: 'q', power: 5, propCount: 0, oppCount: 3 });
  assert.equal(sides.opposition, 'p');
});

// ---- 8. MFRM -----------------------------------------------------------------

test('judge severity separates strict from lenient panels', () => {
  const result = estimateFacets([
    { judge: 'strict', speaker: 's1', score: 70 }, { judge: 'strict', speaker: 's2', score: 72 },
    { judge: 'lenient', speaker: 's1', score: 80 }, { judge: 'lenient', speaker: 's2', score: 82 },
  ]);
  assert.ok(result.judgeSeverity.strict < result.judgeSeverity.lenient);
  assert.ok(result.fit.strict.infit >= 0 && result.fit.strict.outfit >= 0);
  assert.equal(result.fit.strict.observations, 2);
  assert.ok(calibrateSpeakerPoints({ judge: 'strict', speaker: 's1', score: 70 }, result) > 70);
});

// ---- 9. BTL side bias ----------------------------------------------------------

test('BTL detects a proposition edge and audits motions', () => {
  const oneSided = fitBtlSideBias([
    { prop: 'a', opp: 'b', winner: 'prop' }, { prop: 'a', opp: 'b', winner: 'prop' }, { prop: 'a', opp: 'b', winner: 'prop' },
  ]);
  assert.ok(oneSided.sideBias > 0);
  assert.equal(oneSided.balanced, false);
  const balanced = fitBtlSideBias([
    { prop: 'a', opp: 'b', winner: 'prop' }, { prop: 'c', opp: 'd', winner: 'opp' },
    { prop: 'e', opp: 'f', winner: 'prop' }, { prop: 'g', opp: 'h', winner: 'opp' },
  ]);
  assert.ok(Math.abs(balanced.sideBias) < 0.2);
  const audit = motionBalanceAudit([
    { prop: 'a', opp: 'b', winner: 'prop', motion: 'One-sided' }, { prop: 'c', opp: 'd', winner: 'prop', motion: 'One-sided' }, { prop: 'e', opp: 'f', winner: 'prop', motion: 'One-sided' },
  ]);
  assert.equal(audit[0].flagged, true);
});

// ---- 10. Minimax ----------------------------------------------------------------

test('zero-sum solver finds the matching-pennies value', () => {
  const solution = solveZeroSum([[1, -1], [-1, 1]], 3000);
  assert.ok(Math.abs(solution.value) < 0.15, `value ${solution.value}`);
  assert.ok(solution.rowStrategy.every(value => value > 0.25 && value < 0.75));
});

test('prep allocation spends the whole budget and POI advice decides', () => {
  const allocation = prepAllocation(30, ['Case', 'Rebuttal'], ['Aggressive', 'Defensive'], [[3, 1], [1, 2]]);
  assert.equal(allocation.tasks.reduce((sum, task) => sum + task.minutes, 0), 30);
  assert.ok(allocation.tasks.every(task => task.minutes >= 0));
  assert.ok(allocation.guidance.length > 10);
  const decision = recommendPoi({ answerStrength: 0.9, opponentSkill: 0.2, timeLeftSeconds: 90, pointsBehind: false });
  assert.equal(decision.recommend, 'accept');
  assert.equal(recommendPoi({ answerStrength: 0.1, opponentSkill: 0.95, timeLeftSeconds: 10, pointsBehind: false }).recommend, 'decline');
});

// ---- 14. Sparring ---------------------------------------------------------------

test('sparring prompts carry the motion and flow, and parse POIs', () => {
  const prompt = buildSparringPrompt({ motion: 'This House would ban phones', side: 'proposition', flowClaims: ['Phones distract students'], history: [{ role: 'learner', text: 'My case is ready' }], message: 'Attack me' });
  assert.match(prompt.conversation, /ban phones/);
  assert.match(prompt.conversation, /Phones distract students/);
  assert.match(prompt.systemInstruction, /Never invent statistics/);
  const parsed = parseSparringReply('STRONGEST COUNTER-CASES\n- Case one\n- Case two\nPOI: What is your mechanism? | Who bears the cost?');
  assert.equal(parsed.points.length, 2);
  assert.equal(parsed.pois.length, 2);
});

test('offline counter cases are complete and POI windows respect protected time', () => {
  const cases = offlineCounterCases('This House would ban phones', 'proposition', ['Phones distract students']);
  assert.equal(cases.length, 3);
  assert.ok(cases.every(item => item.claim && item.warrant && item.impact && item.poi));
  assert.equal(poiWindowAdvice({ protectedTimeSeconds: 60, remainingSeconds: 450, durationSeconds: 480 }).open, false);
  assert.equal(poiWindowAdvice({ protectedTimeSeconds: 60, remainingSeconds: 300, durationSeconds: 480 }).open, true);
});

// ---- 15. Rubric ------------------------------------------------------------------

test('rubric scoring rewards mechanism, weighing and clash', () => {
  const strong = scoreRubric({
    transcript: 'Because enforcement is underfunded, the ban therefore fails on its own terms. Even if the harm is large, the timeframe is short and reversible, so on balance the proposition outweighs. We extend this to rural clinics which means the impact is magnitude 80 within two years.',
    survivedArguments: 4, totalArguments: 5, wpm: 125, fillerRate: 1, pitchVariance: 30, clashResponsiveness: 0.8, elapsedSeconds: 90,
  }, 'wsdc');
  const weak = scoreRubric({ transcript: 'Phones are bad. We should stop them.', survivedArguments: 1, totalArguments: 5, wpm: 40, fillerRate: 12, pitchVariance: 2, clashResponsiveness: 0.1 }, 'wsdc');
  assert.ok(strong.total > weak.total);
  assert.ok(strong.content > weak.content);
  assert.ok(strong.drills.length > 0);
  const points = toSpeakerPoints(strong.total, 'wsdc');
  assert.ok(points >= 60 && points <= 80);
  const bpPoints = toSpeakerPoints(strong.total, 'bp');
  assert.ok(bpPoints >= 50 && bpPoints <= 100);
  assert.equal(scoreRubric({ transcript: 'x' }, 'myp').criteria.length, 4);
});

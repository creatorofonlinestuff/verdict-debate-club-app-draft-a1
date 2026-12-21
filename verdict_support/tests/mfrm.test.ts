import assert from 'node:assert/strict';
import { test } from 'node:test';
import { calibratedScore, categoryDistribution, fitMfrm, type FacetResponse } from '../src/lib/math/mfrm.ts';

function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6D2B79F5) >>> 0;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

const THRESHOLDS = [-1.8, -0.6, 0.6, 1.8];

function drawCategory(eta: number, random: () => number): number {
  const { probs } = categoryDistribution(eta, THRESHOLDS);
  const u = random();
  let cumulative = 0;
  for (let category = 0; category < probs.length; category += 1) {
    cumulative += probs[category];
    if (u < cumulative) return category;
  }
  return probs.length - 1;
}

function syntheticResponses(): FacetResponse[] {
  const random = mulberry32(20261221);
  const abilities = [-1.4, -1, -0.6, -0.2, 0.2, 0.6, 1, 1.4];
  const judges = [{ id: 'harsh', severity: 1.5 }, { id: 'mid', severity: 0 }, { id: 'lenient', severity: -1.5 }];
  const criteria = [{ id: 'matter', difficulty: -0.5 }, { id: 'style', difficulty: 0.5 }];
  const sides = [{ id: 'prop', advantage: 0.4 }, { id: 'opp', advantage: -0.4 }] as const;
  const responses: FacetResponse[] = [];
  abilities.forEach((ability, speakerIndex) => {
    for (const judge of judges) {
      for (const criterion of criteria) {
        for (const side of sides) {
          for (let rep = 0; rep < 4; rep += 1) {
            const eta = ability - judge.severity - criterion.difficulty - side.advantage;
            responses.push({
              speaker: `s${speakerIndex}`,
              judge: judge.id,
              criterion: criterion.id,
              side: side.id,
              score: drawCategory(eta, random),
            });
          }
        }
      }
    }
  });
  return responses;
}

test('MFRM separates harsh and lenient judges by roughly the injected gap', () => {
  const responses = syntheticResponses();
  const result = fitMfrm(responses, { minScore: 0, maxScore: 4 });
  assert.equal(result.responses, responses.length);
  assert.equal(result.scale.categories, 5);
  assert.equal(result.thresholds.length, 4);
  const severity = Object.fromEntries(result.judges.map(judge => [judge.id, judge.measure]));
  assert.ok(severity.harsh > severity.mid, 'harsh judge must be measured stricter than the middle judge');
  assert.ok(severity.mid > severity.lenient, 'middle judge must be stricter than the lenient judge');
  assert.ok(Math.abs((severity.harsh - severity.lenient) - 3) < 1.2, `expected about 3 logits, got ${severity.harsh - severity.lenient}`);
  assert.ok(result.judges.every(judge => judge.ci95[0] <= judge.measure && judge.measure <= judge.ci95[1]));
});

test('speaker ability is recovered and the 95% intervals mostly cover the truth', () => {
  const truth = [-1.4, -1, -0.6, -0.2, 0.2, 0.6, 1, 1.4];
  const result = fitMfrm(syntheticResponses(), { minScore: 0, maxScore: 4 });
  const estimates = truth.map((_, index) => result.speakers.find(speaker => speaker.id === `s${index}`)?.measure ?? Number.NaN);
  const mean = (values: number[]) => values.reduce((left, right) => left + right, 0) / values.length;
  const centeredTruth = truth.map(value => value - mean(truth));
  const centeredEstimates = estimates.map(value => value - mean(estimates));
  const dot = centeredTruth.reduce((total, value, index) => total + value * centeredEstimates[index], 0);
  const norm = (values: number[]) => Math.sqrt(values.reduce((total, value) => total + value * value, 0));
  const correlation = dot / (norm(centeredTruth) * norm(centeredEstimates));
  assert.ok(correlation > 0.8, `expected a strong recovery, got r=${correlation.toFixed(3)}`);
  const covered = result.speakers.filter(speaker => {
    const expected = truth[Number(speaker.id.slice(1))];
    return speaker.ci95[0] <= expected && expected <= speaker.ci95[1];
  }).length;
  assert.ok(covered >= 6, `expected at least 6 of 8 intervals to cover the truth, got ${covered}`);
});

test('a harsh judge does not penalise the calibrated score', () => {
  // eta = theta - alpha, so a harsh judge (alpha > 0) must have alpha added back.
  assert.equal(calibratedScore(70, 1.5), 71.5);
  assert.equal(calibratedScore(70, -1.5), 68.5);
  assert.equal(calibratedScore(70, 0), 70);
});

test('the category distribution is a proper probability mass', () => {
  for (const eta of [-2, -0.3, 0, 0.7, 2.5]) {
    const shape = categoryDistribution(eta, THRESHOLDS);
    const total = shape.probs.reduce((left, right) => left + right, 0);
    assert.ok(Math.abs(total - 1) < 1e-9);
    assert.ok(shape.expected >= 0 && shape.expected <= THRESHOLDS.length);
    assert.ok(shape.variance >= 0);
    assert.ok(Math.abs(shape.cumulative[0] - 1) < 1e-9);
    for (let step = 1; step < shape.cumulative.length; step += 1) {
      assert.ok(shape.cumulative[step] <= shape.cumulative[step - 1] + 1e-12);
    }
  }
  // A strong positive eta pushes almost everyone into the top category.
  assert.ok(categoryDistribution(6, THRESHOLDS).cumulative[THRESHOLDS.length] > 0.8);
  assert.ok(categoryDistribution(-6, THRESHOLDS).cumulative[THRESHOLDS.length] < 0.2);
});

test('a single-category dataset degrades gracefully', () => {
  const result = fitMfrm([
    { speaker: 'a', judge: 'j1', score: 5 },
    { speaker: 'b', judge: 'j1', score: 5 },
  ], { minScore: 5, maxScore: 5 });
  assert.ok(result.warnings.some(warning => /one category/i.test(warning)));
  assert.deepEqual(result.thresholds, []);
  assert.ok(result.speakers.every(speaker => speaker.measure === 0));
});

test('MFRM rejects an empty rubric', () => {
  assert.throws(() => fitMfrm([]), /at least one/i);
});

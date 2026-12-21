import assert from 'node:assert/strict';
import { test } from 'node:test';
import { calibratedSpeakerScore, calibrateMfrm } from '../src/lib/math/mfrmCalibration.ts';
import type { FacetResponse } from '../src/lib/math/mfrm.ts';

const abilities = [-1.2, -0.6, 0, 0.6, 1.2];
const judges = [{ id: 'harsh', severity: 1 }, { id: 'mid', severity: 0 }, { id: 'lenient', severity: -1 }];
const criteria = ['matter', 'style'];

function syntheticResponses(): FacetResponse[] {
  const responses: FacetResponse[] = [];
  abilities.forEach((ability, speakerIndex) => {
    for (const judge of judges) {
      for (const criterion of criteria) {
        for (let rep = 0; rep < 3; rep += 1) {
          const noise = ((speakerIndex + rep + criterion.length) % 3 - 1) * 0.35;
          const raw = 5 + ability - judge.severity + (criterion === 'style' ? 0.3 : -0.2) + noise;
          responses.push({
            speaker: `s${speakerIndex}`,
            judge: judge.id,
            criterion,
            side: rep % 2 ? 'opp' : 'prop',
            score: Math.max(0, Math.min(10, Math.round(raw))),
          });
        }
      }
    }
  });
  // One judge whose scores are wild: alternating floor and ceiling for every card.
  ['matter', 'style'].forEach(criterion => {
    abilities.forEach((_, speakerIndex) => {
      for (let rep = 0; rep < 4; rep += 1) {
        responses.push({
          speaker: `s${speakerIndex}`,
          judge: 'wild',
          criterion,
          side: rep % 2 ? 'opp' : 'prop',
          score: rep % 2 ? 0 : 10,
        });
      }
    });
  });
  return responses;
}

test('the Fisher-scoring refinement never lowers the log-likelihood', () => {
  const result = calibrateMfrm(syntheticResponses(), { minScore: 0, maxScore: 10 });
  assert.equal(result.monotone, true);
  assert.ok(result.logLikelihoodHistory.length >= 2);
  result.logLikelihoodHistory.forEach((value, index) => {
    if (index > 0) assert.ok(value >= result.logLikelihoodHistory[index - 1] - 1e-6, `history ${result.logLikelihoodHistory.join(', ')}`);
  });
  for (const step of result.iterations) assert.ok(Number.isFinite(step.logLikelihood));
});

test('a wild judge is flagged erratic by the outfit mean-square residual', () => {
  const result = calibrateMfrm(syntheticResponses(), { minScore: 0, maxScore: 10, outfitFlag: 1.5 });
  const wild = result.judges.find(row => row.id === 'wild');
  assert.ok(wild);
  assert.ok(wild.outfit > 1.5, `outfit ${wild.outfit}`);
  assert.equal(wild.flag, 'erratic');
  assert.ok(result.flags.some(line => line.includes('wild')));
});

test('a harsh judge is labelled by severity, not by fit', () => {
  const result = calibrateMfrm(syntheticResponses(), { minScore: 0, maxScore: 10 });
  const harsh = result.judges.find(row => row.id === 'harsh');
  assert.ok(harsh);
  assert.ok(harsh.measure > 0);
});

test('calibration reads the ballots and leaves them byte-identical', () => {
  const responses = syntheticResponses();
  const before = JSON.parse(JSON.stringify(responses)) as FacetResponse[];
  const result = calibrateMfrm(responses, { minScore: 0, maxScore: 10 });
  assert.deepEqual(responses, before);
  assert.equal(result.rawBallotsUntouched, true);
});

test('every fit diagnostic is finite and the speaker list is covered', () => {
  const result = calibrateMfrm(syntheticResponses(), { minScore: 0, maxScore: 10 });
  for (const row of [...result.judges, ...result.speakers]) {
    assert.ok(Number.isFinite(row.outfit));
    assert.ok(Number.isFinite(row.infit));
    assert.ok(row.outfit >= 0);
    assert.ok(row.responses > 0);
  }
  assert.equal(result.speakers.length, abilities.length);
});

test('the calibrated score adds judge severity back', () => {
  assert.equal(calibratedSpeakerScore(18, 0.5), 18.5);
  assert.equal(calibratedSpeakerScore(18, -0.5), 17.5);
});

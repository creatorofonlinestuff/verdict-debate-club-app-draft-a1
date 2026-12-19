import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fingerprintSimilarity, tabulateBallots } from '../api/_lib/engines.ts';

test('ballot tabulation ranks wins, then speaker points, then rank sum', () => {
  const standings = tabulateBallots([
    { judge: 'j1', ranks: ['alpha', 'beta'], speakerPoints: { alpha: 75, beta: 74 } },
    { judge: 'j2', ranks: ['beta', 'alpha'], speakerPoints: { alpha: 76.5, beta: 76 } },
  ]);
  assert.equal(standings.length, 2);
  assert.equal(standings[0].team, 'alpha');
  assert.equal(standings[0].wins, 1);
  assert.equal(standings[0].points, 151.5);
  assert.equal(standings[0].rankSum, 3);
  assert.equal(standings[1].team, 'beta');
  assert.equal(tabulateBallots([]).length, 0);
  assert.equal(tabulateBallots([{ ranks: ['', 'solo'] }])[0].rankSum, 2);
});

test('fingerprint similarity recognises a browser update but not a new machine', () => {
  const base = { userAgent: 'Mozilla/5.0 Chrome/130', language: 'en-IN', timezone: 'Asia/Kolkata', platform: 'Win32', screenWidth: 1920, screenHeight: 1080, hardwareConcurrency: 8 };
  assert.ok(fingerprintSimilarity(base, { ...base, userAgent: 'Mozilla/5.0 Chrome/131' }) >= 0.8);
  const other = { userAgent: 'Mozilla/5.0 Safari/17', language: 'fr-FR', timezone: 'Europe/Paris', platform: 'MacIntel', screenWidth: 1366, screenHeight: 768, hardwareConcurrency: 4 };
  assert.ok(fingerprintSimilarity(base, other) <= 0.35);
  assert.equal(fingerprintSimilarity({}, {}), 0);
});

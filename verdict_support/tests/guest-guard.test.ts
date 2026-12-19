import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  appealAllowance, evaluateGuestCap, normalizeAppealDecision, normalizeGuestCap, offlineAppealDecision,
} from '../shared/guest-guard.js';

test('the guest cap is bounded to a sane 2-5 range', () => {
  assert.equal(normalizeGuestCap(undefined), 3);
  assert.equal(normalizeGuestCap(0), 2);
  assert.equal(normalizeGuestCap(99), 5);
  assert.equal(normalizeGuestCap('4'), 4);
});

test('the same device is blocked at the cap, but a new device on a shared IP is not', () => {
  const sameDevice = evaluateGuestCap({ ipCount: 3, deviceCount: 3, cap: 3 });
  assert.equal(sameDevice.allowed, false);
  assert.equal(sameDevice.sharedNetwork, false);
  assert.match(sameDevice.reason, /device/);

  const sharedNetwork = evaluateGuestCap({ ipCount: 4, deviceCount: 0, cap: 3 });
  assert.equal(sharedNetwork.allowed, true);
  assert.equal(sharedNetwork.sharedNetwork, true);

  const farOver = evaluateGuestCap({ ipCount: 8, deviceCount: 0, cap: 3 });
  assert.equal(farOver.allowed, false);
  assert.equal(farOver.sharedNetwork, true);

  const exempt = evaluateGuestCap({ ipCount: 40, deviceCount: 0, cap: 3, networkExempt: true });
  assert.equal(exempt.allowed, true);

  assert.equal(evaluateGuestCap({ ipCount: 0, deviceCount: 0 }).allowed, true);
});

test('appeals are limited to two per rolling day', () => {
  const now = 1_800_000_000_000;
  assert.equal(appealAllowance([], now).canAppeal, true);
  const once = appealAllowance([now - 1000], now);
  assert.equal(once.remaining, 1);
  const twice = appealAllowance([now - 1000, now - 500], now);
  assert.equal(twice.canAppeal, false);
  assert.equal(twice.nextAtMs, now - 1000 + 86_400_000);
  assert.equal(appealAllowance([now - 86_400_001], now).canAppeal, true);
  assert.equal(appealAllowance(['junk', null], now).remaining, 2);
});

test('AI appeal decisions are strictly parsed', () => {
  const accepted = normalizeAppealDecision({ approved: true, confidence: 1.7, reason: '  Shared school Wi-Fi  ', temporaryPassHours: 999 });
  assert.deepEqual(accepted, { approved: true, confidence: 1, reason: 'Shared school Wi-Fi', temporaryPassHours: 168 });
  assert.equal(normalizeAppealDecision({ approved: true }), null);
  assert.equal(normalizeAppealDecision({ approved: true, reason: 'ok', confidence: -3 })?.confidence, 0);
  assert.equal(normalizeAppealDecision(null), null);
  assert.equal(normalizeAppealDecision('approve')?.approved, undefined);
});

test('the offline fallback never overrides a denial and needs real activity', () => {
  assert.equal(offlineAppealDecision({ activityCount: 10, accountAgeDays: 3, priorDenials: 1 }).approved, false);
  assert.equal(offlineAppealDecision({ activityCount: 0, accountAgeDays: 0 }).approved, false);
  const approved = offlineAppealDecision({ activityCount: 4, accountAgeDays: 2, sharedNetwork: true });
  assert.equal(approved.approved, true);
  assert.equal(approved.temporaryPassHours, 24);
  assert.match(approved.reason, /Local review/);
});

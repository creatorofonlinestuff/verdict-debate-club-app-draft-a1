import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CALM_STATUS_LABELS, clubStatusLabel, forbiddenUiTerm, FORBIDDEN_UI_TERMS } from '../src/lib/club/statusLabels.ts';

test('every connection state maps to a calm, jargon-free label', () => {
  for (const online of [true, false]) {
    for (const status of ['connecting', 'connected', 'offline'] as const) {
      const label = clubStatusLabel({ online, status });
      assert.ok(CALM_STATUS_LABELS.includes(label as typeof CALM_STATUS_LABELS[number]), `${online}/${status}: ${label}`);
      assert.equal(forbiddenUiTerm(label), null, `${label} leaks internal vocabulary`);
    }
  }
});

test('the offline state wins even when a local transport still works', () => {
  assert.equal(clubStatusLabel({ online: false, status: 'connected' }), 'Offline — changes saved on device');
  assert.equal(clubStatusLabel({ online: true, status: 'connected' }), 'Live · Synced');
  assert.equal(clubStatusLabel({ online: true, status: 'connecting' }), 'Reconnecting…');
});

test('the jargon guard catches every banned term, case-insensitively', () => {
  for (const term of FORBIDDEN_UI_TERMS) {
    assert.equal(forbiddenUiTerm(`status: ${term.toUpperCase()}`), term);
  }
  assert.equal(forbiddenUiTerm('Live · Synced'), null);
  assert.equal(forbiddenUiTerm(''), null);
});

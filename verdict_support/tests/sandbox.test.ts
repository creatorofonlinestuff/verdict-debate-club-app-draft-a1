import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createSandboxState, loadSandbox, memorySandboxStorage, resetSandbox, saveSandbox, SANDBOX_MOTION } from '../src/lib/sandbox.ts';

test('the guest sandbox starts from a pre-flown sample round', () => {
  const state = createSandboxState('bp');
  assert.equal(state.formatId, 'bp');
  assert.equal(state.motion, SANDBOX_MOTION);
  assert.ok(state.cards.length >= 5);
  assert.ok(state.cards.some(card => card.status === 'dropped'));
  assert.ok(state.cards.some(card => card.kind === 'weighing'));
  assert.ok(state.cards.every(card => card.claim.length >= 3));
});

test('sandbox edits survive a reload through ResilientStorage', () => {
  const storage = memorySandboxStorage();
  const state = createSandboxState('wsdc');
  state.motion = 'This House would fund rural clinics';
  state.elapsedSeconds = 137;
  state.cards = state.cards.slice(0, 2);
  assert.equal(saveSandbox(state, storage).ok, true);
  const loaded = loadSandbox(storage);
  assert.equal(loaded.formatId, 'wsdc');
  assert.equal(loaded.motion, 'This House would fund rural clinics');
  assert.equal(loaded.elapsedSeconds, 137);
  assert.equal(loaded.cards.length, 2);
});

test('an unknown format or corrupted value heals to the sample round', () => {
  const storage = memorySandboxStorage();
  storage.setItem('verdict-sandbox:guest', JSON.stringify({ schemaVersion: 1, savedAt: '', data: { formatId: 'invented', cards: 'nope', elapsedSeconds: -5 } }));
  const loaded = loadSandbox(storage);
  assert.equal(loaded.formatId, 'bp');
  assert.ok(loaded.cards.length >= 5);
  assert.equal(loaded.elapsedSeconds, 0);

  storage.setItem('verdict-sandbox:guest', '{not json');
  const healed = loadSandbox(storage);
  assert.ok(healed.cards.length >= 5);
});

test('reset restores the sample and persists it', () => {
  const storage = memorySandboxStorage();
  const state = createSandboxState('ld');
  state.motion = 'Changed';
  saveSandbox(state, storage);
  const fresh = resetSandbox('ld', storage);
  assert.equal(fresh.formatId, 'ld');
  assert.equal(fresh.motion, SANDBOX_MOTION);
  assert.equal(loadSandbox(storage).motion, SANDBOX_MOTION);
});

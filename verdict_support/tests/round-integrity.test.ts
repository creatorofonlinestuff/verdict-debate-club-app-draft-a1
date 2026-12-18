import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  applyIntegrityEvent,
  createIntegrityState,
  integritySnapshot,
  parseIntegrityState,
  setIntegrityMode,
  strikeLimitFor,
  unlockIntegrityState,
} from '../shared/round-integrity.js';
import { watchRoundIntegrity } from '../src/lib/integrity/roundLockdown.ts';

class FakeDocument extends EventTarget {
  hidden = false;
}

class FakeWindow extends EventTarget {}

test('soft-lock deters after the strike limit while strict proctor locks immediately and open never locks', () => {
  const first = applyIntegrityEvent(createIntegrityState('SOFT_LOCK_DETERRENT'), 'tab_hidden', 1000);
  assert.equal(first.locked, false);
  const second = applyIntegrityEvent(first, 'window_blur', 2000);
  assert.equal(second.locked, true);
  assert.equal(second.lockedAt, 2000);
  assert.equal(second.strikes, 2);
  assert.equal(integritySnapshot(second).strikeLimit, 2);

  assert.equal(applyIntegrityEvent(createIntegrityState('STRICT_PROCTOR'), 'external_paste', 500).locked, true);

  let open = createIntegrityState('OPEN');
  for (let index = 0; index < 5; index += 1) open = applyIntegrityEvent(open, 'fullscreen_exit', index);
  assert.equal(open.locked, false);
  assert.equal(open.strikes, 5);
  assert.equal(strikeLimitFor('OPEN'), null);
});

test('unknown events and modes are rejected', () => {
  assert.throws(() => createIntegrityState('CHAOS' as never), /integrity mode/);
  assert.throws(() => applyIntegrityEvent(createIntegrityState(), 'mouse_moved', 1), /Unknown integrity event/);
});

test('chair unlock clears the lock but keeps the visible strike badge', () => {
  const locked = applyIntegrityEvent(applyIntegrityEvent(createIntegrityState(), 'tab_hidden', 1), 'tab_hidden', 2);
  assert.equal(locked.locked, true);
  const unlocked = unlockIntegrityState(locked, 3);
  assert.equal(unlocked.locked, false);
  assert.equal(unlocked.strikes, 2);
});

test('switching to OPEN releases the lock and mode changes are validated', () => {
  let state = applyIntegrityEvent(createIntegrityState('STRICT_PROCTOR'), 'window_blur', 1);
  assert.equal(state.locked, true);
  state = setIntegrityMode(state, 'OPEN', 2);
  assert.equal(state.locked, false);
  assert.equal(state.mode, 'OPEN');
  assert.throws(() => setIntegrityMode(state, 'NOPE' as never, 3), /integrity mode/);
});

test('persisted integrity state is validated defensively', () => {
  const state = { mode: 'STRICT_PROCTOR', strikes: 3, locked: true, lockedAt: 10, lastEvent: 'tab_hidden', updatedAt: 10 };
  assert.deepEqual(parseIntegrityState(JSON.stringify(state)), state);
  assert.deepEqual(parseIntegrityState('garbage'), createIntegrityState());
  assert.deepEqual(parseIntegrityState(JSON.stringify({ ...state, mode: 'NOPE' })), createIntegrityState());
  assert.deepEqual(parseIntegrityState(JSON.stringify({ ...state, strikes: -1 })), createIntegrityState());
});

test('the integrity watcher reports tab switches, blur, fullscreen exits and large pastes', () => {
  const documentTarget = new FakeDocument();
  const windowTarget = new FakeWindow();
  let fullscreen = true;
  const events: string[] = [];
  const stop = watchRoundIntegrity({
    documentTarget,
    windowTarget,
    isHidden: () => documentTarget.hidden,
    isFullscreen: () => fullscreen,
    onViolation: event => events.push(event),
    pasteThresholdBytes: 10,
    dedupeMs: 0,
  });
  documentTarget.hidden = true;
  documentTarget.dispatchEvent(new Event('visibilitychange'));
  documentTarget.hidden = false;
  documentTarget.dispatchEvent(new Event('visibilitychange'));
  windowTarget.dispatchEvent(new Event('blur'));
  fullscreen = false;
  documentTarget.dispatchEvent(new Event('fullscreenchange'));
  const largePaste = new Event('paste');
  Object.defineProperty(largePaste, 'clipboardData', { value: { getData: () => 'x'.repeat(50) } });
  documentTarget.dispatchEvent(largePaste);
  const smallPaste = new Event('paste');
  Object.defineProperty(smallPaste, 'clipboardData', { value: { getData: () => 'tiny' } });
  documentTarget.dispatchEvent(smallPaste);
  stop();
  windowTarget.dispatchEvent(new Event('blur'));
  assert.deepEqual(events, ['tab_hidden', 'window_blur', 'fullscreen_exit', 'external_paste']);
});

test('the integrity watcher de-duplicates rapid repeated events', () => {
  const documentTarget = new FakeDocument();
  const windowTarget = new FakeWindow();
  let now = 1000;
  const events: string[] = [];
  const stop = watchRoundIntegrity({
    documentTarget,
    windowTarget,
    onViolation: event => events.push(event),
    now: () => now,
    dedupeMs: 500,
    isHidden: () => documentTarget.hidden,
  });
  documentTarget.hidden = true;
  documentTarget.dispatchEvent(new Event('visibilitychange'));
  documentTarget.dispatchEvent(new Event('visibilitychange'));
  now = 1600;
  documentTarget.dispatchEvent(new Event('visibilitychange'));
  stop();
  assert.deepEqual(events, ['tab_hidden', 'tab_hidden']);
});

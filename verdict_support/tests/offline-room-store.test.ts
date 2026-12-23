import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createClubRound, createSeat, type ClubOperation } from '../src/lib/liveClub.ts';
import {
  clearOfflineOperation, clearOfflineRoom, loadOfflineOperations, loadOfflineRoom, offlineStoreAvailable,
  resetOfflineStoreForTests, saveOfflineOperation, saveOfflineRoom,
} from '../src/lib/club/offlineRoomStore.ts';

const room = (code: string) => createClubRound({
  roomCode: code,
  motion: 'This House would test offline rooms',
  formatId: 'bp',
  host: createSeat({ id: `seat-${code}`, name: 'Chair', role: 'chair', nowMs: 1 }),
});

const operation = (opId: string, seq: number): ClubOperation => ({
  opId,
  clientId: 'seat-host',
  seq,
  lamport: seq,
  event: { type: 'motion', motion: `Motion ${opId}` },
});

test('the room mirror round-trips the materialised state', async () => {
  resetOfflineStoreForTests();
  assert.equal(offlineStoreAvailable(), true);
  const state = room('ABC234');
  assert.equal(await saveOfflineRoom(state, 42), true);
  const loaded = await loadOfflineRoom('ABC234');
  assert.equal(loaded?.roomCode, 'ABC234');
  assert.equal(loaded?.motion, state.motion);
  assert.equal(await loadOfflineRoom('NOPE00'), null);
  assert.equal(await clearOfflineRoom('ABC234'), true);
  assert.equal(await loadOfflineRoom('ABC234'), null);
});

test('pending operations are keyed, ordered and cleared per room', async () => {
  resetOfflineStoreForTests();
  await saveOfflineOperation('ABC235', operation('op-b', 2), 20);
  await saveOfflineOperation('ABC235', operation('op-a', 1), 10);
  await saveOfflineOperation('ABC235', operation('op-b', 2), 30); // retry collapses
  await saveOfflineOperation('ABC236', operation('op-other', 1), 5);
  assert.deepEqual((await loadOfflineOperations('ABC235')).map(entry => entry.opId), ['op-a', 'op-b']);
  assert.deepEqual((await loadOfflineOperations('ABC236')).map(entry => entry.opId), ['op-other']);
  assert.equal(await clearOfflineOperation('ABC235', 'op-a'), true);
  assert.deepEqual((await loadOfflineOperations('ABC235')).map(entry => entry.opId), ['op-b']);
  await clearOfflineRoom('ABC235');
  assert.deepEqual(await loadOfflineOperations('ABC235'), []);
});

test('a restricted context falls back instead of throwing', async () => {
  resetOfflineStoreForTests();
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'indexedDB');
  Object.defineProperty(globalThis, 'indexedDB', { value: undefined, configurable: true });
  try {
    assert.equal(offlineStoreAvailable(), false);
    assert.equal(await saveOfflineRoom(room('ABC237')), false);
    assert.equal(await loadOfflineRoom('ABC237'), null);
    assert.equal(await saveOfflineOperation('ABC237', operation('op-x', 1)), false);
    assert.deepEqual(await loadOfflineOperations('ABC237'), []);
    assert.equal(await clearOfflineRoom('ABC237'), false);
  } finally {
    if (descriptor) Object.defineProperty(globalThis, 'indexedDB', descriptor);
    resetOfflineStoreForTests();
  }
});

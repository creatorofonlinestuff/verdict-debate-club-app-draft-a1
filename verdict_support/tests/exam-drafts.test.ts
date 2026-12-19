import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { clearExamDraft, loadExamDraft, saveExamDraft } from '../src/lib/exam-drafts.ts';
import { SYNC_QUEUE_STORE, openSyncQueue } from '../src/lib/offline-queue.ts';

const store = new Map<string, string>();
(globalThis as { sessionStorage?: Storage }).sessionStorage = {
  getItem: (key: string) => store.get(key) ?? null,
  setItem: (key: string, value: string) => { store.set(key, String(value)); },
  removeItem: (key: string) => { store.delete(key); },
  clear: () => store.clear(),
  key: () => null,
  length: 0,
} as Storage;

const uniqueDatabase = () => `exam_drafts_test_${crypto.randomUUID()}`;

test('exam drafts round-trip encrypted and can be cleared', async () => {
  const database = uniqueDatabase();
  const draft = { testId: 'test-1', variantId: 'variant-1', answers: { q1: 2, q2: 0 }, savedAt: '2026-12-19T10:00:00.000Z' };
  assert.equal(await saveExamDraft(draft, database), true);
  assert.deepEqual(await loadExamDraft('test-1', database), draft);
  await clearExamDraft('test-1', database);
  assert.equal(await loadExamDraft('test-1', database), null);
});

test('saved drafts overwrite in place and never store plaintext answers', async () => {
  const database = uniqueDatabase();
  await saveExamDraft({ testId: 'test-2', variantId: 'variant-2', answers: { secretQuestion: 3 }, savedAt: 'first' }, database);
  await saveExamDraft({ testId: 'test-2', variantId: 'variant-2', answers: { secretQuestion: 1 }, savedAt: 'second' }, database);
  const db = await openSyncQueue(database);
  const rows = await db.getAll(SYNC_QUEUE_STORE);
  assert.equal(rows.length, 1);
  assert.ok(!JSON.stringify(rows).includes('secretQuestion'));
  assert.equal(rows[0].crypto_meta.alg, 'AES-256-GCM');
  assert.deepEqual((await loadExamDraft('test-2', database))?.answers, { secretQuestion: 1 });
});

import {
  SYNC_QUEUE_DB, SYNC_QUEUE_STORE, openSyncQueue,
} from './offline-queue';
import { decryptQueuePayload, encryptQueuePayload, offlineQueueKeyring } from './offline-queue-crypto';

// Encrypted exam-draft queueing: while a student is taking a test, answers are
// sealed (AES-256-GCM) into IndexedDB so a crash, reload or network loss never
// loses work. The key lives in sessionStorage for this browser session only, so
// drafts are recoverable during the session and unreadable afterwards.

const SECRET_KEY = 'verdict-exam-key-secret';
const SALT_KEY = 'verdict-exam-key-salt';

const toBase64 = (bytes: Uint8Array): string => btoa(String.fromCharCode(...bytes));
const fromBase64 = (value: string): Uint8Array => Uint8Array.from(atob(value), character => character.charCodeAt(0));

async function readyKeyring(): Promise<boolean> {
  if (typeof indexedDB === 'undefined' || !globalThis.crypto?.subtle || typeof sessionStorage === 'undefined') return false;
  try {
    let secret = sessionStorage.getItem(SECRET_KEY);
    let salt = sessionStorage.getItem(SALT_KEY);
    if (!secret || !salt) {
      secret = toBase64(crypto.getRandomValues(new Uint8Array(32)));
      salt = toBase64(crypto.getRandomValues(new Uint8Array(16)));
      sessionStorage.setItem(SECRET_KEY, secret);
      sessionStorage.setItem(SALT_KEY, salt);
    }
    await offlineQueueKeyring.unlockFromSecret(fromBase64(secret), fromBase64(salt));
    return true;
  } catch {
    return false;
  }
}

export type ExamDraft = { testId: string; variantId: string; answers: Record<string, number>; savedAt: string };

export async function saveExamDraft(draft: ExamDraft, databaseName = SYNC_QUEUE_DB): Promise<boolean> {
  if (!(await readyKeyring())) return false;
  try {
    const db = await openSyncQueue(databaseName);
    const context = { taskId: `exam-draft-${draft.testId}`, idempotencyKey: `exam-draft:${draft.testId}:${draft.variantId}`, store: 'exam-drafts' };
    const record = await encryptQueuePayload(draft, context, offlineQueueKeyring);
    await db.put(SYNC_QUEUE_STORE, record);
    return true;
  } catch {
    return false;
  }
}

export async function loadExamDraft(testId: string, databaseName = SYNC_QUEUE_DB): Promise<ExamDraft | null> {
  if (!(await readyKeyring())) return null;
  try {
    const db = await openSyncQueue(databaseName);
    const record = await db.get(SYNC_QUEUE_STORE, `exam-draft-${testId}`);
    if (!record) return null;
    const payload = await decryptQueuePayload(record, offlineQueueKeyring) as Partial<ExamDraft>;
    return payload && typeof payload.answers === 'object' && payload.answers ? {
      testId, variantId: String(payload.variantId ?? ''), answers: payload.answers as Record<string, number>, savedAt: String(payload.savedAt ?? ''),
    } : null;
  } catch {
    return null;
  }
}

export async function clearExamDraft(testId: string, databaseName = SYNC_QUEUE_DB): Promise<void> {
  try {
    const db = await openSyncQueue(databaseName);
    await db.delete(SYNC_QUEUE_STORE, `exam-draft-${testId}`);
  } catch { /* nothing to clear */ }
}

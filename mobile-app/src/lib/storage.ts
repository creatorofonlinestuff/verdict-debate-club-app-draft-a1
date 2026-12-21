// Offline-first persistence: AsyncStorage is the single write-ahead store.
// Reads fall back silently (a corrupt cache must not crash a session), and the
// outbox lets a ballot be drafted offline and drained when a connection returns.

import AsyncStorage from '@react-native-async-storage/async-storage';

export async function loadJson<T>(key: string, fallback: T): Promise<T> {
  try {
    const raw = await AsyncStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

export async function saveJson(key: string, value: unknown): Promise<boolean> {
  try {
    await AsyncStorage.setItem(key, JSON.stringify(value));
    return true;
  } catch {
    return false;
  }
}

export async function removeKey(key: string): Promise<void> {
  try {
    await AsyncStorage.removeItem(key);
  } catch {
    // best effort: a failed delete leaves a stale cache, never broken state
  }
}

export type OutboxItem = { id: string; kind: string; payload: unknown; createdAt: string };

const OUTBOX_KEY = 'verdict.outbox.v1';

export async function readOutbox(): Promise<OutboxItem[]> {
  return loadJson<OutboxItem[]>(OUTBOX_KEY, []);
}

export async function enqueue(item: OutboxItem): Promise<OutboxItem[]> {
  const queue = await readOutbox();
  const next = [item, ...queue.filter(existing => existing.id !== item.id)].slice(0, 200);
  await saveJson(OUTBOX_KEY, next);
  return next;
}

/** Try to send every queued item; keep the ones the sender refuses. */
export async function drainOutbox(send: (item: OutboxItem) => Promise<boolean>): Promise<{ sent: string[]; remaining: OutboxItem[] }> {
  const queue = await readOutbox();
  const sent: string[] = [];
  const remaining: OutboxItem[] = [];
  for (const item of queue) {
    let accepted = false;
    try {
      accepted = await send(item);
    } catch {
      accepted = false;
    }
    if (accepted) sent.push(item.id);
    else remaining.push(item);
  }
  await saveJson(OUTBOX_KEY, remaining);
  return { sent, remaining };
}

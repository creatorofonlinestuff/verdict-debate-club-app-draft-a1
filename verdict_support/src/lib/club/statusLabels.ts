// The only strings a debater may see for connection state. Internal sync
// vocabulary is banned from the UI; tests/ui-jargon-guard.test.ts enforces it.

export type ClubStatusInput = { online: boolean; status: 'connecting' | 'connected' | 'offline' };

export const FORBIDDEN_UI_TERMS = [
  'merkle', 'hostepoch', 'host epoch', 'lamport', 'anti-entropy', 'rtt offset',
  'monotonic anchor', 'bucket digest', 'outbox', 'crdt', 'vector clock',
] as const;

export const CALM_STATUS_LABELS = [
  'Live · Synced',
  'Reconnecting…',
  'Offline — changes saved on device',
] as const;

export function clubStatusLabel(input: ClubStatusInput): string {
  if (!input.online) return CALM_STATUS_LABELS[2];
  if (input.status === 'connected') return CALM_STATUS_LABELS[0];
  if (input.status === 'connecting') return CALM_STATUS_LABELS[1];
  return CALM_STATUS_LABELS[2];
}

/** The first banned term in a user-visible string, or null. */
export function forbiddenUiTerm(text: string): string | null {
  const value = String(text ?? '').toLowerCase();
  return FORBIDDEN_UI_TERMS.find(term => value.includes(term)) ?? null;
}

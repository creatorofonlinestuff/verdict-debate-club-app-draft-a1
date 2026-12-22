// One-click guest sandbox: a pre-populated round that survives a refresh.
// Everything is local (ResilientStorage), so the sandbox never needs an email,
// a Supabase session or a network round trip to be useful. The AI coach call is
// best effort: the deterministic engine answers when the deployment has no key.

import { createFlowCard } from './flow';
import { hydrateFlowBoard, type FlowBoardCard } from './flowing/flowBoard';
import { ResilientStorage, type StorageLike, type WriteResult } from './resilientStorage';

export const SANDBOX_SCHEMA_VERSION = 1;
export const SANDBOX_FORMATS = [
  { id: 'bp', label: 'British Parliamentary' },
  { id: 'wsdc', label: 'World Schools' },
  { id: 'pf', label: 'Public Forum' },
  { id: 'ld', label: 'Lincoln-Douglas' },
] as const;

export type SandboxState = {
  motion: string;
  formatId: string;
  cards: FlowBoardCard[];
  elapsedSeconds: number;
  savedAt: string;
};

const storage = (override?: StorageLike | null) => new ResilientStorage({
  namespace: 'verdict-sandbox', schemaVersion: SANDBOX_SCHEMA_VERSION, storage: override,
});

export const SANDBOX_KEY = 'guest';
export const SANDBOX_MOTION = 'This House would make AI tutoring compulsory in public schools';

const sample = (index: number, input: Parameters<typeof createFlowCard>[0]): FlowBoardCard | null => {
  const card = createFlowCard(input, `sandbox-${index}`);
  if (!card) return null;
  return { ...card, order: index, parentId: null, threadId: null, createdAt: new Date(Date.UTC(2026, 11, 22, 9, index)).toISOString() };
};

/** A believable BP round: one dropped opposition point, one weighing, one POI. */
export function createSandboxState(formatId = 'bp'): SandboxState {
  const cards = [
    sample(0, {
      segmentIndex: 0, side: 'proposition', kind: 'argument',
      claim: 'AI tutors close the specialist-teacher gap in rural schools',
      warrant: 'Because a single physics teacher cannot reach every village school, a tutor gives consistent practice between lessons',
      impact: 'Students in underserved areas lose access to subjects their school cannot staff',
    }),
    sample(1, {
      segmentIndex: 1, side: 'opposition', kind: 'rebuttal',
      claim: 'The gap is a funding problem, and AI tutoring lets governments avoid funding it',
      warrant: 'Cheap software substitutes for the salaries, training and buildings that would actually fix the shortage',
      impact: 'The cheapest option wins the budget, so rural students get a screen instead of a teacher',
    }),
    sample(2, {
      segmentIndex: 1, side: 'opposition', kind: 'argument', status: 'dropped',
      claim: 'Always-on tutoring collects children’s speech and assessment data',
      warrant: 'The microphone and answers are the training data, and children cannot meaningfully consent',
      impact: 'A data breach is irreversible for the students it identifies',
    }),
    sample(3, {
      segmentIndex: 2, side: 'proposition', kind: 'weighing',
      claim: 'Even if privacy risk exists, the access gain compounds across a whole education',
      warrant: 'Because one year of lost teaching is reversible, while a decade of exclusion is not',
      impact: 'Probability of the privacy harm is lower than the certainty of the access harm',
    }),
    sample(4, {
      segmentIndex: 2, side: 'opposition', kind: 'extension',
      claim: 'Teachers deskill when the tutor does the diagnostic work',
      warrant: 'Judgement improves with repeated diagnosis, and the tutor removes exactly that practice',
      impact: 'The profession loses its ability to catch the cases the model gets wrong',
      status: 'answered',
    }),
    sample(5, {
      segmentIndex: 1, side: 'proposition', kind: 'poi',
      claim: 'POI from the proposition: who is accountable when the tutor recommends the wrong stream?',
      warrant: 'A vendor is not a duty-bearer under education law',
      impact: 'The child has no one to appeal to',
    }),
  ].filter((card): card is FlowBoardCard => Boolean(card));
  return { motion: SANDBOX_MOTION, formatId, cards: hydrateFlowBoard(cards).cards, elapsedSeconds: 0, savedAt: new Date().toISOString() };
}

/** Read the saved sandbox, healing corruption and older schemas. */
export function loadSandbox(storageOverride?: StorageLike | null): SandboxState {
  const saved = storage(storageOverride).read<Partial<SandboxState>>(SANDBOX_KEY, {}).data;
  const formatId = SANDBOX_FORMATS.some(entry => entry.id === saved.formatId) ? String(saved.formatId) : 'bp';
  const cards = Array.isArray(saved.cards)
    ? saved.cards.filter(card => Boolean(card) && typeof card === 'object' && typeof (card as FlowBoardCard).id === 'string' && typeof (card as FlowBoardCard).claim === 'string').slice(0, 100)
    : [];
  return {
    motion: typeof saved.motion === 'string' && saved.motion.trim() ? saved.motion.slice(0, 300) : SANDBOX_MOTION,
    formatId,
    cards: cards.length ? hydrateFlowBoard(cards).cards : createSandboxState(formatId).cards,
    elapsedSeconds: Number.isFinite(Number(saved.elapsedSeconds)) ? Math.max(0, Math.min(10 * 60 * 60, Math.round(Number(saved.elapsedSeconds)))) : 0,
    savedAt: typeof saved.savedAt === 'string' ? saved.savedAt : new Date().toISOString(),
  };
}

export function saveSandbox(state: SandboxState, storageOverride?: StorageLike | null): WriteResult {
  return storage(storageOverride).write(SANDBOX_KEY, { ...state, savedAt: new Date().toISOString() });
}

export function resetSandbox(formatId = 'bp', storageOverride?: StorageLike | null): SandboxState {
  const fresh = createSandboxState(formatId);
  saveSandbox(fresh, storageOverride);
  return fresh;
}

/** Memory storage for tests and for browsers that block localStorage. */
export function memorySandboxStorage(): StorageLike {
  const map = new Map<string, string>();
  return {
    getItem: key => map.get(key) ?? null,
    setItem: (key, value) => { map.set(key, String(value)); },
    removeItem: key => { map.delete(key); },
    key: index => [...map.keys()][index] ?? null,
    get length() { return map.size; },
  };
}

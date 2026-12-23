// Private per-seat drafting notes.
//
// These notes belong to one seat and never enter the shared room state: the
// selector only ever hands a seat its own notes for the requested room, so an
// opponent (or a spectator with no seat key) gets an empty list. A note becomes
// shared only when its owner explicitly promotes it, which mints a flow node
// and marks the private note as promoted.

import type { DebateFlowNode, DebateSide, FlowUnitKind } from './types';

export const MAX_PRIVATE_NOTES_PER_SEAT = 100;
export const MIN_PRIVATE_NOTE_TEXT = 1;
export const MAX_PRIVATE_NOTE_TEXT = 600;

export type PrivateSeatNote = {
  noteId: string;
  roomId: string;
  seatId: string;
  teamId: string;
  side: DebateSide;
  speechIndex: number;
  draftKind: FlowUnitKind;
  text: string;
  targetFlowNodeId?: string;
  promotedToNodeId?: string;
  updatedAtMs: number;
};

export type SeatNotesStoreState = {
  notesBySeatId: Record<string, PrivateSeatNote[]>;
};

export type PromotionResult = {
  nextState: SeatNotesStoreState;
  sharedNode: DebateFlowNode | null;
};

const FLOW_UNIT_KINDS: readonly FlowUnitKind[] = ['claim', 'warrant', 'impact', 'rebuttal', 'poi', 'weighing'];
const DEBATE_SIDES: readonly DebateSide[] = ['proposition', 'opposition'];

export function createSeatNotesState(): SeatNotesStoreState {
  return { notesBySeatId: {} };
}

function isFlowUnitKind(value: unknown): value is FlowUnitKind {
  return typeof value === 'string' && (FLOW_UNIT_KINDS as readonly string[]).includes(value);
}

function isDebateSide(value: unknown): value is DebateSide {
  return typeof value === 'string' && (DEBATE_SIDES as readonly string[]).includes(value);
}

function cleanId(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function cleanOptionalId(value: unknown): string | undefined {
  const id = cleanId(value);
  return id.length > 0 ? id : undefined;
}

function cleanIndex(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? Math.max(0, Math.floor(value)) : 0;
}

/**
 * Returns only the requesting seat's notes for a room. Notes are keyed by seat,
 * so another debater's seat key (or an unseated spectator) resolves to nothing.
 */
export function selectNotesForSeat(
  state: SeatNotesStoreState,
  roomId: string,
  requestingSeatId: string,
): PrivateSeatNote[] {
  const room = cleanId(roomId);
  const seat = cleanId(requestingSeatId);
  if (!room || !seat) return [];
  const notes = state.notesBySeatId[seat];
  if (!notes) return [];
  return notes.filter(note => note.roomId === room).map(note => ({ ...note }));
}

/**
 * Validates a note and upserts it into its seat's private list (deduped by
 * `noteId`, capped at 100 notes per seat). Invalid notes are ignored and the
 * original state is returned unchanged.
 */
export function upsertPrivateSeatNote(
  state: SeatNotesStoreState,
  note: PrivateSeatNote,
): SeatNotesStoreState {
  if (typeof note !== 'object' || note === null) return state;

  const noteId = cleanId(note.noteId);
  const roomId = cleanId(note.roomId);
  const seatId = cleanId(note.seatId);
  const teamId = cleanId(note.teamId);
  const rawText = typeof note.text === 'string' ? note.text.trim() : '';
  if (!noteId || !roomId || !seatId || !teamId) return state;
  if (!isDebateSide(note.side) || !isFlowUnitKind(note.draftKind)) return state;
  if (rawText.length < MIN_PRIVATE_NOTE_TEXT) return state;

  const cleaned: PrivateSeatNote = {
    noteId,
    roomId,
    seatId,
    teamId,
    side: note.side,
    speechIndex: cleanIndex(note.speechIndex),
    draftKind: note.draftKind,
    text: rawText.slice(0, MAX_PRIVATE_NOTE_TEXT),
    updatedAtMs: cleanIndex(note.updatedAtMs),
  };
  const targetFlowNodeId = cleanOptionalId(note.targetFlowNodeId);
  if (targetFlowNodeId) cleaned.targetFlowNodeId = targetFlowNodeId;
  const promotedToNodeId = cleanOptionalId(note.promotedToNodeId);
  if (promotedToNodeId) cleaned.promotedToNodeId = promotedToNodeId;

  const existing = state.notesBySeatId[seatId] ?? [];
  const index = existing.findIndex(entry => entry.noteId === noteId);
  let nextNotes = index >= 0
    ? existing.map((entry, i) => (i === index ? cleaned : entry))
    : [...existing, cleaned];

  if (nextNotes.length > MAX_PRIVATE_NOTES_PER_SEAT) {
    // Keep the 100 most recently updated notes without disturbing list order.
    const overflow = nextNotes.length - MAX_PRIVATE_NOTES_PER_SEAT;
    const oldest = new Set(
      [...nextNotes]
        .sort((a, b) => a.updatedAtMs - b.updatedAtMs)
        .slice(0, overflow),
    );
    nextNotes = nextNotes.filter(entry => !oldest.has(entry));
  }

  return { notesBySeatId: { ...state.notesBySeatId, [seatId]: nextNotes } };
}

/**
 * Promotes a private note into the shared flow by minting a node from it. The
 * private note is marked with the minted id so a second promotion returns null.
 */
export function promoteSeatNoteToSharedFlow(
  state: SeatNotesStoreState,
  seatId: string,
  noteId: string,
  mintedNodeId: string,
): PromotionResult {
  const seat = cleanId(seatId);
  const noteKey = cleanId(noteId);
  const nodeId = cleanId(mintedNodeId);
  const unchanged: PromotionResult = { nextState: state, sharedNode: null };
  if (!seat || !noteKey || !nodeId) return unchanged;

  const notes = state.notesBySeatId[seat];
  if (!notes) return unchanged;
  const index = notes.findIndex(note => note.noteId === noteKey);
  if (index < 0) return unchanged;

  const note = notes[index];
  if (note.promotedToNodeId) return unchanged;

  const sharedNode: DebateFlowNode = {
    id: nodeId,
    seatId: note.seatId,
    teamId: note.teamId,
    side: note.side,
    speechIndex: note.speechIndex,
    kind: note.draftKind,
    text: note.text,
    confidence: 1,
  };

  const nextNotes = notes.map((entry, i) => (i === index ? { ...entry, promotedToNodeId: nodeId } : entry));
  return {
    nextState: { notesBySeatId: { ...state.notesBySeatId, [seat]: nextNotes } },
    sharedNode,
  };
}

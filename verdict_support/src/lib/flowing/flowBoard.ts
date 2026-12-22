// Drag-and-drop flow board state. Cards keep their speech column, in-column
// order and an explicit clash parent, so a drop is a pure function that the
// tests can replay and the UI can undo. Threads are connected components of
// the parent links; an argument with no opposing answer in its thread and a
// later opposing speech is flagged as dropped.

import { buildClashGraph, type FlowCard, type FlowSide } from '../flow';

export type FlowBoardCard = FlowCard & {
  order: number;
  parentId: string | null;
  threadId: string | null;
};

export type FlowBoardState = { cards: FlowBoardCard[] };

export type FlowBoardDrop = {
  segmentIndex: number;
  index: number;
  side?: FlowSide;
};

export type FlowThread = {
  id: string;
  cardIds: string[];
  proposition: number;
  opposition: number;
  droppedIds: string[];
  unansweredIds: string[];
  lastSegmentIndex: number;
};

export type FlowBoardSummary = {
  total: number;
  linked: number;
  threads: number;
  dropped: number;
  unanswered: number;
  byColumn: { index: number; count: number }[];
  bySide: Record<FlowSide, number>;
};

const clamp = (value: number, min: number, max: number): number => Math.max(min, Math.min(max, value));

const compareCards = (left: FlowBoardCard, right: FlowBoardCard): number =>
  left.order - right.order || left.createdAt.localeCompare(right.createdAt) || left.id.localeCompare(right.id);

const byColumn = (cards: FlowBoardCard[]): Map<number, FlowBoardCard[]> => {
  const columns = new Map<number, FlowBoardCard[]>();
  for (const card of cards) {
    const column = columns.get(card.segmentIndex) ?? [];
    column.push(card);
    columns.set(card.segmentIndex, column);
  }
  for (const column of columns.values()) column.sort(compareCards);
  return columns;
};

/** Re-number each speech column 0..n-1 and return a globally ordered list. */
function normalizeOrders(cards: FlowBoardCard[]): FlowBoardCard[] {
  const columns = byColumn(cards);
  const normalized: FlowBoardCard[] = [];
  for (const [, column] of [...columns.entries()].sort((left, right) => left[0] - right[0])) {
    column.forEach((card, order) => normalized.push({ ...card, order }));
  }
  return normalized;
}

/** Recompute thread ids from the parent links. Single-card components stay null. */
function withThreads(cards: FlowBoardCard[]): FlowBoardState {
  const byId = new Map(cards.map(card => [card.id, card]));
  const rootOf = new Map<string, string>();
  const find = (id: string): string => {
    const path: string[] = [];
    let current = id;
    while (rootOf.has(current) && rootOf.get(current) !== current) {
      path.push(current);
      current = rootOf.get(current)!;
    }
    for (const entry of path) rootOf.set(entry, current);
    return current;
  };
  for (const card of cards) if (!rootOf.has(card.id)) rootOf.set(card.id, card.id);
  for (const card of cards) {
    if (!card.parentId || !byId.has(card.parentId)) continue;
    const left = find(card.id);
    const right = find(card.parentId);
    if (left !== right) rootOf.set(left, right);
  }
  const components = new Map<string, FlowBoardCard[]>();
  for (const card of cards) {
    const root = find(card.id);
    const group = components.get(root) ?? [];
    group.push(card);
    components.set(root, group);
  }
  const threadIdOf = new Map<string, string | null>();
  for (const group of components.values()) {
    if (group.length < 2) {
      threadIdOf.set(group[0].id, null);
      continue;
    }
    const anchor = [...group].sort((left, right) => left.segmentIndex - right.segmentIndex || compareCards(left, right))[0];
    const threadId = `clash-${anchor.id}`;
    for (const card of group) threadIdOf.set(card.id, threadId);
  }
  return { cards: cards.map(card => ({ ...card, threadId: threadIdOf.get(card.id) ?? null })) };
}

/**
 * Turn persisted cards into a board. Legacy cards without order or parent
 * links are ordered by creation time, and clash parents are inferred from the
 * speech order exactly like the ClashGraph view.
 */
export function hydrateFlowBoard(input: FlowCard[]): FlowBoardState {
  const seen = new Set<string>();
  const storedParents = new Map<string, string>();
  // A saved FlowBoardCard always carries the parentId key, even when null. That
  // explicit null means "the user unlinked this", so hydration must not
  // re-infer a clash parent from speech order for it. Legacy FlowCard rows have
  // no key and still get the inferred link.
  const explicitParent = new Set<string>();
  const cards: FlowBoardCard[] = [];
  for (const raw of Array.isArray(input) ? input : []) {
    if (!raw || typeof raw.id !== 'string' || seen.has(raw.id)) continue;
    seen.add(raw.id);
    const stored = raw as FlowCard & { order?: unknown; parentId?: unknown };
    if (Object.prototype.hasOwnProperty.call(raw, 'parentId')) explicitParent.add(raw.id);
    if (typeof stored.parentId === 'string' && stored.parentId !== raw.id) storedParents.set(raw.id, stored.parentId);
    cards.push({
      ...raw,
      order: Number.isFinite(stored.order) ? Number(stored.order) : Number.MAX_SAFE_INTEGER,
      parentId: null,
      threadId: null,
    });
  }
  // A parent may appear later in the stored array; repair those links now.
  const ids = new Set(cards.map(card => card.id));
  for (const card of cards) {
    const parentId = storedParents.get(card.id);
    if (parentId && ids.has(parentId)) card.parentId = parentId;
  }
  const inferred = buildClashGraph(cards).edges;
  for (const edge of inferred) {
    const child = cards.find(card => card.id === edge.to);
    if (child && !child.parentId && !explicitParent.has(child.id)) child.parentId = edge.from;
  }
  return withThreads(normalizeOrders(cards));
}

export function boardCards(state: FlowBoardState): FlowBoardCard[] {
  return [...state.cards].sort((left, right) => left.segmentIndex - right.segmentIndex || compareCards(left, right));
}

/** Append a freshly composed card at the end of its speech column. */
export function addFlowCard(state: FlowBoardState, card: FlowCard): FlowBoardState {
  const order = cardsInColumn(state, card.segmentIndex).length;
  return withThreads(normalizeOrders([...state.cards, { ...card, order, parentId: null, threadId: null }]));
}

/** Patch editable fields without disturbing the board order. */
export function updateFlowCard(state: FlowBoardState, cardId: string, patch: Partial<Pick<FlowCard, 'claim' | 'warrant' | 'impact' | 'source' | 'kind' | 'side' | 'status' | 'segmentIndex'>>): FlowBoardState {
  const cards = state.cards.map(card => card.id === cardId ? { ...card, ...patch } : card);
  return withThreads(normalizeOrders(cards));
}

/** Remove a card and release any responses that pointed at it. */
export function removeFlowCard(state: FlowBoardState, cardId: string): FlowBoardState {
  const cards = state.cards.filter(card => card.id !== cardId).map(card => card.parentId === cardId ? { ...card, parentId: null } : card);
  return withThreads(normalizeOrders(cards));
}

export function cardsInColumn(state: FlowBoardState, segmentIndex: number): FlowBoardCard[] {
  return state.cards.filter(card => card.segmentIndex === segmentIndex).sort(compareCards);
}

/**
 * Move a card to a speech column and index. Dropping it before its clash
 * parent clears the link, because a response cannot precede what it answers.
 */
export function moveFlowCard(state: FlowBoardState, cardId: string, drop: FlowBoardDrop): FlowBoardState {
  const target = state.cards.find(card => card.id === cardId);
  if (!target) return state;
  const segmentIndex = Math.max(0, Math.round(drop.segmentIndex));
  const parent = target.parentId ? state.cards.find(card => card.id === target.parentId) : null;
  const parentId = parent && parent.segmentIndex >= segmentIndex ? null : target.parentId;
  const remaining = state.cards.filter(card => card.id !== cardId);
  const column = remaining.filter(card => card.segmentIndex === segmentIndex).sort(compareCards);
  const moved: FlowBoardCard = { ...target, segmentIndex, side: drop.side ?? target.side, parentId };
  const index = clamp(Math.round(drop.index), 0, column.length);
  column.splice(index, 0, moved);
  const reordered = column.map((card, order) => ({ ...card, order }));
  return withThreads(normalizeOrders([...remaining.filter(card => card.segmentIndex !== segmentIndex), ...reordered]));
}

/** Drop before a target card, or at the end of the column when target is null. */
export function applyFlowDrop(state: FlowBoardState, cardId: string, targetSegmentIndex: number, targetCardId: string | null, side?: FlowSide): FlowBoardState {
  // The index is read after the dragged card leaves the column, otherwise a
  // card dragged downward inside its own column lands one slot too far.
  const column = cardsInColumn(state, targetSegmentIndex).filter(card => card.id !== cardId);
  const targetIndex = targetCardId ? column.findIndex(card => card.id === targetCardId) : column.length;
  return moveFlowCard(state, cardId, { segmentIndex: targetSegmentIndex, index: targetIndex === -1 ? column.length : targetIndex, side });
}

/** Keyboard equivalent of a drag: change column and/or row. */
export function nudgeFlowCard(state: FlowBoardState, cardId: string, segmentDelta: number, rowDelta: number, side?: FlowSide): FlowBoardState {
  const card = state.cards.find(entry => entry.id === cardId);
  if (!card) return state;
  const segmentIndex = Math.max(0, card.segmentIndex + Math.round(segmentDelta));
  const column = cardsInColumn(state, segmentIndex);
  const currentIndex = column.findIndex(entry => entry.id === cardId);
  const index = segmentIndex === card.segmentIndex ? clamp((currentIndex === -1 ? column.length : currentIndex) + Math.round(rowDelta), 0, column.length) : column.length;
  return moveFlowCard(state, cardId, { segmentIndex, index, side });
}

export type LinkResult = { ok: true; state: FlowBoardState } | { ok: false; state: FlowBoardState; reason: string };

/** Link a response to the argument it answers, rejecting self-links and cycles. */
export function linkFlowClash(state: FlowBoardState, parentId: string, childId: string): LinkResult {
  const parent = state.cards.find(card => card.id === parentId);
  const child = state.cards.find(card => card.id === childId);
  if (!parent || !child) return { ok: false, state, reason: 'Both cards must still be on the flow.' };
  if (parent.id === child.id) return { ok: false, state, reason: 'A card cannot answer itself.' };
  const byId = new Map(state.cards.map(card => [card.id, card]));
  let cursor: string | null = parent.parentId;
  const seen = new Set<string>([parent.id]);
  while (cursor) {
    if (cursor === child.id) return { ok: false, state, reason: 'That link would create a cycle.' };
    if (seen.has(cursor)) break;
    seen.add(cursor);
    cursor = byId.get(cursor)?.parentId ?? null;
  }
  const cards = state.cards.map(card => card.id === child.id ? { ...card, parentId: parent.id } : card);
  return { ok: true, state: withThreads(normalizeOrders(cards)) };
}

export function unlinkFlowClash(state: FlowBoardState, childId: string): FlowBoardState {
  const cards = state.cards.map(card => card.id === childId ? { ...card, parentId: null } : card);
  return withThreads(normalizeOrders(cards));
}

/** The most recent opposing card before this one - the default clash target. */
export function suggestedClashParent(state: FlowBoardState, cardId: string): FlowBoardCard | null {
  const card = state.cards.find(entry => entry.id === cardId);
  if (!card) return null;
  return state.cards
    .filter(entry => entry.id !== card.id && entry.side !== card.side && entry.side !== 'neutral' && entry.segmentIndex <= card.segmentIndex)
    .sort((left, right) => right.segmentIndex - left.segmentIndex || compareCards(right, left))[0] ?? null;
}

function descendantsOf(cards: FlowBoardCard[], rootId: string): string[] {
  const children = new Map<string, string[]>();
  for (const card of cards) {
    if (!card.parentId) continue;
    const list = children.get(card.parentId) ?? [];
    list.push(card.id);
    children.set(card.parentId, list);
  }
  const out: string[] = [];
  const queue = [...(children.get(rootId) ?? [])];
  const seen = new Set<string>();
  while (queue.length) {
    const id = queue.shift()!;
    if (seen.has(id)) continue;
    seen.add(id);
    out.push(id);
    queue.push(...(children.get(id) ?? []));
  }
  return out;
}

/**
 * Arguments left unanswered after the opposing bench spoke again. This is a
 * review prompt, not a verdict: the card may have been answered without being
 * linked, so the adjudicator confirms every flag.
 */
export function droppedCardIds(state: FlowBoardState): string[] {
  const byId = new Map(state.cards.map(card => [card.id, card]));
  return state.cards.filter(card => {
    if (card.kind !== 'argument' && card.kind !== 'extension') return false;
    if (card.status === 'answered' || card.status === 'extended') return false;
    const opportunity = state.cards.some(other => other.segmentIndex > card.segmentIndex && other.side !== card.side && other.side !== 'neutral');
    if (!opportunity) return false;
    return !descendantsOf(state.cards, card.id).some(id => {
      const answer = byId.get(id);
      return Boolean(answer) && answer!.side !== card.side && answer!.segmentIndex > card.segmentIndex;
    });
  }).map(card => card.id);
}

export function flowThreads(state: FlowBoardState): FlowThread[] {
  const dropped = new Set(droppedCardIds(state));
  const groups = new Map<string, FlowBoardCard[]>();
  for (const card of state.cards) {
    if (!card.threadId) continue;
    const group = groups.get(card.threadId) ?? [];
    group.push(card);
    groups.set(card.threadId, group);
  }
  return [...groups.entries()].map(([id, group]) => {
    const children = new Set(group.map(card => card.parentId).filter((value): value is string => Boolean(value)));
    return {
      id,
      cardIds: group.map(card => card.id),
      proposition: group.filter(card => card.side === 'proposition').length,
      opposition: group.filter(card => card.side === 'opposition').length,
      droppedIds: group.filter(card => dropped.has(card.id)).map(card => card.id),
      unansweredIds: group.filter(card => !children.has(card.id) && (card.kind === 'argument' || card.kind === 'extension')).map(card => card.id),
      lastSegmentIndex: Math.max(...group.map(card => card.segmentIndex)),
    };
  }).sort((left, right) => left.lastSegmentIndex - right.lastSegmentIndex);
}

export function summarizeFlowBoard(state: FlowBoardState): FlowBoardSummary {
  const bySide: Record<FlowSide, number> = { proposition: 0, opposition: 0, neutral: 0 };
  const columns = new Map<number, number>();
  for (const card of state.cards) {
    bySide[card.side] += 1;
    columns.set(card.segmentIndex, (columns.get(card.segmentIndex) ?? 0) + 1);
  }
  const threads = flowThreads(state);
  const parents = new Set(state.cards.map(card => card.parentId).filter(Boolean));
  return {
    total: state.cards.length,
    linked: state.cards.filter(card => card.parentId).length,
    threads: threads.length,
    dropped: droppedCardIds(state).length,
    unanswered: state.cards.filter(card => (card.kind === 'argument' || card.kind === 'extension') && !parents.has(card.id)).length,
    byColumn: [...columns.entries()].sort((left, right) => left[0] - right[0]).map(([index, count]) => ({ index, count })),
    bySide,
  };
}

// ---- Drag payload codec -----------------------------------------------------

export function encodeFlowDrag(cardId: string): string {
  return JSON.stringify({ v: 1, cardId: String(cardId).slice(0, 120) });
}

export function decodeFlowDrag(raw: string): string | null {
  try {
    const parsed = JSON.parse(String(raw ?? '')) as { v?: unknown; cardId?: unknown };
    return parsed?.v === 1 && typeof parsed.cardId === 'string' && parsed.cardId ? parsed.cardId.slice(0, 120) : null;
  } catch {
    return null;
  }
}

export const FLOW_DRAG_MIME = 'application/x-verdict-flow';

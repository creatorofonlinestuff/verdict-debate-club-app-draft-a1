import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  MAX_REFINED_EDGES,
  validateAndApplyFlowRefinement,
} from '../src/lib/debateMath/flowRefinerValidator.ts';
import {
  createSeatNotesState,
  promoteSeatNoteToSharedFlow,
  selectNotesForSeat,
  upsertPrivateSeatNote,
  type PrivateSeatNote,
} from '../src/lib/debateMath/seatNotesSlice.ts';
import type { DebateFlowEdge, DebateFlowNode, FlowUnitKind } from '../src/lib/debateMath/types.ts';

// ---------------------------------------------------------------------------
// Flow refiner fixtures
// ---------------------------------------------------------------------------

const node = (overrides: Partial<DebateFlowNode> & Pick<DebateFlowNode, 'id' | 'speechIndex'>): DebateFlowNode => ({
  seatId: 'seat-1',
  teamId: 'team-a',
  side: 'proposition',
  kind: 'claim',
  text: `Baseline text for ${overrides.id}`,
  confidence: 0.5,
  ...overrides,
});

const baselineNodes: DebateFlowNode[] = [
  node({ id: 'n1', speechIndex: 0 }),
  node({ id: 'n2', speechIndex: 1, seatId: 'seat-2', teamId: 'team-b', side: 'opposition', kind: 'rebuttal' }),
  node({ id: 'n3', speechIndex: 2, kind: 'impact' }),
];

const baselineEdges: DebateFlowEdge[] = [
  { id: 'e1', fromNodeId: 'n2', toNodeId: 'n1', kind: 'rebuts', weight: 0.8 },
];

test('a hallucinated node id is stripped and counted', () => {
  const result = validateAndApplyFlowRefinement(baselineNodes, baselineEdges, {
    refinedNodes: [{ id: 'ghost-node', kind: 'impact', text: 'This node never existed', confidence: 0.9 }],
  });

  assert.equal(result.rejectedNodeCount, 1);
  assert.deepEqual(result.nodes.map(entry => entry.id), ['n1', 'n2', 'n3']);
  assert.ok(!result.nodes.some(entry => entry.id === 'ghost-node'));
});

test('node patches preserve every immutable provenance field', () => {
  const result = validateAndApplyFlowRefinement(baselineNodes, baselineEdges, {
    refinedNodes: [{ id: 'n2', kind: 'impact', text: '  Sharper rebuttal text  ', confidence: 0.4 }],
  });

  const patched = result.nodes.find(entry => entry.id === 'n2');
  assert.ok(patched);
  assert.equal(patched!.kind, 'impact');
  assert.equal(patched!.text, 'Sharper rebuttal text');
  assert.equal(patched!.confidence, 0.4);
  // Immutable fields come from the baseline, not the payload.
  assert.equal(patched!.seatId, 'seat-2');
  assert.equal(patched!.teamId, 'team-b');
  assert.equal(patched!.side, 'opposition');
  assert.equal(patched!.speechIndex, 1);

  // The baseline is not mutated in place.
  assert.equal(baselineNodes[1].kind, 'rebuttal');
  assert.equal(baselineNodes[1].text, 'Baseline text for n2');
});

test('confidence is clamped into 0.1..1 and non-finite values are ignored', () => {
  const high = validateAndApplyFlowRefinement(baselineNodes, baselineEdges, {
    refinedNodes: [{ id: 'n1', confidence: 9 }],
  });
  assert.equal(high.nodes.find(entry => entry.id === 'n1')!.confidence, 1);

  const low = validateAndApplyFlowRefinement(baselineNodes, baselineEdges, {
    refinedNodes: [{ id: 'n1', confidence: -4 }],
  });
  assert.equal(low.nodes.find(entry => entry.id === 'n1')!.confidence, 0.1);

  const nonFinite = validateAndApplyFlowRefinement(baselineNodes, baselineEdges, {
    refinedNodes: [{ id: 'n1', confidence: Number.NaN }],
  });
  assert.equal(nonFinite.nodes.find(entry => entry.id === 'n1')!.confidence, 0.5);
  assert.equal(nonFinite.rejectedNodeCount, 1);
});

test('an acausal edge (source speaks before target) is rejected', () => {
  const result = validateAndApplyFlowRefinement(baselineNodes, baselineEdges, {
    refinedEdges: [{ id: 'ai-acausal', fromNodeId: 'n1', toNodeId: 'n2', kind: 'rebuts', weight: 0.9 }],
  });

  assert.equal(result.rejectedEdgeCount, 1);
  assert.deepEqual(result.edges.map(entry => entry.id), ['e1']);
});

test('a dangling edge is rejected while baseline edges survive', () => {
  const result = validateAndApplyFlowRefinement(baselineNodes, baselineEdges, {
    refinedEdges: [
      { id: 'ai-dangling', fromNodeId: 'n3', toNodeId: 'missing-node', kind: 'supports' },
      { id: 'ai-self', fromNodeId: 'n3', toNodeId: 'n3', kind: 'supports' },
    ],
  });

  assert.equal(result.rejectedEdgeCount, 2);
  assert.deepEqual(result.edges.map(entry => entry.id), ['e1']);
});

test('a valid edge is applied, deduped by from->to:kind and weight-clamped', () => {
  const result = validateAndApplyFlowRefinement(baselineNodes, baselineEdges, {
    refinedEdges: [
      { id: 'ai-1', fromNodeId: 'n3', toNodeId: 'n2', kind: 'weighs_against', weight: 7 },
      { id: 'ai-2', fromNodeId: 'n3', toNodeId: 'n2', kind: 'weighs_against', weight: 0.5 },
      { id: 'ai-3', fromNodeId: 'n2', toNodeId: 'n1', kind: 'rebuts', weight: 0.3 },
    ],
  });

  assert.equal(result.edges.length, 2);
  assert.equal(result.rejectedEdgeCount, 2);
  const added = result.edges.find(entry => entry.fromNodeId === 'n3');
  assert.ok(added);
  assert.equal(added!.id, 'ai-1');
  assert.equal(added!.kind, 'weighs_against');
  assert.equal(added!.weight, 1);
  // The baseline edge is kept untouched.
  assert.equal(result.edges.find(entry => entry.id === 'e1')!.weight, 0.8);
});

test('junk payloads are total and non-finite weights are rejected', () => {
  for (const junk of [null, undefined, 42, 'nope', [], { refinedNodes: 'not-an-array' }]) {
    const result = validateAndApplyFlowRefinement(baselineNodes, baselineEdges, junk);
    assert.equal(result.nodes.length, baselineNodes.length);
    assert.equal(result.edges.length, baselineEdges.length);
    assert.equal(result.rejectedNodeCount, 0);
    assert.equal(result.rejectedEdgeCount, 0);
  }

  const garbage = validateAndApplyFlowRefinement(baselineNodes, baselineEdges, {
    refinedNodes: [null, 7, {}, { id: 'n1', kind: 'not-a-kind', text: 'x', confidence: 'high' }],
    refinedEdges: [null, { fromNodeId: 'n3' }],
  });
  assert.equal(garbage.rejectedNodeCount, 4);
  assert.equal(garbage.rejectedEdgeCount, 2);

  const infinite = validateAndApplyFlowRefinement(baselineNodes, baselineEdges, {
    refinedEdges: [{ fromNodeId: 'n3', toNodeId: 'n2', kind: 'supports', weight: Number.POSITIVE_INFINITY }],
  });
  assert.equal(infinite.rejectedEdgeCount, 1);
  assert.equal(infinite.edges.length, 1);
});

test('the refined edge list never exceeds the 320-edge ceiling', () => {
  // Two same-speech nodes give exactly one dedupable edge, so pad the baseline.
  const wideNodes: DebateFlowNode[] = Array.from({ length: 400 }, (_, index) =>
    node({ id: `w${index}`, speechIndex: 5 }),
  );
  const result = validateAndApplyFlowRefinement(wideNodes, [], {
    refinedEdges: Array.from({ length: 400 }, (_, index) => ({
      fromNodeId: 'w0',
      toNodeId: 'w1',
      kind: index % 2 === 0 ? 'supports' : 'concedes',
      weight: 0.5,
    })),
  });

  // Only two unique from->to:kind keys exist, everything else is deduped.
  assert.equal(result.edges.length, 2);
  const capped = validateAndApplyFlowRefinement(wideNodes, [], {
    refinedEdges: Array.from({ length: 400 }, (_, index) => ({
      fromNodeId: `w${index}`,
      toNodeId: `w${(index + 1) % 400}`,
      kind: 'supports',
      weight: 0.5,
    })),
  });
  assert.equal(capped.edges.length, MAX_REFINED_EDGES);
  assert.equal(capped.rejectedEdgeCount, 80);
});

// ---------------------------------------------------------------------------
// Private seat notes fixtures
// ---------------------------------------------------------------------------

const note = (overrides: Partial<PrivateSeatNote> = {}): PrivateSeatNote => ({
  noteId: 'note-1',
  roomId: 'room-1',
  seatId: 'seat-1',
  teamId: 'team-a',
  side: 'proposition',
  speechIndex: 0,
  draftKind: 'claim',
  text: 'Private drafting note',
  updatedAtMs: 1_000,
  ...overrides,
});

test('seat notes are isolated: an opponent or spectator sees nothing', () => {
  let state = createSeatNotesState();
  state = upsertPrivateSeatNote(state, note());
  state = upsertPrivateSeatNote(state, note({
    noteId: 'note-2',
    seatId: 'seat-2',
    teamId: 'team-b',
    side: 'opposition',
    text: 'Opponent note',
  }));

  assert.deepEqual(selectNotesForSeat(state, 'room-1', 'seat-1').map(entry => entry.noteId), ['note-1']);
  assert.deepEqual(selectNotesForSeat(state, 'room-1', 'seat-2').map(entry => entry.noteId), ['note-2']);
  assert.deepEqual(selectNotesForSeat(state, 'room-1', 'spectator'), []);
  assert.deepEqual(selectNotesForSeat(state, 'room-2', 'seat-1'), []);
});

test('upsert dedupes by noteId and cleans text', () => {
  let state = createSeatNotesState();
  state = upsertPrivateSeatNote(state, note({ text: '  first draft  ' }));
  state = upsertPrivateSeatNote(state, note({ text: 'second draft', updatedAtMs: 2_000 }));

  const notes = selectNotesForSeat(state, 'room-1', 'seat-1');
  assert.equal(notes.length, 1);
  assert.equal(notes[0].text, 'second draft');
  assert.equal(notes[0].updatedAtMs, 2_000);
});

test('upsert rejects empty text and unknown kinds', () => {
  let state = createSeatNotesState();
  state = upsertPrivateSeatNote(state, note());
  const before = state;

  state = upsertPrivateSeatNote(state, note({ noteId: 'bad-empty', text: '   ' }));
  state = upsertPrivateSeatNote(state, note({
    noteId: 'bad-kind',
    draftKind: 'nonsense' as unknown as FlowUnitKind,
  }));

  assert.equal(state, before);
  assert.equal(selectNotesForSeat(state, 'room-1', 'seat-1').length, 1);
});

test('upsert bounds each seat to 100 notes, dropping the oldest', () => {
  let state = createSeatNotesState();
  for (let index = 0; index < 105; index += 1) {
    state = upsertPrivateSeatNote(state, note({
      noteId: `note-${index}`,
      text: `Draft ${index}`,
      updatedAtMs: index,
    }));
  }

  const notes = selectNotesForSeat(state, 'room-1', 'seat-1');
  assert.equal(notes.length, 100);
  assert.ok(!notes.some(entry => entry.noteId === 'note-0'));
  assert.ok(notes.some(entry => entry.noteId === 'note-104'));
});

test('promotion mints the shared node and marks the private note', () => {
  let state = createSeatNotesState();
  state = upsertPrivateSeatNote(state, note({ text: 'Promote me', draftKind: 'warrant', targetFlowNodeId: 'n1' }));

  const first = promoteSeatNoteToSharedFlow(state, 'seat-1', 'note-1', 'shared-1');
  assert.ok(first.sharedNode);
  assert.deepEqual(first.sharedNode, {
    id: 'shared-1',
    seatId: 'seat-1',
    teamId: 'team-a',
    side: 'proposition',
    speechIndex: 0,
    kind: 'warrant',
    text: 'Promote me',
    confidence: 1,
  });

  const stored = selectNotesForSeat(first.nextState, 'room-1', 'seat-1')[0];
  assert.equal(stored.promotedToNodeId, 'shared-1');
  // The private note is not shared state until promoted.
  assert.equal(selectNotesForSeat(state, 'room-1', 'seat-1')[0].promotedToNodeId, undefined);
});

test('a second promotion of the same note returns null', () => {
  let state = createSeatNotesState();
  state = upsertPrivateSeatNote(state, note());

  const first = promoteSeatNoteToSharedFlow(state, 'seat-1', 'note-1', 'shared-1');
  const second = promoteSeatNoteToSharedFlow(first.nextState, 'seat-1', 'note-1', 'shared-2');

  assert.equal(second.sharedNode, null);
  assert.equal(second.nextState, first.nextState);
  // A different seat cannot promote someone else's note.
  const opponent = promoteSeatNoteToSharedFlow(first.nextState, 'seat-2', 'note-1', 'shared-3');
  assert.equal(opponent.sharedNode, null);
});

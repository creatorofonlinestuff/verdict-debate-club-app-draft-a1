import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createFlowCard, type FlowCard } from '../src/lib/flow.ts';
import {
  addFlowCard,
  applyFlowDrop,
  cardsInColumn,
  decodeFlowDrag,
  droppedCardIds,
  encodeFlowDrag,
  flowThreads,
  hydrateFlowBoard,
  linkFlowClash,
  moveFlowCard,
  nudgeFlowCard,
  removeFlowCard,
  summarizeFlowBoard,
  updateFlowCard,
  suggestedClashParent,
  unlinkFlowClash,
} from '../src/lib/flowing/flowBoard.ts';

const make = (id: string, overrides: Partial<FlowCard> = {}): FlowCard => createFlowCard({
  segmentIndex: 0,
  side: 'proposition',
  kind: 'argument',
  claim: `Claim ${id} with enough words`,
  createdAt: '2026-01-01T00:00:00.000Z',
  ...overrides,
}, id)!;

test('hydration orders legacy cards by creation time', () => {
  const board = hydrateFlowBoard([
    make('late', { createdAt: '2026-01-01T00:02:00.000Z' }),
    make('early', { createdAt: '2026-01-01T00:01:00.000Z' }),
    make('other-column', { segmentIndex: 2 }),
  ]);
  assert.deepEqual(cardsInColumn(board, 0).map(card => card.id), ['early', 'late']);
  assert.deepEqual(cardsInColumn(board, 0).map(card => card.order), [0, 1]);
  assert.equal(cardsInColumn(board, 2).length, 1);
  assert.equal(hydrateFlowBoard([]).cards.length, 0);
});

test('a drop moves a card between speech columns and re-numbers both', () => {
  let board = hydrateFlowBoard([make('a'), make('b'), make('c')]);
  board = moveFlowCard(board, 'b', { segmentIndex: 1, index: 0, side: 'opposition' });
  assert.deepEqual(cardsInColumn(board, 0).map(card => card.id), ['a', 'c']);
  assert.deepEqual(cardsInColumn(board, 0).map(card => card.order), [0, 1]);
  assert.deepEqual(cardsInColumn(board, 1).map(card => card.id), ['b']);
  assert.equal(cardsInColumn(board, 1)[0].side, 'opposition');
  assert.equal(cardsInColumn(board, 1)[0].segmentIndex, 1);
  board = moveFlowCard(board, 'b', { segmentIndex: 0, index: 1, side: 'proposition' });
  assert.deepEqual(cardsInColumn(board, 0).map(card => card.id), ['a', 'b', 'c']);
  assert.equal(moveFlowCard(board, 'missing', { segmentIndex: 1, index: 0 }), board);
});

test('a card dropped before its clash parent loses the link', () => {
  let board = hydrateFlowBoard([make('parent', { segmentIndex: 2 }), make('child', { segmentIndex: 3, side: 'opposition' })]);
  const linked = linkFlowClash(board, 'parent', 'child');
  assert.equal(linked.ok, true);
  board = linked.state;
  assert.equal(board.cards.find(card => card.id === 'child')?.parentId, 'parent');
  board = moveFlowCard(board, 'child', { segmentIndex: 2, index: 0, side: 'proposition' });
  assert.equal(board.cards.find(card => card.id === 'child')?.parentId, null);
  board = moveFlowCard(board, 'child', { segmentIndex: 4, index: 0, side: 'opposition' });
  assert.equal(board.cards.find(card => card.id === 'child')?.parentId, null, 'the link was already cleared');
});

test('clash links reject self-links and cycles and can be removed', () => {
  let board = hydrateFlowBoard([make('a'), make('b'), make('c')]);
  const self = linkFlowClash(board, 'a', 'a');
  assert.equal(self.ok, false);
  const ab = linkFlowClash(board, 'a', 'b');
  assert.equal(ab.ok, true);
  board = ab.state;
  const bc = linkFlowClash(board, 'b', 'c');
  assert.equal(bc.ok, true);
  board = bc.state;
  const cycle = linkFlowClash(board, 'c', 'a');
  assert.equal(cycle.ok, false);
  if (!cycle.ok) assert.match(cycle.reason, /cycle/);
  board = unlinkFlowClash(board, 'b');
  assert.equal(board.cards.find(card => card.id === 'b')?.parentId, null);
});

test('threads, drops and unanswered points come from the parent links', () => {
  const unlinked = hydrateFlowBoard([
    make('prop', { segmentIndex: 0, side: 'proposition' }),
    make('opp', { segmentIndex: 1, side: 'opposition' }),
  ]);
  assert.deepEqual(droppedCardIds(unlinked), ['prop']);
  assert.equal(flowThreads(unlinked).length, 0);

  const linked = linkFlowClash(unlinked, 'prop', 'opp');
  assert.equal(linked.ok, true);
  const board = linked.state;
  assert.deepEqual(droppedCardIds(board), []);
  const threads = flowThreads(board);
  assert.equal(threads.length, 1);
  assert.equal(threads[0].proposition, 1);
  assert.equal(threads[0].opposition, 1);
  assert.deepEqual(threads[0].unansweredIds, ['opp']);
  assert.equal(board.cards.find(card => card.id === 'prop')?.threadId, board.cards.find(card => card.id === 'opp')?.threadId);

  const summary = summarizeFlowBoard(board);
  assert.equal(summary.total, 2);
  assert.equal(summary.linked, 1);
  assert.equal(summary.threads, 1);
  assert.equal(summary.dropped, 0);
  assert.equal(summary.bySide.proposition, 1);
  assert.equal(summary.bySide.opposition, 1);
});

test('a later opposing speech is what makes an unanswered point dropped', () => {
  const noOpportunity = hydrateFlowBoard([make('prop', { segmentIndex: 0 }), make('opp', { segmentIndex: 0, side: 'opposition' })]);
  assert.deepEqual(droppedCardIds(noOpportunity), []);
  const answeredByStatus = hydrateFlowBoard([
    make('prop', { segmentIndex: 0, status: 'answered' }),
    make('opp', { segmentIndex: 1, side: 'opposition' }),
  ]);
  assert.deepEqual(droppedCardIds(answeredByStatus), []);
});

test('drop-before-target and keyboard nudges share the move path', () => {
  let board = hydrateFlowBoard([make('a'), make('b'), make('c', { segmentIndex: 1, side: 'opposition' })]);
  board = applyFlowDrop(board, 'c', 0, 'a', 'proposition');
  assert.deepEqual(cardsInColumn(board, 0).map(card => card.id), ['c', 'a', 'b']);
  board = nudgeFlowCard(board, 'c', 0, 1, 'proposition');
  assert.deepEqual(cardsInColumn(board, 0).map(card => card.id), ['a', 'c', 'b']);
  board = nudgeFlowCard(board, 'c', 1, 0, 'opposition');
  assert.deepEqual(cardsInColumn(board, 1).map(card => card.id), ['c']);
});

test('dropping inside the same column uses the post-removal index', () => {
  let board = hydrateFlowBoard([make('a'), make('b'), make('c')]);
  board = applyFlowDrop(board, 'a', 0, 'b', 'proposition');
  assert.deepEqual(cardsInColumn(board, 0).map(card => card.id), ['a', 'b', 'c'], 'dropping a before b is a no-op');
  board = applyFlowDrop(board, 'c', 0, 'b', 'proposition');
  assert.deepEqual(cardsInColumn(board, 0).map(card => card.id), ['a', 'c', 'b']);
  board = applyFlowDrop(board, 'a', 0, null, 'proposition');
  assert.deepEqual(cardsInColumn(board, 0).map(card => card.id), ['c', 'b', 'a']);
});

test('the suggested clash parent is the most recent opposing point', () => {
  const board = hydrateFlowBoard([
    make('prop-1', { segmentIndex: 0 }),
    make('prop-2', { segmentIndex: 2 }),
    make('opp', { segmentIndex: 3, side: 'opposition' }),
    make('prop-3', { segmentIndex: 4 }),
  ]);
  assert.equal(suggestedClashParent(board, 'prop-3')?.id, 'opp');
  assert.equal(suggestedClashParent(board, 'missing'), null);
});

test('an explicit unlink survives a reload instead of being re-inferred', () => {
  let board = hydrateFlowBoard([
    make('a', { segmentIndex: 0 }),
    make('b', { segmentIndex: 1, side: 'opposition', kind: 'rebuttal' }),
  ]);
  assert.equal(board.cards.find(card => card.id === 'b')?.parentId, 'a');
  board = unlinkFlowClash(board, 'b');
  const reloaded = hydrateFlowBoard(board.cards);
  assert.equal(reloaded.cards.find(card => card.id === 'b')?.parentId, null);
});

test('adding, patching and removing cards keeps the board consistent', () => {
  let board = hydrateFlowBoard([make('a')]);
  board = addFlowCard(board, make('b'));
  assert.deepEqual(cardsInColumn(board, 0).map(card => [card.id, card.order]), [['a', 0], ['b', 1]]);
  board = updateFlowCard(board, 'b', { status: 'answered', claim: 'A better claim for b' });
  assert.equal(board.cards.find(card => card.id === 'b')?.status, 'answered');
  assert.equal(board.cards.find(card => card.id === 'b')?.claim, 'A better claim for b');
  const linked = linkFlowClash(board, 'a', 'b');
  assert.equal(linked.ok, true);
  board = linked.state;
  assert.equal(board.cards.find(card => card.id === 'b')?.parentId, 'a');
  board = removeFlowCard(board, 'a');
  assert.equal(board.cards.find(card => card.id === 'b')?.parentId, null);
  assert.equal(board.cards.length, 1);
});

test('the drag payload round-trips and rejects junk', () => {
  const raw = encodeFlowDrag('flow-123');
  assert.equal(decodeFlowDrag(raw), 'flow-123');
  assert.equal(decodeFlowDrag('not-json'), null);
  assert.equal(decodeFlowDrag(JSON.stringify({ v: 2, cardId: 'x' })), null);
  assert.equal(decodeFlowDrag(JSON.stringify({ v: 1, cardId: '' })), null);
});

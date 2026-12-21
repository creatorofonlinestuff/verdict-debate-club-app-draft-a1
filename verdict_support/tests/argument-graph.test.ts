import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  CITATION_BIT, EDGE_RELATIONS, PARENT_BIT, RUBRIC_FLAGS,
  csrNeighbours, decodeArgumentGraph, encodedGraphBytes, encodeArgumentGraph, graphPayloadBytes, graphSummary,
  packEdgeMask, packNodeMask, unpackEdgeMask, unpackNodeMask,
  type ArgumentGraph, type EdgeRelation, type RubricFlag,
} from '../src/lib/math/argument-graph.ts';

const CITATIONS = [
  'https://research.example.org/education/2025/rural-tutoring-meta-analysis',
  'https://data.example.gov/statistics/opportunity-gap/by-region/2024',
  'https://journal.example.net/ai-policy/rollout-costs-and-reversibility',
];

/** A realistic argument tree: claims, warrants, evidence cards, rebuttals. */
function sampleGraph(count = 26): ArgumentGraph {
  const kinds = ['claim', 'warrant', 'impact', 'rebuttal', 'evidence', 'weighing', 'cross', 'summary'] as const;
  const relations: EdgeRelation[] = ['supports', 'attacks', 'cites', 'rebuts'];
  const nodes = Array.from({ length: count }, (_, index) => ({
    id: `arg-node-${String(index).padStart(3, '0')}-${['claim', 'warrant', 'impact', 'rebuttal'][index % 4]}`,
    kind: kinds[index % kinds.length],
    parentId: index === 0 ? null : `arg-node-${String(Math.floor((index - 1) / 2)).padStart(3, '0')}-${['claim', 'warrant', 'impact', 'rebuttal'][(Math.floor((index - 1) / 2)) % 4]}`,
    rubricFlags: RUBRIC_FLAGS.filter((_, flag) => (index + flag) % 5 === 0),
    citation: index % 3 === 0 ? CITATIONS[(index / 3) % CITATIONS.length] : undefined,
  }));
  const edges = nodes.flatMap((node, index) => {
    if (index === 0) return [];
    return [
      { from: node.id, to: nodes[Math.floor((index - 1) / 2)].id, relation: relations[index % relations.length] },
      { from: node.id, to: nodes[Math.max(0, index - 2)].id, relation: relations[(index + 1) % relations.length] },
    ];
  });
  return { nodes, edges };
}

const byEdge = (left: { from: string; to: string; relation: string }, right: { from: string; to: string; relation: string }) =>
  left.from.localeCompare(right.from) || left.to.localeCompare(right.to) || left.relation.localeCompare(right.relation);

test('node masks pack kind, rubric flags, parent and citation bits', () => {
  const flags: RubricFlag[] = ['mechanism', 'evidence', 'extension'];
  const mask = packNodeMask('rebuttal', flags, true, true);
  assert.ok(mask & PARENT_BIT);
  assert.ok(mask & CITATION_BIT);
  const unpacked = unpackNodeMask(mask);
  assert.equal(unpacked.kind, 'rebuttal');
  assert.deepEqual(unpacked.flags, flags);
  assert.equal(unpacked.hasParent, true);
  assert.equal(unpacked.hasCitation, true);
  assert.equal(unpackNodeMask(packNodeMask('claim')).hasParent, false);
});

test('edge masks round-trip every relation', () => {
  assert.equal(unpackEdgeMask(packEdgeMask(['attacks'])).length, 1);
  assert.deepEqual(unpackEdgeMask(packEdgeMask(['supports', 'cites'])), ['supports', 'cites']);
  assert.deepEqual(unpackEdgeMask(0), []);
  assert.ok(EDGE_RELATIONS.every((relation, bit) => (packEdgeMask([relation]) & (1 << bit)) !== 0));
});

test('the bitmask + CSR encoding round-trips the argument graph', () => {
  const graph = sampleGraph();
  graph.nodes[0].text = 'Mandatory AI tutoring closes the rural access gap.';
  const decoded = decodeArgumentGraph(encodeArgumentGraph(graph));
  assert.equal(decoded.nodes.length, graph.nodes.length);
  for (const [index, node] of graph.nodes.entries()) {
    const other = decoded.nodes[index];
    assert.equal(other.id, node.id);
    assert.equal(other.kind, node.kind);
    assert.equal(other.parentId ?? null, node.parentId ?? null);
    assert.equal(other.citation, node.citation);
    assert.equal(other.text, node.text);
    assert.deepEqual(other.rubricFlags ?? [], node.rubricFlags);
  }
  assert.deepEqual(decoded.edges?.slice().sort(byEdge), graph.edges?.slice().sort(byEdge));
});

test('CSR offsets are monotonic and cover every adjacency slot', () => {
  const graph = sampleGraph(12);
  const encoded = encodeArgumentGraph(graph);
  assert.equal(encoded.r.length, graph.nodes.length + 1);
  assert.equal(encoded.r[0], 0);
  assert.equal(encoded.r.at(-1), graph.edges?.length);
  for (let row = 0; row < graph.nodes.length; row += 1) {
    assert.ok(encoded.r[row + 1] >= encoded.r[row]);
    const neighbours = csrNeighbours(encoded, row);
    assert.equal(neighbours.length, encoded.r[row + 1] - encoded.r[row]);
    for (const neighbour of neighbours) assert.ok(neighbour.index >= 0 && neighbour.index < graph.nodes.length);
  }
});

test('the compact payload cuts the graph by more than 65%', () => {
  const graph = sampleGraph();
  const summary = graphSummary(graph);
  assert.ok(summary.saving > 65, `expected >65% saving, got ${summary.saving}% (${summary.encodedBytes}/${summary.naiveBytes} bytes)`);
  assert.equal(summary.nodes, graph.nodes.length);
  assert.equal(summary.edges, graph.edges?.length);
  assert.equal(summary.citations, 3);
  assert.equal(summary.degree.reduce((sum, degree) => sum + degree, 0), graph.edges?.length);
  assert.ok(encodedGraphBytes(encodeArgumentGraph(graph)) < graphPayloadBytes(graph));
});

test('a citation shared by many nodes is stored once', () => {
  const graph = sampleGraph();
  const encoded = encodeArgumentGraph(graph);
  assert.equal(encoded.c?.length, 3);
  assert.equal(new Set(encoded.c).size, encoded.c?.length);
  const evidence = graph.nodes.filter(node => node.citation === CITATIONS[0]).length;
  assert.ok(evidence > 1, 'the fixture reuses a citation');
  assert.equal(encoded.c?.filter(citation => citation === CITATIONS[0]).length, 1);
});

test('malformed payloads are rejected instead of silently decoded', () => {
  const encoded = encodeArgumentGraph(sampleGraph(4));
  assert.throws(() => decodeArgumentGraph({ ...encoded, v: 2 as 1 }), /Unsupported/);
  assert.throws(() => decodeArgumentGraph({ ...encoded, r: [0, 1] }), /CSR offsets/);
  assert.throws(() => decodeArgumentGraph({ ...encoded, r: [0, 1, 0, 2, 2], a: [0, 0], e: [1, 1] }), /monotonic/);
  assert.throws(() => decodeArgumentGraph({ ...encoded, a: [99], e: [1], r: [0, 1, 1, 1, 1] }), /out of range/);
  assert.throws(() => encodeArgumentGraph({ nodes: [{ id: 'x', kind: 'claim' }, { id: 'x', kind: 'impact' }] }), /Duplicate/);
  assert.throws(() => encodeArgumentGraph({ nodes: [{ id: 'x', kind: 'claim', parentId: 'missing' }] }), /unknown parent/);
  assert.throws(() => encodeArgumentGraph({ nodes: [{ id: 'x', kind: 'claim' }], edges: [{ from: 'x', to: 'y', relation: 'supports' }] }), /unknown target/);
  assert.throws(() => encodeArgumentGraph({ nodes: [{ id: 'x', kind: 'nope' as 'claim' }] }), /Unknown argument node kind/);
});

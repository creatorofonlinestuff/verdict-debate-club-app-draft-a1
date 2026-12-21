import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  analyzeEvidenceGraph, authorityRanking, decodeEvidenceGraph, detectCircularCitations,
  encodeEvidenceGraph, graphInvariants, personalizedPageRank, unsupportedLeaps,
  type EvidenceGraphInput,
} from '../src/lib/math/evidenceGraph.ts';

const sample: EvidenceGraphInput = {
  nodes: [
    { id: 'claim-A', kind: 'claim' },
    { id: 'ev-1', kind: 'evidence' },
    { id: 'src-1', kind: 'source' },
    { id: 'claim-B', kind: 'claim' },
    { id: 'ev-2', kind: 'evidence' },
  ],
  edges: [
    { from: 'claim-A', to: 'ev-1', relation: 'cites' },
    { from: 'ev-1', to: 'src-1', relation: 'supports' },
    { from: 'claim-B', to: 'ev-2', relation: 'cites' },
  ],
};

test('the evidence graph round-trips through CSR', () => {
  const encoded = encodeEvidenceGraph(sample);
  const decoded = decodeEvidenceGraph(encoded);
  assert.deepEqual(decoded.nodes.map(node => node.id), sample.nodes.map(node => node.id));
  assert.deepEqual(decoded.edges, sample.edges);
  assert.equal(encoded.r.length, sample.nodes.length + 1);
  assert.equal(encoded.rr.length, sample.nodes.length + 1);
  assert.equal(encoded.r.at(-1), sample.edges!.length);
});

test('duplicate edges are collapsed but distinct relations survive', () => {
  const encoded = encodeEvidenceGraph({
    nodes: [{ id: 'a', kind: 'claim' }, { id: 'b', kind: 'evidence' }],
    edges: [
      { from: 'a', to: 'b', relation: 'cites' },
      { from: 'a', to: 'b', relation: 'cites' },
      { from: 'a', to: 'b', relation: 'supports' },
    ],
  });
  assert.equal(encoded.a.length, 2);
});

test('invalid ids, kinds, relations and endpoints are rejected', () => {
  assert.throws(() => encodeEvidenceGraph({ nodes: [{ id: '', kind: 'claim' }] }), /non-empty id/);
  assert.throws(() => encodeEvidenceGraph({ nodes: [{ id: 'a', kind: 'claim' }, { id: 'a', kind: 'evidence' }] }), /Duplicate/);
  assert.throws(() => encodeEvidenceGraph({ nodes: [{ id: 'a', kind: 'nope' as 'claim' }] }), /Unknown evidence node kind/);
  assert.throws(() => encodeEvidenceGraph({ nodes: [{ id: 'a', kind: 'claim' }], edges: [{ from: 'a', to: 'b', relation: 'cites' }] }), /unknown target/);
  assert.throws(() => encodeEvidenceGraph({ nodes: [{ id: 'a', kind: 'claim' }, { id: 'b', kind: 'evidence' }], edges: [{ from: 'a', to: 'b', relation: 'nope' as 'cites' }] }), /Unknown evidence relation/);
});

test('adjacency masks exist for small graphs and disappear past the word limit', () => {
  assert.ok(encodeEvidenceGraph(sample).m);
  const wide = encodeEvidenceGraph({
    nodes: Array.from({ length: 31 }, (_, index) => ({ id: `n-${index}`, kind: 'claim' as const })),
    edges: [{ from: 'n-0', to: 'n-30', relation: 'supports' }],
  });
  assert.equal(wide.m, undefined);
  assert.equal(wide.a.length, 1);
});

test('Personalized PageRank is a probability distribution', () => {
  const encoded = encodeEvidenceGraph(sample);
  const result = personalizedPageRank(encoded, ['claim-A']);
  const total = Object.values(result.scores).reduce((sum, value) => sum + value, 0);
  assert.ok(Math.abs(total - 1) < 1e-3, `sum ${total}`);
  assert.equal(result.converged, true);
  assert.ok(result.iterations > 0);
});

test('seeding a claim concentrates authority in its own citation chain', () => {
  const encoded = encodeEvidenceGraph(sample);
  const scores = personalizedPageRank(encoded, ['claim-A']).scores;
  assert.ok(scores['ev-1'] > scores['claim-B']);
  assert.ok(scores['src-1'] > scores['ev-2']);
});

test('damping zero returns the seed vector exactly', () => {
  const encoded = encodeEvidenceGraph(sample);
  const scores = personalizedPageRank(encoded, ['claim-A'], { damping: 0 }).scores;
  assert.equal(scores['claim-A'], 1);
  assert.equal(scores['ev-1'], 0);
});

test('an unknown seed falls back to a uniform reset vector', () => {
  const encoded = encodeEvidenceGraph(sample);
  const result = personalizedPageRank(encoded, ['missing']);
  const total = Object.values(result.scores).reduce((sum, value) => sum + value, 0);
  assert.ok(Math.abs(total - 1) < 1e-3);
  assert.ok(Object.values(result.scores).every(value => value > 0));
});

test('an empty graph has an empty ranking', () => {
  const encoded = encodeEvidenceGraph({ nodes: [] });
  assert.deepEqual(personalizedPageRank(encoded, []).scores, {});
  assert.deepEqual(authorityRanking(encoded, []), []);
  assert.deepEqual(graphInvariants(encoded).nodes, 0);
});

test('invariants count sources, sinks, mutual pairs and reachable pairs', () => {
  const invariants = graphInvariants(encodeEvidenceGraph({
    nodes: [{ id: 'a', kind: 'claim' }, { id: 'b', kind: 'evidence' }, { id: 'c', kind: 'source' }, { id: 'd', kind: 'claim' }],
    edges: [
      { from: 'a', to: 'b', relation: 'cites' },
      { from: 'b', to: 'a', relation: 'supports' },
      { from: 'b', to: 'c', relation: 'supports' },
    ],
  }));
  assert.equal(invariants.nodes, 4);
  assert.equal(invariants.edges, 3);
  assert.equal(invariants.sources, 1, 'only d has no incoming edge');
  assert.equal(invariants.sinks, 2, 'c and d have no outgoing edges');
  assert.equal(invariants.mutualPairs, 1);
  assert.equal(invariants.reachablePairs, 4, 'a<->b plus both reach c');
  assert.equal(invariants.maskExact, true);
});

test('self loops and cyclic nodes are marked by the reachability closure', () => {
  const invariants = graphInvariants(encodeEvidenceGraph({
    nodes: ['a', 'b', 'c', 'd'].map(id => ({ id, kind: 'claim' as const })),
    edges: [
      { from: 'a', to: 'b', relation: 'supports' },
      { from: 'b', to: 'c', relation: 'supports' },
      { from: 'c', to: 'a', relation: 'supports' },
      { from: 'd', to: 'd', relation: 'attacks' },
    ],
  }));
  assert.equal(invariants.selfLoops, 1);
  assert.equal(invariants.cyclicNodes, 4);
});

test('Tarjan finds the cycle group and the self-citation', () => {
  const encoded = encodeEvidenceGraph({
    nodes: ['a', 'b', 'c', 'd', 'e'].map(id => ({ id, kind: 'evidence' as const })),
    edges: [
      { from: 'a', to: 'b', relation: 'cites' },
      { from: 'b', to: 'c', relation: 'cites' },
      { from: 'c', to: 'a', relation: 'cites' },
      { from: 'd', to: 'd', relation: 'cites' },
      { from: 'e', to: 'a', relation: 'supports' },
    ],
  });
  const circular = detectCircularCitations(encoded);
  assert.deepEqual(circular.cycles, [['a', 'b', 'c']]);
  assert.deepEqual(circular.selfCitations, ['d']);
  assert.equal(circular.truncated, false);
});

test('an acyclic citation chain reports no cycles', () => {
  const circular = detectCircularCitations(encodeEvidenceGraph(sample));
  assert.deepEqual(circular.cycles, []);
  assert.deepEqual(circular.selfCitations, []);
});

test('unsupported leaps name orphan evidence, uncited claims and dangling sources', () => {
  const leaps = unsupportedLeaps(encodeEvidenceGraph({
    nodes: [
      { id: 'claim-with-evidence', kind: 'claim' },
      { id: 'ev-cited', kind: 'evidence' },
      { id: 'ev-orphan', kind: 'evidence' },
      { id: 'claim-bare', kind: 'claim' },
      { id: 'src-orphan', kind: 'source' },
      { id: 'self-cite', kind: 'evidence' },
    ],
    edges: [
      { from: 'claim-with-evidence', to: 'ev-cited', relation: 'cites' },
      { from: 'self-cite', to: 'self-cite', relation: 'cites' },
    ],
  }));
  const reasons = Object.fromEntries(leaps.map(leap => [leap.node, leap.reason]));
  assert.equal(reasons['ev-orphan'], 'orphan-evidence');
  assert.equal(reasons['claim-bare'], 'unsupported-claim');
  assert.equal(reasons['src-orphan'], 'dangling-source');
  assert.equal(reasons['self-cite'], 'self-citation');
  assert.equal(reasons['claim-with-evidence'], undefined);
  assert.equal(reasons['ev-cited'], undefined);
});

test('authority ranking is sorted, numbered and complete', () => {
  const ranking = authorityRanking(encodeEvidenceGraph(sample), ['claim-A']);
  assert.equal(ranking.length, sample.nodes.length);
  assert.deepEqual(ranking.map(row => row.rank), ranking.map((_, index) => index + 1));
  for (let index = 1; index < ranking.length; index += 1) assert.ok(ranking[index - 1].authority >= ranking[index].authority);
  assert.equal(ranking[0].id, 'claim-A');
});

test('analysis bundles invariants, cycles, leaps and ranking', () => {
  const analysis = analyzeEvidenceGraph(encodeEvidenceGraph(sample), ['claim-A']);
  assert.equal(analysis.invariants.nodes, 5);
  assert.deepEqual(analysis.circular.cycles, []);
  assert.deepEqual(analysis.leaps, []);
  assert.equal(analysis.ranking.length, 5);
  assert.equal(analysis.converged, true);
});

test('a 30-node citation graph is analysed in under two milliseconds', () => {
  const nodes = Array.from({ length: 30 }, (_, index) => ({ id: `node-${index}`, kind: (['claim', 'evidence', 'source'] as const)[index % 3] }));
  const edges = nodes.flatMap((node, index) => [
    { from: node.id, to: nodes[(index + 1) % nodes.length].id, relation: 'cites' as const },
    { from: node.id, to: nodes[(index + 7) % nodes.length].id, relation: 'supports' as const },
  ]);
  const encoded = encodeEvidenceGraph({ nodes, edges });
  for (let warmup = 0; warmup < 5; warmup += 1) analyzeEvidenceGraph(encoded, ['node-0']);
  const samples: number[] = [];
  for (let run = 0; run < 21; run += 1) {
    const started = performance.now();
    analyzeEvidenceGraph(encoded, ['node-0']);
    samples.push(performance.now() - started);
  }
  samples.sort((left, right) => left - right);
  const medianMs = samples[Math.floor(samples.length / 2)];
  assert.ok(medianMs < 2, `median ${medianMs.toFixed(3)}ms`);
});

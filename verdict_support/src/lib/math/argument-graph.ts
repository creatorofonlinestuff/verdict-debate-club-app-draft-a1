// Bitmask + CSR encoding for argument graphs.
//
// An argument tree is small in meaning and huge in JSON: repeated field names,
// repeated citation URLs and one object per edge. This codec keeps the same
// information in three parallel integer arrays:
//
//   m  per-node bitmask: 3 kind bits | 9 rubric-flag bits | parent | citation
//   r  CSR row offsets (length n + 1)
//   a  CSR neighbour indices, e  per-edge relation bitmask
//
// Sparse side tables hold the parent index and the citation dictionary, so a
// citation shared by ten evidence cards is stored once. Decoding is exact
// except for ordering that a bitmask cannot express (rubric flags come back in
// canonical order and edges are grouped by source), which is documented in the
// round-trip tests.

import { utf8 } from '../crypto/bytes';

export const NODE_KINDS = ['claim', 'warrant', 'impact', 'rebuttal', 'evidence', 'weighing', 'cross', 'summary'] as const;
export type NodeKind = typeof NODE_KINDS[number];

export const RUBRIC_FLAGS = ['mechanism', 'impact', 'clash', 'evidence', 'weighing', 'delivery', 'fallacy', 'unanswered', 'extension'] as const;
export type RubricFlag = typeof RUBRIC_FLAGS[number];

export const EDGE_RELATIONS = ['supports', 'attacks', 'cites', 'rebuts'] as const;
export type EdgeRelation = typeof EDGE_RELATIONS[number];

export type ArgumentGraphNode = {
  id: string;
  kind: NodeKind;
  parentId?: string | null;
  rubricFlags?: RubricFlag[];
  citation?: string;
  text?: string;
};

export type ArgumentGraphEdge = { from: string; to: string; relation: EdgeRelation };

export type ArgumentGraph = { nodes: ArgumentGraphNode[]; edges?: ArgumentGraphEdge[] };

/** Compact wire form. Field names are one letter on purpose. */
export type EncodedArgumentGraph = {
  v: 1;
  /** Node ids in index order. */
  id: string[];
  /** Per-node bitmask. */
  m: number[];
  /** Sparse node index -> parent index. */
  p?: Record<string, number>;
  /** Citation dictionary (deduplicated). */
  c?: string[];
  /** Sparse node index -> citation dictionary slot. */
  x?: Record<string, number>;
  /** CSR row offsets, length n + 1. */
  r: number[];
  /** CSR neighbour indices. */
  a: number[];
  /** Per-edge relation bitmask, parallel to `a`. */
  e: number[];
  /** Optional node text, parallel to `id` (null when absent). */
  t?: (string | null)[];
};

const KIND_SHIFT = 0;
const KIND_BITS = 3;
export const FLAG_SHIFT = KIND_SHIFT + KIND_BITS;
export const PARENT_BIT = 1 << (FLAG_SHIFT + RUBRIC_FLAGS.length);
export const CITATION_BIT = 1 << (FLAG_SHIFT + RUBRIC_FLAGS.length + 1);

const KIND_MASK = (1 << KIND_BITS) - 1;

/** Pack one node's kind, rubric flags and presence bits into one integer. */
export function packNodeMask(kind: NodeKind, flags: readonly RubricFlag[] = [], hasParent = false, hasCitation = false): number {
  const kindCode = NODE_KINDS.indexOf(kind);
  if (kindCode < 0) throw new Error(`Unknown argument node kind: ${String(kind)}`);
  let mask = (kindCode & KIND_MASK) << KIND_SHIFT;
  for (const flag of flags) {
    const bit = RUBRIC_FLAGS.indexOf(flag);
    if (bit < 0) throw new Error(`Unknown rubric flag: ${String(flag)}`);
    mask |= 1 << (FLAG_SHIFT + bit);
  }
  if (hasParent) mask |= PARENT_BIT;
  if (hasCitation) mask |= CITATION_BIT;
  return mask >>> 0;
}

export function unpackNodeMask(mask: number): { kind: NodeKind; flags: RubricFlag[]; hasParent: boolean; hasCitation: boolean } {
  const value = Number(mask) >>> 0;
  const kind = NODE_KINDS[value & KIND_MASK];
  if (!kind) throw new Error(`Invalid node kind bits in mask ${value}.`);
  const flags = RUBRIC_FLAGS.filter((_, bit) => ((value >> (FLAG_SHIFT + bit)) & 1) === 1);
  return { kind, flags, hasParent: (value & PARENT_BIT) !== 0, hasCitation: (value & CITATION_BIT) !== 0 };
}

export function packEdgeMask(relations: readonly EdgeRelation[]): number {
  let mask = 0;
  for (const relation of relations) {
    const bit = EDGE_RELATIONS.indexOf(relation);
    if (bit < 0) throw new Error(`Unknown edge relation: ${String(relation)}`);
    mask |= 1 << bit;
  }
  return mask >>> 0;
}

export function unpackEdgeMask(mask: number): EdgeRelation[] {
  return EDGE_RELATIONS.filter((_, bit) => ((Number(mask) >>> bit) & 1) === 1);
}

/** Encode an argument graph into bitmasks plus CSR adjacency. */
export function encodeArgumentGraph(graph: ArgumentGraph): EncodedArgumentGraph {
  const nodes = Array.isArray(graph?.nodes) ? graph.nodes : [];
  const index = new Map<string, number>();
  nodes.forEach((node, position) => {
    if (!node || typeof node.id !== 'string' || !node.id) throw new Error(`Argument node ${position} needs a non-empty id.`);
    if (index.has(node.id)) throw new Error(`Duplicate argument node id: ${node.id}`);
    index.set(node.id, position);
  });

  const citations: string[] = [];
  const citationSlots = new Map<string, number>();
  const masks: number[] = [];
  const parents: Record<string, number> = {};
  const citationIndex: Record<string, number> = {};
  const texts: (string | null)[] = [];
  let hasText = false;

  nodes.forEach((node, position) => {
    let hasParent = false;
    let hasCitation = false;
    if (node.parentId) {
      const parent = index.get(node.parentId);
      if (parent === undefined) throw new Error(`Node ${node.id} names an unknown parent: ${node.parentId}`);
      if (parent === position) throw new Error(`Node ${node.id} cannot be its own parent.`);
      parents[String(position)] = parent;
      hasParent = true;
    }
    if (node.citation) {
      let slot = citationSlots.get(node.citation);
      if (slot === undefined) {
        slot = citations.length;
        citationSlots.set(node.citation, slot);
        citations.push(node.citation);
      }
      citationIndex[String(position)] = slot;
      hasCitation = true;
    }
    masks.push(packNodeMask(node.kind, node.rubricFlags ?? [], hasParent, hasCitation));
    if (node.text !== undefined) hasText = true;
    texts.push(node.text ?? null);
  });

  const rows: Array<Array<{ to: number; mask: number }>> = nodes.map(() => []);
  const edges = Array.isArray(graph.edges) ? graph.edges : [];
  for (const edge of edges) {
    const from = index.get(edge.from);
    const to = index.get(edge.to);
    if (from === undefined) throw new Error(`Edge names an unknown source: ${edge.from}`);
    if (to === undefined) throw new Error(`Edge names an unknown target: ${edge.to}`);
    rows[from].push({ to, mask: packEdgeMask([edge.relation]) });
  }

  const offsets: number[] = [0];
  const columns: number[] = [];
  const edgeMasks: number[] = [];
  for (const row of rows) {
    row.sort((left, right) => left.to - right.to || left.mask - right.mask);
    for (const edge of row) {
      columns.push(edge.to);
      edgeMasks.push(edge.mask);
    }
    offsets.push(columns.length);
  }

  const encoded: EncodedArgumentGraph = { v: 1, id: nodes.map(node => node.id), m: masks, r: offsets, a: columns, e: edgeMasks };
  if (Object.keys(parents).length) encoded.p = parents;
  if (citations.length) {
    encoded.c = citations;
    encoded.x = citationIndex;
  }
  if (hasText) encoded.t = texts;
  return encoded;
}

function assertIndex(value: unknown, limit: number, label: string): number {
  const index = Number(value);
  if (!Number.isInteger(index) || index < 0 || index >= limit) throw new Error(`${label} is out of range.`);
  return index;
}

/** Decode the compact wire form back into a full argument graph. */
export function decodeArgumentGraph(encoded: EncodedArgumentGraph): ArgumentGraph {
  if (!encoded || encoded.v !== 1) throw new Error('Unsupported argument graph payload.');
  const { id, m, r, a, e } = encoded;
  if (!Array.isArray(id) || !Array.isArray(m) || !Array.isArray(r) || !Array.isArray(a) || !Array.isArray(e)) {
    throw new Error('Argument graph payload is missing required arrays.');
  }
  const count = id.length;
  if (m.length !== count) throw new Error('Node mask count does not match the node dictionary.');
  if (r.length !== count + 1) throw new Error('CSR offsets must have one more entry than nodes.');
  if (r[0] !== 0) throw new Error('CSR offsets must start at zero.');
  if (r[count] !== a.length || a.length !== e.length) throw new Error('CSR offsets do not cover the adjacency arrays.');
  for (let row = 0; row < count; row += 1) {
    if (!Number.isInteger(r[row]) || r[row] < 0 || r[row + 1] < r[row]) throw new Error('CSR offsets must be monotonic.');
  }
  if (new Set(id).size !== count) throw new Error('Node ids must be unique.');

  const nodes: ArgumentGraphNode[] = id.map((nodeId, position) => {
    if (typeof nodeId !== 'string' || !nodeId) throw new Error(`Node ${position} has an invalid id.`);
    const { kind, flags, hasParent, hasCitation } = unpackNodeMask(m[position]);
    const node: ArgumentGraphNode = { id: nodeId, kind };
    if (flags.length) node.rubricFlags = flags;
    if (hasParent) {
      const parent = assertIndex(encoded.p?.[String(position)], count, `Parent of ${nodeId}`);
      node.parentId = id[parent];
    }
    if (hasCitation) {
      const slot = assertIndex(encoded.x?.[String(position)], encoded.c?.length ?? 0, `Citation of ${nodeId}`);
      node.citation = encoded.c![slot];
    }
    const text = encoded.t?.[position];
    if (text !== null && text !== undefined) node.text = text;
    return node;
  });

  const edges: ArgumentGraphEdge[] = [];
  for (let row = 0; row < count; row += 1) {
    for (let cursor = r[row]; cursor < r[row + 1]; cursor += 1) {
      const to = assertIndex(a[cursor], count, `Edge target from ${id[row]}`);
      for (const relation of unpackEdgeMask(e[cursor])) edges.push({ from: id[row], to: id[to], relation });
    }
  }
  return { nodes, edges };
}

/** Neighbours of one node in the encoded CSR form. */
export function csrNeighbours(encoded: EncodedArgumentGraph, nodeIndex: number): Array<{ index: number; relations: EdgeRelation[] }> {
  const count = encoded.id.length;
  if (!Number.isInteger(nodeIndex) || nodeIndex < 0 || nodeIndex >= count) throw new Error('Node index is out of range.');
  const neighbours: Array<{ index: number; relations: EdgeRelation[] }> = [];
  for (let cursor = encoded.r[nodeIndex]; cursor < encoded.r[nodeIndex + 1]; cursor += 1) {
    neighbours.push({ index: encoded.a[cursor], relations: unpackEdgeMask(encoded.e[cursor]) });
  }
  return neighbours;
}

const byteLength = (value: unknown): number => utf8(JSON.stringify(value)).length;

/** Byte cost of the naive object graph, for compression comparisons. */
export function graphPayloadBytes(graph: ArgumentGraph): number {
  return byteLength(graph);
}

/** Byte cost of the compact wire form. */
export function encodedGraphBytes(encoded: EncodedArgumentGraph): number {
  return byteLength(encoded);
}

/** Compact statistics for badges and logs. */
export function graphSummary(graph: ArgumentGraph): {
  nodes: number;
  edges: number;
  citations: number;
  flags: number;
  naiveBytes: number;
  encodedBytes: number;
  saving: number;
  degree: number[];
} {
  const encoded = encodeArgumentGraph(graph);
  const naiveBytes = graphPayloadBytes(graph);
  const encodedBytes = encodedGraphBytes(encoded);
  const degree = encoded.id.map((_, index) => encoded.r[index + 1] - encoded.r[index]);
  return {
    nodes: graph.nodes.length,
    edges: graph.edges?.length ?? 0,
    citations: new Set(graph.nodes.map(node => node.citation).filter(Boolean)).size,
    flags: graph.nodes.reduce((sum, node) => sum + (node.rubricFlags?.length ?? 0), 0),
    naiveBytes,
    encodedBytes,
    saving: naiveBytes > 0 ? Math.round((1 - encodedBytes / naiveBytes) * 1000) / 10 : 0,
    degree,
  };
}

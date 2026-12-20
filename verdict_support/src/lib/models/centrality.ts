// Structural importance of arguments in a clash graph: PageRank finds hubs
// that many arguments attack, Brandes betweenness finds arguments that sit on
// the most shortest paths. An argument high on both is load-bearing: if it
// falls, a large part of the extension falls with it.

import { attackedBy, groundedExtension, type ArgumentationFramework } from '../dung';

export function pagerank(nodes: string[], edges: [string, string][], options: { damping?: number; iterations?: number } = {}): Record<string, number> {
  const damping = options.damping ?? 0.85;
  const iterations = options.iterations ?? 40;
  const unique = [...new Set(nodes)];
  if (!unique.length) return {};
  const outgoing = new Map(unique.map(node => [node, [] as string[]]));
  for (const [from, to] of edges) {
    if (outgoing.has(from) && outgoing.has(to)) outgoing.get(from)!.push(to);
  }
  let rank = Object.fromEntries(unique.map(node => [node, 1 / unique.length]));
  for (let iteration = 0; iteration < iterations; iteration += 1) {
    const next = Object.fromEntries(unique.map(node => [node, (1 - damping) / unique.length]));
    let dangling = 0;
    for (const node of unique) {
      const links = outgoing.get(node)!;
      if (!links.length) { dangling += rank[node]; continue; }
      for (const target of links) next[target] += damping * rank[node] / links.length;
    }
    for (const node of unique) next[node] += damping * dangling / unique.length;
    rank = next;
  }
  return rank;
}

/** Brandes' algorithm for directed, unweighted betweenness centrality. */
export function betweennessCentrality(nodes: string[], edges: [string, string][]): Record<string, number> {
  const unique = [...new Set(nodes)];
  const adjacency = new Map(unique.map(node => [node, [] as string[]]));
  for (const [from, to] of edges) if (adjacency.has(from) && adjacency.has(to)) adjacency.get(from)!.push(to);
  const centrality: Record<string, number> = Object.fromEntries(unique.map(node => [node, 0]));
  for (const source of unique) {
    const stack: string[] = [];
    const predecessors = new Map(unique.map(node => [node, [] as string[]]));
    const paths = new Map(unique.map(node => [node, 0]));
    const distance = new Map(unique.map(node => [node, -1]));
    paths.set(source, 1);
    distance.set(source, 0);
    const queue: string[] = [source];
    while (queue.length) {
      const current = queue.shift()!;
      stack.push(current);
      for (const neighbour of adjacency.get(current) ?? []) {
        if (distance.get(neighbour)! < 0) { distance.set(neighbour, distance.get(current)! + 1); queue.push(neighbour); }
        if (distance.get(neighbour) === distance.get(current)! + 1) {
          paths.set(neighbour, paths.get(neighbour)! + paths.get(current)!);
          predecessors.get(neighbour)!.push(current);
        }
      }
    }
    const dependency: Record<string, number> = Object.fromEntries(unique.map(node => [node, 0]));
    while (stack.length) {
      const node = stack.pop()!;
      for (const previous of predecessors.get(node)!) {
        dependency[previous] += (paths.get(previous)! / paths.get(node)!) * (1 + dependency[node]);
      }
      if (node !== source) centrality[node] += dependency[node];
    }
  }
  return centrality;
}

export type Bottleneck = { argument: string; betweenness: number; pagerank: number; score: number; collapses: number };

/**
 * Rank load-bearing arguments. `collapses` counts how many grounded arguments
 * are lost when this argument is removed, which is the practical meaning of a
 * bottleneck in a round.
 */
export function bottleneckArguments(framework: ArgumentationFramework, top = 3): Bottleneck[] {
  const baseGrounded = groundedExtension(framework).length;
  const rank = pagerank(framework.arguments, framework.attacks);
  const between = betweennessCentrality(framework.arguments, framework.attacks);
  const maxRank = Math.max(...Object.values(rank), 1e-9);
  const maxBetween = Math.max(...Object.values(between), 1e-9);
  const rows = framework.arguments.map(argument => {
    const reduced: ArgumentationFramework = {
      arguments: framework.arguments.filter(item => item !== argument),
      attacks: framework.attacks.filter(([from, to]) => from !== argument && to !== argument),
    };
    const collapses = Math.max(0, baseGrounded - groundedExtension(reduced).length);
    const score = Math.round(((between[argument] / maxBetween) * 0.55 + (rank[argument] / maxRank) * 0.25 + Math.min(1, collapses / 3) * 0.2) * 1000) / 1000;
    return { argument, betweenness: Math.round(between[argument] * 100) / 100, pagerank: Math.round(rank[argument] * 1000) / 1000, score, collapses };
  });
  return rows.sort((left, right) => right.score - left.score).slice(0, Math.max(1, top));
}

/** Attackers of the grounded extension that are themselves undecided - the contested frontier. */
export function contestedFrontier(framework: ArgumentationFramework): string[] {
  const grounded = groundedExtension(framework);
  const attacked = attackedBy(framework, grounded);
  return framework.arguments.filter(argument => attacked.has(argument) && !grounded.includes(argument));
}

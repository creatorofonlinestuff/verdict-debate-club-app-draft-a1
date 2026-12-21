// Weighted bipolar argumentation graph with gradual (QuAD / DF-QuAD) semantics.
//
// A live debate clash is not just "A attacks B": a speaker can support a claim
// while another undermines its warrant. The graph is therefore bipolar:
//
//   G = (A, R_att, R_sup, w0)   with base score w0(a) in [0, 1]
//
// The aggregated attack and support on a are the noisy-OR products
//
//   att(a) = 1 - prod_{b in R_att(a)} (1 - w_ba * sigma(b))
//   sup(a) = 1 - prod_{c in R_sup(a)} (1 - w_ca * sigma(c))
//
// (the product form is exactly the prompt's prod(1 - sigma) with edge weights),
// and DF-QuAD combines them:
//
//   if att >= sup:  sigma(a) = w0(a) * (1 - (att - sup))
//   else:           sigma(a) = w0(a) + (1 - w0(a)) * (sup - att)
//
// Both branches stay in [0, 1] for w0, att, sup in [0, 1]: the first is
// w0 * something in [0, 1], the second is a convex combination. The fixed point
// is found by synchronous iteration with optional damping; cyclic graphs that
// do not settle are reported as unconverged instead of pretending.
//
// Dropped-argument impact answers the post-round question "what did this
// argument actually do?": remove a from the graph, re-run the semantics, and
// report sigma_without - sigma_with for every other argument. An argument with
// a large positive impact was load-bearing; one with a negative impact was
// suppressing stronger material by attacking it.

export type BipolarArgument = { id: string; base?: number; text?: string; side?: 'prop' | 'opp' | 'neutral' };

export type BipolarRelation = { from: string; to: string; weight?: number };

export type BipolarGraphInput = {
  arguments: (string | BipolarArgument)[];
  attacks?: (BipolarRelation | [string, string])[];
  supports?: (BipolarRelation | [string, string])[];
};

export type NormalizedBipolarGraph = {
  ids: string[];
  base: number[];
  attacks: { from: number; to: number; weight: number }[];
  supports: { from: number; to: number; weight: number }[];
  attackers: number[][];
  supporters: number[][];
};

export type GradualSemanticsOptions = {
  epsilon?: number;
  maxIterations?: number;
  /** Damping in (0, 1]; 1 is the plain DF-QuAD update. */
  damping?: number;
};

export type GradualSemanticsResult = {
  strength: Record<string, number>;
  iterations: number;
  converged: boolean;
  maxDelta: number;
  /** True when the last iterations kept oscillating instead of settling. */
  oscillating: boolean;
};

export type DroppedArgumentImpact = {
  argument: string;
  /** L1 change across the remaining arguments. */
  impact: number;
  /** Signed delta per argument: sigma_without - sigma_with. */
  deltas: Record<string, number>;
  maxAffected: string | null;
};

const clamp01 = (value: number): number => Math.min(1, Math.max(0, Number.isFinite(value) ? value : 0));
const round = (value: number, places = 6): number => Math.round(value * 10 ** places) / 10 ** places;

const relationOf = (entry: BipolarRelation | [string, string]): { from: string; to: string; weight: number } | null => {
  if (Array.isArray(entry)) {
    const [from, to] = entry;
    if (!from || !to) return null;
    return { from: String(from), to: String(to), weight: 1 };
  }
  if (!entry || !entry.from || !entry.to) return null;
  const weight = Number(entry.weight);
  return { from: String(entry.from), to: String(entry.to), weight: Number.isFinite(weight) ? Math.max(0, Math.min(1, weight)) : 1 };
};

/** De-duplicate arguments and relations into index form. */
export function normalizeBipolarGraph(input: BipolarGraphInput): NormalizedBipolarGraph {
  const ids: string[] = [];
  const baseById = new Map<string, number>();
  for (const entry of Array.isArray(input?.arguments) ? input.arguments : []) {
    const id = String(typeof entry === 'string' ? entry : entry?.id ?? '').trim();
    if (!id || baseById.has(id)) continue;
    const raw = typeof entry === 'string' ? 1 : Number(entry?.base);
    ids.push(id);
    baseById.set(id, Number.isFinite(raw) ? clamp01(raw) : 1);
  }
  const index = new Map(ids.map((id, position) => [id, position]));
  const build = (relations: (BipolarRelation | [string, string])[] | undefined): { from: number; to: number; weight: number }[] => {
    const seen = new Set<string>();
    const result: { from: number; to: number; weight: number }[] = [];
    for (const entry of Array.isArray(relations) ? relations : []) {
      const relation = relationOf(entry);
      if (!relation) continue;
      const from = index.get(relation.from);
      const to = index.get(relation.to);
      if (from === undefined || to === undefined || from === to) continue;
      const key = `${from}~${to}`;
      if (seen.has(key)) continue;
      seen.add(key);
      result.push({ from, to, weight: relation.weight });
    }
    return result;
  };
  const attacks = build(input?.attacks);
  const supports = build(input?.supports);
  const attackers = ids.map(() => [] as number[]);
  const supporters = ids.map(() => [] as number[]);
  for (const edge of attacks) attackers[edge.to].push(edge.from);
  for (const edge of supports) supporters[edge.to].push(edge.from);
  return { ids, base: ids.map(id => baseById.get(id) ?? 1), attacks, supports, attackers, supporters };
}

/** Aggregated attack and support for one node at a given strength vector. */
export function aggregateInfluences(graph: NormalizedBipolarGraph, index: number, strength: number[]): { attack: number; support: number } {
  let attack = 1;
  for (const source of graph.attackers[index] ?? []) {
    const edge = graph.attacks.find(row => row.from === source && row.to === index);
    const weight = edge?.weight ?? 1;
    attack *= 1 - clamp01(weight * (strength[source] ?? 0));
  }
  let support = 1;
  for (const source of graph.supporters[index] ?? []) {
    const edge = graph.supports.find(row => row.from === source && row.to === index);
    const weight = edge?.weight ?? 1;
    support *= 1 - clamp01(weight * (strength[source] ?? 0));
  }
  return { attack: 1 - attack, support: 1 - support };
}

/** DF-QuAD combination. Bounded in [0, 1] for every input in [0, 1]. */
export function dfQuadCombine(base: number, attack: number, support: number): number {
  const w0 = clamp01(base);
  const att = clamp01(attack);
  const sup = clamp01(support);
  return att >= sup ? w0 * (1 - (att - sup)) : w0 + (1 - w0) * (sup - att);
}

/** One synchronous DF-QuAD update, before damping. */
export function dfQuadStep(graph: NormalizedBipolarGraph, strength: number[]): number[] {
  return graph.ids.map((_, index) => {
    const { attack, support } = aggregateInfluences(graph, index, strength);
    return dfQuadCombine(graph.base[index], attack, support);
  });
}

/** Fixed point of the DF-QuAD equations. */
export function dfQuadSemantics(graph: NormalizedBipolarGraph, options: GradualSemanticsOptions = {}): GradualSemanticsResult {
  const epsilon = Math.max(1e-12, options.epsilon ?? 1e-9);
  const maxIterations = Math.max(1, Math.min(10_000, options.maxIterations ?? 500));
  const damping = Math.min(1, Math.max(0.05, options.damping ?? 1));
  let strength = [...graph.base];
  let iterations = 0;
  let maxDelta = 0;
  let converged = false;
  const trail: number[][] = [];
  for (; iterations < maxIterations; iterations += 1) {
    const next = dfQuadStep(graph, strength);
    maxDelta = 0;
    const damped = next.map((value, index) => {
      const updated = clamp01((1 - damping) * strength[index] + damping * value);
      maxDelta = Math.max(maxDelta, Math.abs(updated - strength[index]));
      return updated;
    });
    strength = damped;
    trail.push([...strength]);
    if (maxDelta < epsilon) { converged = true; iterations += 1; break; }
    // Detect a numeric limit cycle: a repeat of an earlier state means the
    // iteration will never settle.
    if (iterations > 8 && trail.length > 10) {
      const recent = trail[trail.length - 1];
      const old = trail[trail.length - 3];
      if (recent.every((value, index) => Math.abs(value - old[index]) < epsilon)) break;
    }
  }
  const oscillating = !converged && maxDelta >= epsilon;
  return {
    strength: Object.fromEntries(graph.ids.map((id, index) => [id, round(strength[index])])),
    iterations,
    converged,
    maxDelta: round(maxDelta, 8),
    oscillating,
  };
}

/** Subgraph with one argument (and every incident edge) removed. */
export function withoutArgument(graph: NormalizedBipolarGraph, argument: string): NormalizedBipolarGraph {
  const keep = graph.ids.map(id => id !== argument);
  const remap = new Map<number, number>();
  graph.ids.forEach((_, index) => { if (keep[index]) remap.set(index, remap.size); });
  const ids = graph.ids.filter((_, index) => keep[index]);
  const attacks = graph.attacks.filter(edge => remap.has(edge.from) && remap.has(edge.to)).map(edge => ({ from: remap.get(edge.from) as number, to: remap.get(edge.to) as number, weight: edge.weight }));
  const supports = graph.supports.filter(edge => remap.has(edge.from) && remap.has(edge.to)).map(edge => ({ from: remap.get(edge.from) as number, to: remap.get(edge.to) as number, weight: edge.weight }));
  const attackers = ids.map(() => [] as number[]);
  const supporters = ids.map(() => [] as number[]);
  for (const edge of attacks) attackers[edge.to].push(edge.from);
  for (const edge of supports) supporters[edge.to].push(edge.from);
  return { ids, base: ids.map(id => graph.base[graph.ids.indexOf(id)]), attacks, supports, attackers, supporters };
}

/**
 * Leave-one-argument-out sensitivity. Positive delta means the remaining
 * argument got stronger when this one was removed (it was suppressing them);
 * negative means it was supporting them.
 */
export function droppedArgumentImpact(graph: NormalizedBipolarGraph, options: GradualSemanticsOptions = {}): DroppedArgumentImpact[] {
  const full = dfQuadSemantics(graph, options);
  return graph.ids.map(argument => {
    const reduced = withoutArgument(graph, argument);
    const result = dfQuadSemantics(reduced, options);
    const deltas: Record<string, number> = {};
    let impact = 0;
    let maxAffected: string | null = null;
    let worst = 0;
    for (const id of reduced.ids) {
      const delta = round((result.strength[id] ?? 0) - (full.strength[id] ?? 0));
      deltas[id] = delta;
      impact += Math.abs(delta);
      if (Math.abs(delta) > worst) { worst = Math.abs(delta); maxAffected = id; }
    }
    return { argument, impact: round(impact), deltas, maxAffected };
  }).sort((left, right) => right.impact - left.impact || left.argument.localeCompare(right.argument));
}

export type ClashSummary = {
  arguments: number;
  attacks: number;
  supports: number;
  strongest: { argument: string; strength: number }[];
  weakest: { argument: string; strength: number }[];
  contested: string[];
  converged: boolean;
  loadBearing: DroppedArgumentImpact[];
};

/** One call for the arena's clash map. */
export function summarizeClash(graph: NormalizedBipolarGraph, options: GradualSemanticsOptions = {}): ClashSummary {
  const semantics = dfQuadSemantics(graph, options);
  const ranked = graph.ids
    .map(argument => ({ argument, strength: semantics.strength[argument] ?? 0 }))
    .sort((left, right) => right.strength - left.strength || left.argument.localeCompare(right.argument));
  const contested = graph.ids.filter((_, index) => (graph.attackers[index]?.length ?? 0) > 0 && (graph.supporters[index]?.length ?? 0) > 0);
  return {
    arguments: graph.ids.length,
    attacks: graph.attacks.length,
    supports: graph.supports.length,
    strongest: ranked.slice(0, 3),
    weakest: [...ranked].reverse().slice(0, 3),
    contested,
    converged: semantics.converged,
    loadBearing: droppedArgumentImpact(graph, options).slice(0, 3),
  };
}

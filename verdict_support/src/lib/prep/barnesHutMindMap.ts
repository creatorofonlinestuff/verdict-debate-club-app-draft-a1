// Barnes-Hut force-directed layout for the Prep Studio mind map.
//
// Exact O(N log N) approximation of Coulomb repulsion: a quadtree aggregates
// far-away nodes into centre-of-mass cells, and a cell is treated as one body
// when
//
//   cellSize / distance < theta        (theta = 0.6 by default)
//
// Hooke springs pull connected nodes toward their rest length, weak gravity
// keeps the map on screen, and damped velocity integration moves the nodes:
//
//   F_i = k_rep sum_j (r_i - r_j) / |r_i - r_j|^3
//       - k_spring sum_{edges} (|r_i - r_j| - L) unit(r_i - r_j)
//       - k_gravity (r_i - centre)
//   v_i <- (v_i + F_i dt / m) * damping,   r_i <- r_i + v_i dt
//
// The simulation sleeps once total kinetic energy falls below a threshold, so
// a settled graph costs no frames. Everything is deterministic: no randomness,
// stable input order, and prefers-reduced-motion snaps straight to the
// converged equilibrium.

export type PrepNodeKind = 'motion' | 'contention' | 'warrant' | 'evidence' | 'rebuttal' | 'poi' | 'weighing';

export type PrepNode = {
  id: string;
  kind: PrepNodeKind;
  label: string;
  x: number;
  y: number;
  vx: number;
  vy: number;
  pinned?: boolean;
};

export type PrepEdgeKind = 'supports' | 'rebuts' | 'weighs';

export type PrepEdge = {
  id: string;
  from: string;
  to: string;
  kind?: PrepEdgeKind;
};

export type BarnesHutOptions = {
  /** Quadtree opening angle; smaller is more exact. */
  theta?: number;
  /** Coulomb repulsion constant. */
  repulsion?: number;
  /** Hooke rest length in canvas units. */
  springLength?: number;
  /** Hooke spring constant. */
  springStrength?: number;
  /** Centre gravity constant. */
  gravity?: number;
  /** Velocity damping per step, in (0, 1]. */
  damping?: number;
  /** Integration step in abstract seconds. */
  dt?: number;
  /** Hard iteration cap for layout(). */
  maxIterations?: number;
  /** Total kinetic energy below which the layout sleeps. */
  sleepKineticEnergy?: number;
  /** Canvas centre gravity pulls toward. */
  center?: { x: number; y: number };
  /** Global force multiplier; layout() anneals it so the simulation must settle. */
  forceScale?: number;
  /** Snap immediately to the converged equilibrium (accessibility mode). */
  reducedMotion?: boolean;
};

type ResolvedOptions = Required<Omit<BarnesHutOptions, 'center' | 'reducedMotion'>> & { center: { x: number; y: number }; reducedMotion: boolean };

const DEFAULTS: ResolvedOptions = {
  theta: 0.6,
  repulsion: 6000,
  springLength: 90,
  springStrength: 0.05,
  gravity: 0.05,
  damping: 0.9,
  dt: 1 / 60,
  maxIterations: 400,
  sleepKineticEnergy: 1e-4,
  center: { x: 0, y: 0 },
  forceScale: 1,
  reducedMotion: false,
};

const finite = (value: unknown, fallback: number): number => (Number.isFinite(Number(value)) ? Number(value) : fallback);

const resolveOptions = (options: BarnesHutOptions = {}): ResolvedOptions => ({
  theta: Math.min(2, Math.max(0.01, finite(options.theta, DEFAULTS.theta))),
  repulsion: Math.max(0, finite(options.repulsion, DEFAULTS.repulsion)),
  springLength: Math.max(0, finite(options.springLength, DEFAULTS.springLength)),
  springStrength: Math.max(0, finite(options.springStrength, DEFAULTS.springStrength)),
  gravity: Math.max(0, finite(options.gravity, DEFAULTS.gravity)),
  damping: Math.min(1, Math.max(0.01, finite(options.damping, DEFAULTS.damping))),
  dt: Math.min(1, Math.max(1e-4, finite(options.dt, DEFAULTS.dt))),
  maxIterations: Math.max(1, Math.trunc(finite(options.maxIterations, DEFAULTS.maxIterations))),
  sleepKineticEnergy: Math.max(0, finite(options.sleepKineticEnergy, DEFAULTS.sleepKineticEnergy)),
  center: { x: finite(options.center?.x, 0), y: finite(options.center?.y, 0) },
  forceScale: Math.max(0, finite(options.forceScale, 1)),
  reducedMotion: options.reducedMotion === true,
});

/** Sanitise untrusted nodes: finite coordinates, unique ids, clamped velocities. */
export function sanitizePrepNodes(nodes: PrepNode[]): PrepNode[] {
  const seen = new Set<string>();
  const clean: PrepNode[] = [];
  for (const entry of Array.isArray(nodes) ? nodes : []) {
    if (!entry || typeof entry !== 'object') continue;
    const id = String(entry.id ?? '').trim().slice(0, 96);
    if (!id || seen.has(id)) continue;
    seen.add(id);
    clean.push({
      id,
      kind: (['motion', 'contention', 'warrant', 'evidence', 'rebuttal', 'poi', 'weighing'] as const).includes(entry.kind) ? entry.kind : 'contention',
      label: typeof entry.label === 'string' ? entry.label.slice(0, 280) : '',
      x: Math.max(-1e6, Math.min(1e6, finite(entry.x, 0))),
      y: Math.max(-1e6, Math.min(1e6, finite(entry.y, 0))),
      vx: Math.max(-1e4, Math.min(1e4, finite(entry.vx, 0))),
      vy: Math.max(-1e4, Math.min(1e4, finite(entry.vy, 0))),
      pinned: entry.pinned === true,
    });
  }
  return clean;
}

/** Sanitise edges: both endpoints must exist and no self-loops or duplicates. */
export function sanitizePrepEdges(edges: PrepEdge[], nodes: PrepNode[]): PrepEdge[] {
  const known = new Set(nodes.map(node => node.id));
  const seen = new Set<string>();
  const clean: PrepEdge[] = [];
  for (const entry of Array.isArray(edges) ? edges : []) {
    if (!entry || typeof entry !== 'object') continue;
    const from = String(entry.from ?? '').trim();
    const to = String(entry.to ?? '').trim();
    if (!known.has(from) || !known.has(to) || from === to) continue;
    const key = `${from}->${to}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const kind: PrepEdgeKind = entry.kind === 'rebuts' || entry.kind === 'weighs' ? entry.kind : 'supports';
    clean.push({ id: String(entry.id ?? key).slice(0, 96), from, to, kind });
  }
  return clean;
}

export type Quad = {
  x: number;
  y: number;
  size: number;
  mass: number;
  cx: number;
  cy: number;
  body: number;
  children: Array<Quad | null>;
};

const createQuad = (x: number, y: number, size: number): Quad => ({
  x, y, size, mass: 0, cx: 0, cy: 0, body: -1, children: [null, null, null, null],
});

const quadrantOf = (quad: Quad, x: number, y: number): number => {
  const half = quad.size / 2;
  return (x >= quad.x + half ? 1 : 0) + (y >= quad.y + half ? 2 : 0);
};

function insert(quad: Quad, nodes: PrepNode[], index: number, depth = 0): void {
  if (quad.mass === 0 && quad.body === -1 && quad.children.every(child => !child)) {
    quad.body = index;
    quad.mass = 1;
    quad.cx = nodes[index].x;
    quad.cy = nodes[index].y;
    return;
  }
  if (quad.body !== -1) {
    // A leaf holding one body: split it and push that body into its quadrant.
    // The parent keeps its aggregate (mass 1, centroid at the body).
    if (depth >= 32 || quad.size < 1e-6) {
      // Coincident points: aggregate without subdividing forever.
      quad.mass += 1;
      return;
    }
    const existing = quad.body;
    quad.body = -1;
    const half = quad.size / 2;
    const existingQuadrant = quadrantOf(quad, nodes[existing].x, nodes[existing].y);
    if (!quad.children[existingQuadrant]) {
      quad.children[existingQuadrant] = createQuad(
        quad.x + (existingQuadrant & 1 ? half : 0),
        quad.y + (existingQuadrant & 2 ? half : 0),
        half,
      );
    }
    insert(quad.children[existingQuadrant]!, nodes, existing, depth + 1);
  }
  quad.mass += 1;
  quad.cx += (nodes[index].x - quad.cx) / quad.mass;
  quad.cy += (nodes[index].y - quad.cy) / quad.mass;
  if (depth >= 32 || quad.size < 1e-6) return;
  const quadrant = quadrantOf(quad, nodes[index].x, nodes[index].y);
  if (!quad.children[quadrant]) {
    const half = quad.size / 2;
    quad.children[quadrant] = createQuad(
      quad.x + (quadrant & 1 ? half : 0),
      quad.y + (quadrant & 2 ? half : 0),
      half,
    );
  }
  insert(quad.children[quadrant]!, nodes, index, depth + 1);
}

/** Build the quadtree over a node list (exported for structural tests). */
export function buildQuadtree(nodes: PrepNode[]): Quad | null {
  if (!nodes.length) return null;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const node of nodes) {
    minX = Math.min(minX, node.x);
    minY = Math.min(minY, node.y);
    maxX = Math.max(maxX, node.x);
    maxY = Math.max(maxY, node.y);
  }
  const size = Math.max(maxX - minX, maxY - minY, 1) + 1;
  const root = createQuad(minX, minY, size);
  nodes.forEach((_, index) => insert(root, nodes, index));
  return root;
}

type Force = { fx: number; fy: number };

function accumulate(quad: Quad | null, nodes: PrepNode[], index: number, theta: number, repulsion: number, out: Force): void {
  if (!quad || quad.mass === 0) return;
  const node = nodes[index];
  const dx = quad.cx - node.x;
  const dy = quad.cy - node.y;
  const distanceSquared = dx * dx + dy * dy + 1e-9;
  const distance = Math.sqrt(distanceSquared);
  const isLeaf = quad.body !== -1 || quad.children.every(child => !child);
  if (isLeaf && quad.body === index) return;
  if (isLeaf || quad.size / distance < theta) {
    const magnitude = (repulsion * quad.mass) / distanceSquared;
    out.fx -= (dx / distance) * magnitude;
    out.fy -= (dy / distance) * magnitude;
    return;
  }
  for (const child of quad.children) accumulate(child, nodes, index, theta, repulsion, out);
}

/**
 * Barnes-Hut repulsion forces only (springs and gravity off). Compared against
 * directRepulsion in the tests to bound the approximation error.
 */
export function barnesHutRepulsion(nodes: PrepNode[], options: BarnesHutOptions = {}): Force[] {
  const clean = sanitizePrepNodes(nodes);
  const resolved = resolveOptions(options);
  const tree = buildQuadtree(clean);
  const forces = clean.map(() => ({ fx: 0, fy: 0 }));
  if (!tree) return forces;
  clean.forEach((_, index) => accumulate(tree, clean, index, resolved.theta, resolved.repulsion, forces[index]));
  return forces;
}

/** Exact O(N^2) Coulomb repulsion, the reference for the Barnes-Hut error bound. */
export function directRepulsion(nodes: PrepNode[], options: BarnesHutOptions = {}): Force[] {
  const clean = sanitizePrepNodes(nodes);
  const resolved = resolveOptions(options);
  return clean.map((node, index) => {
    const force = { fx: 0, fy: 0 };
    clean.forEach((other, otherIndex) => {
      if (otherIndex === index) return;
      const dx = other.x - node.x;
      const dy = other.y - node.y;
      const distanceSquared = dx * dx + dy * dy + 1e-9;
      const distance = Math.sqrt(distanceSquared);
      const magnitude = resolved.repulsion / distanceSquared;
      force.fx -= (dx / distance) * magnitude;
      force.fy -= (dy / distance) * magnitude;
    });
    return force;
  });
}

/** One damped velocity-integration step. Pure: returns new node objects. */
export function stepBarnesHut(nodes: PrepNode[], edges: PrepEdge[], options: BarnesHutOptions = {}): PrepNode[] {
  const resolved = resolveOptions(options);
  const clean = sanitizePrepNodes(nodes);
  const links = sanitizePrepEdges(edges, clean);
  const index = new Map(clean.map((node, position) => [node.id, position]));
  const forces = clean.map(() => ({ fx: 0, fy: 0 }));

  const tree = buildQuadtree(clean);
  if (tree) clean.forEach((_, position) => accumulate(tree, clean, position, resolved.theta, resolved.repulsion, forces[position]));

  for (const edge of links) {
    const from = index.get(edge.from)!;
    const to = index.get(edge.to)!;
    const dx = clean[to].x - clean[from].x;
    const dy = clean[to].y - clean[from].y;
    const distance = Math.sqrt(dx * dx + dy * dy) || 1e-9;
    const stretch = distance - resolved.springLength;
    const magnitude = resolved.springStrength * stretch;
    const ux = dx / distance;
    const uy = dy / distance;
    forces[from].fx += magnitude * ux;
    forces[from].fy += magnitude * uy;
    forces[to].fx -= magnitude * ux;
    forces[to].fy -= magnitude * uy;
  }

  for (let position = 0; position < clean.length; position += 1) {
    const node = clean[position];
    if (node.pinned) {
      clean[position] = { ...node, vx: 0, vy: 0, x: node.x, y: node.y };
      continue;
    }
    const gravityX = -resolved.gravity * (node.x - resolved.center.x);
    const gravityY = -resolved.gravity * (node.y - resolved.center.y);
    const vx = (node.vx + (forces[position].fx + gravityX) * resolved.forceScale * resolved.dt) * resolved.damping;
    const vy = (node.vy + (forces[position].fy + gravityY) * resolved.forceScale * resolved.dt) * resolved.damping;
    const boundedX = Math.max(-50, Math.min(50, vx));
    const boundedY = Math.max(-50, Math.min(50, vy));
    clean[position] = {
      ...node,
      vx: boundedX,
      vy: boundedY,
      x: Math.max(-1e6, Math.min(1e6, node.x + boundedX * resolved.dt)),
      y: Math.max(-1e6, Math.min(1e6, node.y + boundedY * resolved.dt)),
    };
  }
  return clean;
}

/** Total kinetic energy, the sleep signal. */
export function kineticEnergy(nodes: PrepNode[]): number {
  let energy = 0;
  for (const node of Array.isArray(nodes) ? nodes : []) energy += 0.5 * (finite(node?.vx, 0) ** 2 + finite(node?.vy, 0) ** 2);
  return energy;
}

export type BarnesHutResult = {
  nodes: PrepNode[];
  iterations: number;
  kineticEnergy: number;
  asleep: boolean;
};

/**
 * Run the simulation to (near) equilibrium. With `reducedMotion` the whole
 * settling happens synchronously and the caller renders the final layout once,
 * so there is never an animation frame.
 */
export function layoutBarnesHut(nodes: PrepNode[], edges: PrepEdge[], options: BarnesHutOptions = {}): BarnesHutResult {
  const resolved = resolveOptions(options);
  let current = sanitizePrepNodes(nodes);
  let iterations = 0;
  const maxIterations = resolved.reducedMotion ? Math.max(resolved.maxIterations, 1200) : resolved.maxIterations;
  for (; iterations < maxIterations; iterations += 1) {
    // Deterministic annealing: forces fade to zero by 75% of the run, then
    // damping alone drains the remaining velocity - the simulation cannot
    // orbit forever.
    const cooling = Math.max(0, 1 - iterations / (0.75 * maxIterations));
    current = stepBarnesHut(current, edges, { ...resolved, forceScale: resolved.forceScale * cooling });
    if (kineticEnergy(current) < resolved.sleepKineticEnergy) { iterations += 1; break; }
  }
  const energy = kineticEnergy(current);
  return { nodes: current, iterations, kineticEnergy: energy, asleep: energy < resolved.sleepKineticEnergy };
}

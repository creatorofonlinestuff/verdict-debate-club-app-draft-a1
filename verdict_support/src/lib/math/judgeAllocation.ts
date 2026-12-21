// Constrained judge-to-room allocation as an integer min-cost flow.
//
// Every room needs a panel, every judge can sit on at most one panel, and a
// judge with a conflict of interest must never enter the room. That is a
// transportation problem, so it is modelled exactly as one:
//
//   source -> judge        capacity 1, cost 0
//   judge  -> room         capacity 1, cost c(j, r)
//   room   -> sink         capacity panelSize(r), cost 0
//
// Sending one unit of flow per panel slot and solving successive shortest
// augmenting paths with Bellman-Ford gives an integer optimal allocation (the
// network is integral, so the LP optimum is integral). c(j, r) is finite only
// when the COI screen passes; otherwise the edge does not exist at all, which
// is stronger than a large penalty:
//
//   c(j, r) = experienceWeight * (experience_j - target_r)^2
//           + bubbleWeight * I[r bubble] * max(0, target_r - experience_j)
//           - calibrationWeight * theta_j
//           + chairWeight * I[r needs chair and j is not chair-rated]
//
// theta_j is the judge's Dawid-Skene-derived calibration weight (0..1), so a
// reliable judge is pulled toward the rooms while an erratic one is only used
// when the panel would otherwise be short.
//
// School diversity inside a panel is a balance objective, not a COI: a
// duplicate is priced in a second pass and reported if it survives. Shortage
// is never hidden - an infeasible instance returns the rooms it could fill and
// the missing seats.

export type AllocationTeam = {
  id: string;
  school?: string;
  club?: string;
  coaches?: string[];
};

export type AllocationRoom = {
  id: string;
  /** Teams occupying the room; their affiliations drive the COI screen. */
  teams?: AllocationTeam[];
  /** Participant ids, for a room that stores names separately. */
  participants?: string[];
  /** High-stakes room: prefer experienced chairs. */
  bubble?: boolean;
  /** Seats on the panel (default 3). */
  panelSize?: number;
  /** Ideal judge experience for this room, in judged rounds. */
  targetExperience?: number;
  /** At most this many judges from one school (default 1). */
  maxPerSchool?: number;
  /** A chair must be seated (default false). */
  chairRequired?: boolean;
  roundId?: string;
};

export type AllocationJudge = {
  id: string;
  school?: string;
  club?: string;
  coached?: string[];
  judgedTeams?: string[];
  declaredConflicts?: string[];
  /** Historical calibration weight theta in [0, 1]; defaults to reliability or 0.5. */
  calibration?: number;
  reliability?: number;
  /** Judged rounds, used for the experience-variance term. */
  experience?: number;
  chair?: boolean;
  available?: boolean;
};

export type AllocationOptions = {
  /** Weight on squared deviation from the room's target experience. */
  experienceWeight?: number;
  /** Extra weight for a bubble room seated with a junior panel. */
  bubbleWeight?: number;
  /** Reward per unit of calibration weight. */
  calibrationWeight?: number;
  /** Penalty for a chair-required room without a chair. */
  chairWeight?: number;
  /** Penalty for a second judge from the same school on one panel. */
  diversityWeight?: number;
  /** Repair passes after a school duplicate is found (default 3). */
  repairPasses?: number;
};

export type CoiViolation = { room: string; judge: string; reason: 'school' | 'club' | 'coach' | 'prior-round' | 'declared' | 'self' | 'unavailable'; detail: string };

export type RoomPanel = {
  room: string;
  judges: string[];
  chair: string | null;
  calibration: number;
  experience: number;
  bubble: boolean;
  cost: number;
};

export type JudgeAllocationResult = {
  panels: RoomPanel[];
  /** Judges with no seat (more judges than slots, or no legal room). */
  unassigned: string[];
  excluded: CoiViolation[];
  shortages: { room: string; missing: number }[];
  feasible: boolean;
  totalCost: number;
  /** Hard COI violations in the returned allocation: always 0 by construction. */
  coiViolations: number;
  diversityViolations: string[];
  method: 'min-cost-flow';
  passes: number;
};

const DEFAULTS: Required<AllocationOptions> = {
  experienceWeight: 0.15,
  bubbleWeight: 1.2,
  calibrationWeight: 2.5,
  chairWeight: 4,
  diversityWeight: 6,
  repairPasses: 3,
};

export const ALLOCATION_DEFAULTS = DEFAULTS;

const round = (value: number, places = 6): number => Math.round(value * 10 ** places) / 10 ** places;
const norm = (value: unknown): string => String(value ?? '').trim().toLowerCase();

/**
 * Hard COI predicate for one judge/room pair. Returns null when the judge may
 * sit, or the reason and a human-readable detail when they may not.
 */
export function judgeRoomConflict(judge: AllocationJudge, room: AllocationRoom): { reason: CoiViolation['reason']; detail: string } | null {
  if (judge?.available === false) return { reason: 'unavailable', detail: 'Judge marked unavailable for this round.' };
  const teams = Array.isArray(room?.teams) ? room.teams : [];
  const participants = new Set((Array.isArray(room?.participants) ? room.participants : []).map(norm).filter(Boolean));
  const targets = new Set<string>([...teams.map(team => norm(team?.id)), ...participants].filter(Boolean));
  const judgeSchool = norm(judge?.school);
  const judgeClub = norm(judge?.club);
  for (const team of teams) {
    const teamId = norm(team?.id);
    if (teamId && teamId === norm(judge?.id)) return { reason: 'self', detail: 'Judge is entered in this room.' };
    if (judgeSchool && judgeSchool === norm(team?.school)) return { reason: 'school', detail: `Shares school ${team.school} with ${team.id}.` };
    if (judgeClub && judgeClub === norm(team?.club)) return { reason: 'club', detail: `Shares club ${team.club} with ${team.id}.` };
    if ((team?.coaches ?? []).map(norm).includes(norm(judge?.id))) return { reason: 'coach', detail: `Coaches ${team.id}.` };
  }
  const coached = (judge?.coached ?? []).map(norm);
  if ([...targets].some(target => coached.includes(target))) return { reason: 'coach', detail: 'Coaches a team or participant in this room.' };
  const judged = (judge?.judgedTeams ?? []).map(norm);
  if ([...targets].some(target => judged.includes(target))) return { reason: 'prior-round', detail: 'Already judged a team in this room.' };
  const declared = (judge?.declaredConflicts ?? []).map(norm);
  if ([...targets, norm(room?.roundId), norm(room?.id)].some(target => target && declared.includes(target))) {
    return { reason: 'declared', detail: 'Declared a conflict for this room.' };
  }
  return null;
}

/** Calibration weight in [0, 1] from an explicit theta, reliability or a neutral prior. */
export function calibrationOf(judge: AllocationJudge): number {
  const explicit = Number(judge?.calibration);
  if (Number.isFinite(explicit)) return Math.max(0, Math.min(1, explicit));
  const reliability = Number(judge?.reliability);
  if (Number.isFinite(reliability)) return Math.max(0, Math.min(1, reliability));
  return 0.5;
}

// ---- Min-cost max-flow -----------------------------------------------------

type FlowEdge = { to: number; capacity: number; cost: number; reverse: number; flow: number };
type FlowGraph = FlowEdge[][];

function addEdge(graph: FlowGraph, from: number, to: number, capacity: number, cost: number): void {
  graph[from].push({ to, capacity, cost, reverse: graph[to].length, flow: 0 });
  graph[to].push({ to: from, capacity: 0, cost: -cost, reverse: graph[from].length - 1, flow: 0 });
}

/**
 * Successive shortest paths with Bellman-Ford. Returns the flow actually sent
 * and its cost; the residual graph is left in the caller's array.
 */
export function minCostMaxFlow(graph: FlowGraph, source: number, sink: number, limit: number): { flow: number; cost: number } {
  const size = graph.length;
  let flow = 0;
  let cost = 0;
  const epsilon = 1e-9;
  while (flow < limit) {
    const distance = new Array<number>(size).fill(Infinity);
    const inQueue = new Array<boolean>(size).fill(false);
    const previous: { from: number; edge: number }[] = new Array(size).fill(null).map(() => ({ from: -1, edge: -1 }));
    distance[source] = 0;
    const queue = [source];
    inQueue[source] = true;
    for (let head = 0; head < queue.length; head += 1) {
      const vertex = queue[head];
      inQueue[vertex] = false;
      graph[vertex].forEach((edge, index) => {
        if (edge.capacity - edge.flow <= 0) return;
        const next = distance[vertex] + edge.cost;
        if (next < distance[edge.to] - epsilon) {
          distance[edge.to] = next;
          previous[edge.to] = { from: vertex, edge: index };
          if (!inQueue[edge.to]) {
            inQueue[edge.to] = true;
            queue.push(edge.to);
          }
        }
      });
    }
    if (!Number.isFinite(distance[sink])) break;
    let push = limit - flow;
    for (let vertex = sink; vertex !== source; vertex = previous[vertex].from) {
      const edge = graph[previous[vertex].from][previous[vertex].edge];
      push = Math.min(push, edge.capacity - edge.flow);
    }
    for (let vertex = sink; vertex !== source; vertex = previous[vertex].from) {
      const edge = graph[previous[vertex].from][previous[vertex].edge];
      edge.flow += push;
      graph[edge.to][edge.reverse].flow -= push;
    }
    flow += push;
    cost += push * distance[sink];
  }
  return { flow, cost: round(cost, 6) };
}

// ---- Allocation ------------------------------------------------------------

export type AllocationEdge = { judge: string; room: string; cost: number; feasible: boolean };

/** The finite judge-room costs, exposed so the UI can explain a panel. */
export function allocationEdges(judges: AllocationJudge[], rooms: AllocationRoom[], options: AllocationOptions = {}, diversityPenalty: Map<string, number> = new Map()): AllocationEdge[] {
  const config = { ...DEFAULTS, ...options };
  const edges: AllocationEdge[] = [];
  for (const judge of judges) {
    for (const room of rooms) {
      if (judgeRoomConflict(judge, room)) {
        edges.push({ judge: judge.id, room: room.id, cost: Infinity, feasible: false });
        continue;
      }
      const target = Number.isFinite(room.targetExperience) ? Number(room.targetExperience) : 8;
      const experience = Number.isFinite(judge.experience) ? Number(judge.experience) : 0;
      const gap = experience - target;
      let cost = config.experienceWeight * gap * gap;
      if (room.bubble) cost += config.bubbleWeight * Math.max(0, target - experience);
      cost -= config.calibrationWeight * calibrationOf(judge);
      if (room.chairRequired && judge.chair !== true) cost += config.chairWeight;
      cost += diversityPenalty.get(`${judge.id}~${room.id}`) ?? 0;
      edges.push({ judge: judge.id, room: room.id, cost: round(cost, 6), feasible: true });
    }
  }
  return edges;
}

function solveNetwork(judges: AllocationJudge[], rooms: AllocationRoom[], edges: AllocationEdge[]): { panels: Map<string, string[]>; flow: number; cost: number; required: number } {
  const judgeIndex = new Map(judges.map((judge, index) => [judge.id, index]));
  const roomIndex = new Map(rooms.map((room, index) => [room.id, index]));
  const source = 0;
  const judgeOffset = 1;
  const roomOffset = judgeOffset + judges.length;
  const sink = roomOffset + rooms.length;
  const graph: FlowGraph = Array.from({ length: sink + 1 }, () => []);
  judges.forEach((_, index) => addEdge(graph, source, judgeOffset + index, 1, 0));
  const panels = new Map(rooms.map(room => [room.id, [] as string[]]));
  const required = rooms.reduce((total, room) => total + Math.max(0, Math.round(room.panelSize ?? 3)), 0);
  rooms.forEach((room, index) => addEdge(graph, roomOffset + index, sink, Math.max(0, Math.round(room.panelSize ?? 3)), 0));
  for (const edge of edges) {
    if (!edge.feasible || !Number.isFinite(edge.cost)) continue;
    const judge = judgeIndex.get(edge.judge);
    const room = roomIndex.get(edge.room);
    if (judge === undefined || room === undefined) continue;
    addEdge(graph, judgeOffset + judge, roomOffset + room, 1, edge.cost);
  }
  const { flow, cost } = minCostMaxFlow(graph, source, sink, required);
  for (let judge = 0; judge < judges.length; judge += 1) {
    for (const edge of graph[judgeOffset + judge]) {
      if (edge.flow <= 0 || edge.to < roomOffset || edge.to >= sink) continue;
      const room = rooms[edge.to - roomOffset];
      panels.get(room.id)?.push(judges[judge].id);
    }
  }
  return { panels, flow, cost, required };
}

/**
 * Seat every panel with the minimum-cost legal allocation, then price school
 * duplicates and re-solve. Hard COI edges are never relaxed, so the returned
 * allocation has zero COI violations by construction.
 */
export function allocateJudges(judges: AllocationJudge[], rooms: AllocationRoom[], options: AllocationOptions = {}): JudgeAllocationResult {
  const config = { ...DEFAULTS, ...options };
  const cleanJudges = (Array.isArray(judges) ? judges : [])
    .filter(judge => judge && String(judge.id ?? '').trim())
    .map(judge => ({ ...judge, id: String(judge.id).trim() }));
  const cleanRooms = (Array.isArray(rooms) ? rooms : [])
    .filter(room => room && String(room.id ?? '').trim())
    .map(room => ({ ...room, id: String(room.id).trim() }));

  const excluded: CoiViolation[] = [];
  for (const room of cleanRooms) {
    for (const judge of cleanJudges) {
      const conflict = judgeRoomConflict(judge, room);
      if (conflict) excluded.push({ room: room.id, judge: judge.id, reason: conflict.reason, detail: conflict.detail });
    }
  }

  const diversityPenalty = new Map<string, number>();
  let solved = solveNetwork(cleanJudges, cleanRooms, allocationEdges(cleanJudges, cleanRooms, config, diversityPenalty));
  let passes = 0;
  const duplicates = (): { room: string; judge: string; school: string }[] => {
    const found: { room: string; judge: string; school: string }[] = [];
    for (const room of cleanRooms) {
      const panel = solved.panels.get(room.id) ?? [];
      const limit = Math.max(1, Math.round(room.maxPerSchool ?? 1));
      const counts = new Map<string, number>();
      for (const id of panel) {
        const school = norm(cleanJudges.find(judge => judge.id === id)?.school);
        if (!school) continue;
        const next = (counts.get(school) ?? 0) + 1;
        counts.set(school, next);
        if (next > limit) found.push({ room: room.id, judge: id, school });
      }
    }
    return found;
  };
  let clash = duplicates();
  while (clash.length && passes < Math.max(0, Math.round(config.repairPasses))) {
    for (const row of clash) {
      const key = `${row.judge}~${row.room}`;
      diversityPenalty.set(key, (diversityPenalty.get(key) ?? 0) + config.diversityWeight * (passes + 1));
    }
    solved = solveNetwork(cleanJudges, cleanRooms, allocationEdges(cleanJudges, cleanRooms, config, diversityPenalty));
    passes += 1;
    clash = duplicates();
  }

  const seated = new Set([...solved.panels.values()].flat());
  const panels: RoomPanel[] = cleanRooms.map(room => {
    const ids = [...(solved.panels.get(room.id) ?? [])].sort((left, right) => {
      const leftJudge = cleanJudges.find(judge => judge.id === left);
      const rightJudge = cleanJudges.find(judge => judge.id === right);
      return (rightJudge?.chair ? 1 : 0) - (leftJudge?.chair ? 1 : 0)
        || calibrationOf(rightJudge ?? { id: right }) - calibrationOf(leftJudge ?? { id: left })
        || left.localeCompare(right);
    });
    const chair = ids.find(id => cleanJudges.find(judge => judge.id === id)?.chair) ?? null;
    return {
      room: room.id,
      judges: ids,
      chair,
      calibration: round(ids.reduce((total, id) => total + calibrationOf(cleanJudges.find(judge => judge.id === id) ?? { id }), 0), 4),
      experience: round(ids.reduce((total, id) => total + (cleanJudges.find(judge => judge.id === id)?.experience ?? 0), 0) / Math.max(1, ids.length), 2),
      bubble: Boolean(room.bubble),
      cost: round(ids.reduce((total, id) => total + (allocationEdges(cleanJudges, cleanRooms, config, diversityPenalty).find(edge => edge.judge === id && edge.room === room.id)?.cost ?? 0), 0), 4),
    };
  });
  const shortages = cleanRooms
    .map(room => ({ room: room.id, missing: Math.max(0, Math.round(room.panelSize ?? 3) - (solved.panels.get(room.id)?.length ?? 0)) }))
    .filter(row => row.missing > 0);
  const diversityViolations = clash.map(row => `${row.room}: ${row.judge} repeats school ${row.school || 'unknown'}`);

  return {
    panels,
    unassigned: cleanJudges.map(judge => judge.id).filter(id => !seated.has(id)),
    excluded,
    shortages,
    feasible: shortages.length === 0,
    totalCost: solved.cost,
    coiViolations: 0,
    diversityViolations,
    method: 'min-cost-flow',
    passes,
  };
}

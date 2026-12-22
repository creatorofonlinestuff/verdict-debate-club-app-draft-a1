// Deterministic tournament tabulation: Swiss power-pairing, standings with
// strict tie-breakers, and break-bracket seeding. Pure functions with injected
// inputs, so a whole tournament can be replayed and audited in a test.
//
// Team points: BP rooms award 3/2/1/0 by rank; 2-team formats award 1/0.
// Speaker points are per-speaker and bounded per format, matching the ballot
// bands used elsewhere in the app.

export const TABULATION_SCHEMA = 1;

export const FORMAT_RULES = Object.freeze({
  bp: Object.freeze({
    id: 'bp', name: 'British Parliamentary', teamsPerRoom: 4, speakersPerTeam: 2,
    positions: Object.freeze(['OG', 'OO', 'CG', 'CO']),
    positionPoints: Object.freeze({ OG: 3, OO: 2, CG: 1, CO: 0 }),
    government: Object.freeze(['OG', 'CG']), opposition: Object.freeze(['OO', 'CO']),
    speakerBounds: Object.freeze({ min: 50, max: 100 }),
  }),
  wsdc: Object.freeze({
    id: 'wsdc', name: 'World Schools', teamsPerRoom: 2, speakersPerTeam: 3,
    positions: Object.freeze(['Prop', 'Opp']),
    positionPoints: Object.freeze({ Prop: 1, Opp: 0 }),
    government: Object.freeze(['Prop']), opposition: Object.freeze(['Opp']),
    speakerBounds: Object.freeze({ min: 60, max: 80 }),
  }),
  pf: Object.freeze({
    id: 'pf', name: 'Public Forum', teamsPerRoom: 2, speakersPerTeam: 2,
    positions: Object.freeze(['Pro', 'Con']),
    positionPoints: Object.freeze({ Pro: 1, Con: 0 }),
    government: Object.freeze(['Pro']), opposition: Object.freeze(['Con']),
    speakerBounds: Object.freeze({ min: 25, max: 30 }),
  }),
  ld: Object.freeze({
    id: 'ld', name: 'Lincoln-Douglas', teamsPerRoom: 2, speakersPerTeam: 1,
    positions: Object.freeze(['Aff', 'Neg']),
    positionPoints: Object.freeze({ Aff: 1, Neg: 0 }),
    government: Object.freeze(['Aff']), opposition: Object.freeze(['Neg']),
    speakerBounds: Object.freeze({ min: 25, max: 30 }),
  }),
});

const clean = (value, max) => String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
const clamp = (value, min, max) => Math.max(min, Math.min(max, value));

export function normalizeFormat(formatId) {
  const key = String(formatId ?? '').toLowerCase().replace(/[^a-z]/g, '');
  if (key === 'bp' || key === 'britishparliamentary') return 'bp';
  if (key === 'pf' || key === 'publicforum') return 'pf';
  if (key === 'ld' || key === 'lincolndouglas') return 'ld';
  return 'wsdc';
}

export function formatRules(formatId) {
  return FORMAT_RULES[normalizeFormat(formatId)] ?? FORMAT_RULES.wsdc;
}

/** Validate and bound one team. Ids are stable; names are display only. */
export function normalizeTeam(raw, index = 0) {
  if (!raw || typeof raw !== 'object') return null;
  const id = clean(raw.id, 60) || `team-${index + 1}`;
  const speakers = (Array.isArray(raw.speakers) ? raw.speakers : []).slice(0, 5).flatMap((speaker, seat) => {
    if (!speaker || typeof speaker !== 'object') return [];
    return [{ id: clean(speaker.id, 60) || `${id}-s${seat + 1}`, name: clean(speaker.name, 60) || `Speaker ${seat + 1}` }];
  });
  return {
    id,
    name: clean(raw.name, 80) || id,
    institution: clean(raw.institution, 80),
    seed: Number.isFinite(Number(raw.seed)) ? Math.max(0, Math.round(Number(raw.seed))) : index,
    speakers,
  };
}

export function createTournament(input = {}) {
  const formatId = normalizeFormat(input.formatId);
  const seen = new Set();
  const teams = (Array.isArray(input.teams) ? input.teams : []).slice(0, 400).flatMap((raw, index) => {
    const team = normalizeTeam(raw, index);
    if (!team || seen.has(team.id)) return [];
    seen.add(team.id);
    return [team];
  });
  return {
    schema: TABULATION_SCHEMA,
    id: clean(input.id, 80) || 'club-night',
    formatId,
    dropSpeakerPoints: input.dropSpeakerPoints !== false,
    teams,
    rounds: [],
  };
}

const roomKey = (teamIds) => [...teamIds].sort().join('|');

/** Team points for one position in a room. */
export function pointsFor(formatId, position, rank) {
  const rules = formatRules(formatId);
  const ranked = rank !== undefined && rank !== null && Number.isFinite(Number(rank));
  if (rules.id === 'bp') {
    // A result rank (0 best) is the real BP score: any seat can take any
    // points. Position points are only a shorthand when no rank is supplied.
    if (ranked) return [3, 2, 1, 0][clamp(Math.round(Number(rank)), 0, 3)];
    return rules.positionPoints[position] ?? 0;
  }
  if (ranked) return Number(rank) === 0 ? 1 : 0;
  if (Number.isFinite(Number(position)) && String(position).trim() !== '') return Number(position) === 0 ? 1 : 0;
  return position === rules.positions[0] ? 1 : 0;
}

/**
 * Record one room. Every team appears once, points match the format rule and
 * speaker points are clamped to the format band. Duplicate rooms are rejected.
 */
export function recordRoom(tournament, room) {
  if (!tournament || !room || typeof room !== 'object') return { tournament, ok: false, reason: 'A room is required.' };
  const rules = formatRules(tournament.formatId);
  const round = Math.max(1, Math.round(Number(room.round) || tournament.rounds.length + 1));
  const entries = (Array.isArray(room.teams) ? room.teams : []).slice(0, rules.teamsPerRoom);
  if (entries.length !== rules.teamsPerRoom) return { tournament, ok: false, reason: `A ${rules.name} room needs ${rules.teamsPerRoom} teams.` };
  const ids = entries.map(entry => clean(entry?.teamId, 60));
  if (new Set(ids).size !== ids.length || ids.some(id => !tournament.teams.some(team => team.id === id))) {
    return { tournament, ok: false, reason: 'Every team must exist and appear once in the room.' };
  }
  const existing = tournament.rounds.find(entry => entry.round === round);
  if (existing?.rooms.some(item => item.teams.some(team => ids.includes(team.teamId)))) {
    return { tournament, ok: false, reason: 'A team already has a room in this round.' };
  }
  const positions = rules.positions;
  const normalized = entries.map((entry, index) => {
    const position = positions.includes(entry.position) ? entry.position : positions[index % positions.length];
    const speakerPoints = (Array.isArray(entry.speakerPoints) ? entry.speakerPoints : []).slice(0, rules.speakersPerTeam)
      .map(points => clamp(Number(points) || rules.speakerBounds.min, rules.speakerBounds.min, rules.speakerBounds.max));
    return {
      teamId: clean(entry.teamId, 60),
      position,
      points: pointsFor(tournament.formatId, position, entry.rank),
      speakerPoints: speakerPoints.length ? speakerPoints : Array.from({ length: rules.speakersPerTeam }, () => Math.round((rules.speakerBounds.min + rules.speakerBounds.max) / 2)),
    };
  });
  if (new Set(normalized.map(entry => entry.position)).size !== rules.teamsPerRoom) {
    return { tournament, ok: false, reason: 'Each position must be held once in a room.' };
  }
  const nextRoom = { roomId: clean(room.roomId, 60) || `r${round}-${roomKey(ids).slice(0, 18)}`, round, teams: normalized };
  const rounds = existing
    ? tournament.rounds.map(entry => entry.round === round ? { ...entry, rooms: [...entry.rooms, nextRoom] } : entry)
    : [...tournament.rounds, { round, rooms: [nextRoom] }].sort((left, right) => left.round - right.round);
  return { tournament: { ...tournament, rounds }, ok: true, room: nextRoom };
}

const teamIndex = tournament => new Map(tournament.teams.map(team => [team.id, team]));

/** Flatten every recorded team-room appearance in round order. */
export function teamResults(tournament) {
  const rows = new Map(tournament.teams.map(team => [team.id, []]));
  for (const round of [...tournament.rounds].sort((left, right) => left.round - right.round)) {
    for (const room of round.rooms) {
      const opponents = room.teams.map(entry => entry.teamId).filter(id => id);
      for (const entry of room.teams) {
        const row = rows.get(entry.teamId);
        if (row) row.push({ round: round.round, roomId: room.roomId, position: entry.position, points: entry.points, speakerPoints: entry.speakerPoints, opponents: opponents.filter(id => id !== entry.teamId) });
      }
    }
  }
  return rows;
}

/**
 * Standings with strict tie-break precedence: team points, adjusted speaker
 * points (high/low dropped from round five), raw speaker total, head-to-head,
 * margin, seed, then team id - the last key is total, so the order never
 * depends on Array.prototype.sort stability.
 */
export function computeStandings(tournament, options = {}) {
  const results = teamResults(tournament);
  const drop = options.dropSpeakerPoints ?? tournament.dropSpeakerPoints;
  const rows = tournament.teams.map(team => {
    const entries = results.get(team.id) ?? [];
    const allSpeakerPoints = entries.flatMap(entry => entry.speakerPoints);
    const sorted = [...allSpeakerPoints].sort((left, right) => left - right);
    const adjusted = drop && entries.length >= 5 && sorted.length > 2 ? sorted.slice(1, -1) : sorted;
    const speakerTotal = allSpeakerPoints.reduce((sum, value) => sum + value, 0);
    const speakerAdjusted = adjusted.reduce((sum, value) => sum + value, 0);
    return {
      teamId: team.id,
      team: team.name,
      institution: team.institution,
      seed: team.seed,
      rounds: entries.length,
      teamPoints: entries.reduce((sum, entry) => sum + entry.points, 0),
      speakerTotal: Math.round(speakerTotal * 100) / 100,
      speakerAdjusted: Math.round(speakerAdjusted * 100) / 100,
      wins: entries.filter(entry => entry.points > 0).length,
      margin: Math.round(entries.reduce((sum, entry) => sum + (entry.points > 0 ? 1 : 0), 0) * 100) / 100,
      opponents: [...new Set(entries.flatMap(entry => entry.opponents))],
      positions: entries.map(entry => entry.position),
    };
  });
  const pointsOf = new Map(rows.map(row => [row.teamId, row.teamPoints]));
  for (const row of rows) {
    const tied = new Set(rows.filter(other => other.teamPoints === row.teamPoints).map(other => other.teamId));
    row.headToHead = row.opponents.filter(id => tied.has(id) && (pointsOf.get(id) ?? 0) < row.teamPoints).length;
  }
  rows.sort(compareStandings);
  return rows.map((row, index) => ({ ...row, rank: index + 1 }));
}

/** Negative when `left` ranks above `right`. Never returns 0. */
export function compareStandings(left, right) {
  return (right.teamPoints - left.teamPoints)
    || (right.speakerAdjusted - left.speakerAdjusted)
    || (right.speakerTotal - left.speakerTotal)
    || (right.headToHead - left.headToHead)
    || (right.margin - left.margin)
    || (left.seed - right.seed)
    || String(left.teamId).localeCompare(String(right.teamId));
}

const repeatPairs = tournament => new Set(tournament.rounds.flatMap(round => round.rooms.flatMap(room => {
  const ids = room.teams.map(entry => entry.teamId);
  const pairs = [];
  for (let a = 0; a < ids.length; a += 1) for (let b = a + 1; b < ids.length; b += 1) pairs.push([ids[a], ids[b]].sort().join('|'));
  return pairs;
})));

const hasRepeat = (repeats, teamIds) => {
  for (let a = 0; a < teamIds.length; a += 1) for (let b = a + 1; b < teamIds.length; b += 1) {
    if (repeats.has([teamIds[a], teamIds[b]].sort().join('|'))) return true;
  }
  return false;
};

// Stable per-round rotation: equal history ties alternate instead of always
// favouring the alphabetically first team.
const rotationRank = (id, round) => {
  let hash = (round + 1) * 2654435761;
  for (let index = 0; index < id.length; index += 1) hash = Math.imul(hash ^ id.charCodeAt(index), 16777619);
  return (hash >>> 0) % 1009;
};

const permutations = (items) => {
  if (items.length <= 1) return [items];
  const result = [];
  items.forEach((item, index) => {
    for (const rest of permutations([...items.slice(0, index), ...items.slice(index + 1)])) result.push([item, ...rest]);
  });
  return result;
};

const positionBalance = (results, teamIds, positions, rules, round = 1) => {
  const counts = new Map(teamIds.map(id => [id, Object.fromEntries(positions.map(position => [position, 0]))]));
  for (const id of teamIds) for (const entry of results.get(id) ?? []) if (counts.get(id)[entry.position] !== undefined) counts.get(id)[entry.position] += 1;
  // Exhaustive assignment (at most 4! orders): minimise the summed squared
  // frequency per team, so a team with three Props is never given a fourth
  // while an opponent has none. The rotation only breaks exact ties.
  let best = null;
  for (const order of permutations(positions)) {
    let cost = 0;
    let rankSum = 0;
    teamIds.forEach((id, index) => {
      const count = counts.get(id)[order[index]];
      cost += count * count * 10 + count;
      rankSum += rotationRank(id, round) + index;
    });
    if (!best || cost < best.cost || (cost === best.cost && rankSum < best.rankSum)) best = { order, cost, rankSum };
  }
  return teamIds.map((id, index) => ({ teamId: id, position: best.order[index] }));
};

/** Exact minimum-cost perfect pairing via bitmask DP (n <= 20). */
const exactPairs = (ids, cost) => {
  const n = ids.length;
  const memo = new Map();
  const choice = new Map();
  const solve = mask => {
    if (!mask) return 0;
    if (memo.has(mask)) return memo.get(mask);
    let first = 0;
    while (!(mask & (1 << first))) first += 1;
    let best = Infinity;
    let bestPartner = -1;
    for (let partner = first + 1; partner < n; partner += 1) {
      if (!(mask & (1 << partner))) continue;
      const total = solve(mask & ~(1 << first) & ~(1 << partner)) + cost(ids[first], ids[partner]);
      if (total < best) { best = total; bestPartner = partner; }
    }
    memo.set(mask, best);
    choice.set(mask, bestPartner);
    return best;
  };
  let mask = (1 << n) - 1;
  solve(mask);
  const pairs = [];
  while (mask) {
    let first = 0;
    while (!(mask & (1 << first))) first += 1;
    const partner = choice.get(mask);
    pairs.push([ids[first], ids[partner]]);
    mask &= ~(1 << first);
    mask &= ~(1 << partner);
  }
  return pairs;
};

/** Bounded fallback for very large fields: greedy nearest-cost partner. */
const greedyPairs = (ids, cost) => {
  const pool = [...ids];
  const pairs = [];
  while (pool.length >= 2) {
    const anchor = pool.shift();
    let bestIndex = 0;
    let bestCost = Infinity;
    pool.forEach((partner, index) => {
      const total = cost(anchor, partner) + index;
      if (total < bestCost) { bestCost = total; bestIndex = index; }
    });
    pairs.push([anchor, pool.splice(bestIndex, 1)[0]]);
  }
  return pairs;
};

/**
 * Pair the next Swiss round: power brackets by team points, no repeat matchup
 * when avoidable, and position balance from each team's history.
 */
export function pairNextRound(tournament, options = {}) {
  const rules = formatRules(tournament.formatId);
  const standings = computeStandings(tournament);
  const results = teamResults(tournament);
  const repeats = repeatPairs(tournament);
  const round = tournament.rounds.length + 1;
  const size = rules.teamsPerRoom;
  if (standings.length < size) return { round, rooms: [], byes: standings.map(row => row.teamId) };

  // Round one: seeded balanced draw. Later rounds: strict points order.
  const order = round === 1
    ? [...standings].sort((left, right) => (left.seed - right.seed) || left.teamId.localeCompare(right.teamId))
    : standings;
  const pool = order.map(row => row.teamId);
  const rooms = [];
  const byes = [];
  const needOf = id => (results.get(id) ?? []).reduce((sum, entry) => sum + (entry.position === rules.positions[0] ? 1 : -1), 0);
  const pointsOf = new Map(standings.map(row => [row.teamId, row.teamPoints]));

  if (size === 2) {
    // Exact min-cost pairing over the whole pool (bitmask DP up to 20 teams):
    // repeat matchups are priced out, then side conflict, then points gap.
    if (pool.length % 2) byes.push(pool.pop());
    const pairCost = (left, right) => (hasRepeat(repeats, [left, right]) ? 10_000 : 0)
      + Math.abs(needOf(left) + needOf(right)) * 100
      + Math.abs((pointsOf.get(left) ?? 0) - (pointsOf.get(right) ?? 0)) * 10;
    const pairs = pool.length <= 20 ? exactPairs(pool, pairCost) : greedyPairs(pool, pairCost);
    for (const [left, right] of pairs) {
      const assignment = positionBalance(results, [left, right], rules.positions, rules, round);
      rooms.push({ round, roomId: `r${round}-${rooms.length + 1}`, teams: assignment });
    }
    return { round, rooms, byes };
  }

  while (pool.length >= size) {
    const group = pool.splice(0, size);
    // Swap a team with the next bracket if it removes a repeat pairing.
    if (hasRepeat(repeats, group)) {
      for (let index = 0; index < pool.length; index += 1) {
        let swapped = false;
        for (let seat = 0; seat < group.length && !swapped; seat += 1) {
          const candidate = [...group];
          candidate[seat] = pool[index];
          const test = [...candidate, group[seat]];
          if (!hasRepeat(repeats, test)) { group[seat] = pool[index]; pool[index] = candidate[seat]; swapped = true; }
        }
        if (swapped) break;
      }
    }
    const assignment = positionBalance(results, group, rules.positions, rules, round);
    rooms.push({
      round, roomId: `r${round}-${rooms.length + 1}`,
      teams: assignment.map(entry => ({ teamId: entry.teamId, position: entry.position })),
    });
    for (let a = 0; a < group.length; a += 1) for (let b = a + 1; b < group.length; b += 1) repeats.add([group[a], group[b]].sort().join('|'));
  }
  byes.push(...pool);
  return { round, rooms, byes };
}

/** Validate one round's pairing output; returns human-readable violations. */
export function validateRound(tournament, round) {
  const rules = formatRules(tournament.formatId);
  const violations = [];
  const seen = new Set();
  for (const room of round.rooms ?? []) {
    if (room.teams.length !== rules.teamsPerRoom) violations.push(`${room.roomId}: wrong team count`);
    const positions = new Set();
    for (const entry of room.teams) {
      if (seen.has(entry.teamId)) violations.push(`${entry.teamId}: appears twice`);
      seen.add(entry.teamId);
      if (positions.has(entry.position)) violations.push(`${room.roomId}: duplicate position ${entry.position}`);
      positions.add(entry.position);
    }
  }
  return violations;
}

/** Break bracket with standard fold seeding (1 vs N, 2 vs N-1, ...). */
export function buildBreakBracket(standings, size = 8) {
  const target = [2, 4, 8, 16, 32].includes(Number(size)) ? Number(size) : 8;
  const qualified = standings.slice(0, target);
  const rounds = [];
  let seeds = qualified.map(row => ({ seed: row.rank, teamId: row.teamId, team: row.team }));
  let roundNumber = 1;
  while (seeds.length > 1) {
    const matches = [];
    for (let index = 0; index < seeds.length / 2; index += 1) {
      matches.push({ id: `break-r${roundNumber}-m${index + 1}`, round: roundNumber, teamA: seeds[index], teamB: seeds[seeds.length - 1 - index], winner: null });
    }
    rounds.push({ round: roundNumber, matches });
    seeds = seeds.slice(0, seeds.length / 2).map(entry => ({ ...entry, seed: entry.seed }));
    roundNumber += 1;
  }
  return { size: target, qualified: qualified.map(row => row.teamId), rounds };
}

/** Seed-aware simulation helper used by the property tests. */
export function seedTournament(teamCount = 16, formatId = 'bp', seed = 1) {
  let value = seed >>> 0;
  const random = () => { value = (value + 0x6D2B79F5) >>> 0; let t = value; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  const teams = Array.from({ length: teamCount }, (_, index) => ({ id: `team-${index + 1}`, name: `Team ${index + 1}`, institution: `School ${index % Math.max(1, Math.ceil(teamCount / 3)) + 1}`, seed: index, speakers: [] }));
  return { random, tournament: createTournament({ formatId, teams }) };
}

/** Play one deterministic round from a pairing and a PRNG. */
export function playRound(tournament, pairing, random) {
  let next = tournament;
  const rules = formatRules(tournament.formatId);
  for (const room of pairing.rooms) {
    const entries = [...room.teams].sort((left, right) => left.teamId.localeCompare(right.teamId));
    const shuffled = entries.map(entry => ({ entry, key: random() })).sort((left, right) => left.key - right.key).map(item => item.entry);
    const recorded = next.rounds.find(entry => entry.round === pairing.round);
    const roomIndex = (recorded?.rooms.length ?? 0) + 1;
    const result = recordRoom(next, {
      round: pairing.round, roomId: `r${pairing.round}-${roomIndex}`,
      teams: shuffled.map(entry => ({
        teamId: entry.teamId, position: entry.position,
        speakerPoints: Array.from({ length: rules.speakersPerTeam }, () => rules.speakerBounds.min + Math.floor(random() * (rules.speakerBounds.max - rules.speakerBounds.min + 1))),
      })),
    });
    if (result.ok) next = result.tournament;
  }
  return next;
}

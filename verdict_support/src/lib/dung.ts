// Dung abstract argumentation: grounded and preferred extensions for the
// live-arena argument map. A framework is a set of arguments plus directed
// attacks (A -> B means A attacks B). The grounded extension is the unique
// sceptical (least fixed point) semantics; preferred extensions are the maximal
// admissible sets and give the credulous view. Exact enumeration is capped so a
// pathological graph can never freeze the UI.

export type ArgumentationFramework = { arguments: string[]; attacks: [string, string][] };
export type ArgumentStatus = 'in' | 'out' | 'undecided';

const MAX_EXACT_ARGUMENTS = 16;

export function normalizeFramework(input: { arguments?: unknown; attacks?: unknown }): ArgumentationFramework {
  const args: string[] = [];
  const known = new Set<string>();
  if (Array.isArray(input.arguments)) {
    for (const value of input.arguments) {
      const name = String(value ?? '').trim().slice(0, 120);
      if (!name || known.has(name)) continue;
      known.add(name);
      args.push(name);
      if (args.length >= 40) break;
    }
  }
  const attacks: [string, string][] = [];
  const seen = new Set<string>();
  if (Array.isArray(input.attacks)) {
    for (const pair of input.attacks) {
      if (!Array.isArray(pair) || pair.length < 2) continue;
      const from = String(pair[0]);
      const to = String(pair[1]);
      if (!known.has(from) || !known.has(to)) continue;
      const key = `${from}->${to}`;
      if (seen.has(key)) continue;
      seen.add(key);
      attacks.push([from, to]);
      if (attacks.length >= 160) break;
    }
  }
  return { arguments: args, attacks };
}

export function attackersOf(framework: ArgumentationFramework, target: string): string[] {
  return framework.attacks.filter(([, to]) => to === target).map(([from]) => from);
}

/** Arguments attacked by at least one member of the set. */
export function attackedBy(framework: ArgumentationFramework, members: Iterable<string>): Set<string> {
  const set = new Set(members);
  const attacked = new Set<string>();
  for (const [from, to] of framework.attacks) if (set.has(from)) attacked.add(to);
  return attacked;
}

export function isConflictFree(framework: ArgumentationFramework, members: string[]): boolean {
  const set = new Set(members);
  return !framework.attacks.some(([from, to]) => set.has(from) && set.has(to));
}

function isDefendedBy(framework: ArgumentationFramework, set: Set<string>, argument: string): boolean {
  const attackers = attackersOf(framework, argument);
  if (!attackers.length) return true;
  return attackers.every(attacker => {
    if (set.has(attacker)) return false; // attacked by the set itself would break conflict-freeness
    return framework.attacks.some(([from, to]) => set.has(from) && to === attacker);
  });
}

export function isAdmissible(framework: ArgumentationFramework, members: string[]): boolean {
  if (!isConflictFree(framework, members)) return false;
  const set = new Set(members);
  return members.every(argument => isDefendedBy(framework, set, argument));
}

/** The least complete extension: sceptical, unique, always exists. */
export function groundedExtension(framework: ArgumentationFramework): string[] {
  const extension = new Set<string>();
  let changed = true;
  while (changed) {
    changed = false;
    for (const argument of framework.arguments) {
      if (extension.has(argument)) continue;
      if (attackedBy(framework, extension).has(argument)) continue;
      if (!isDefendedBy(framework, extension, argument)) continue;
      extension.add(argument);
      changed = true;
    }
  }
  return framework.arguments.filter(argument => extension.has(argument));
}

/**
 * Every maximal admissible set. Exact for frameworks up to 16 arguments; a
 * larger graph returns the grounded extension only (clearly marked by the
 * caller) instead of risking exponential work.
 */
export function preferredExtensions(framework: ArgumentationFramework): string[][] {
  const count = framework.arguments.length;
  if (count === 0) return [[]];
  if (count > MAX_EXACT_ARGUMENTS) return [groundedExtension(framework)];
  const position = new Map(framework.arguments.map((argument, index) => [argument, index]));
  const attacksMask = new Array<number>(count).fill(0);
  for (const [from, to] of framework.attacks) {
    attacksMask[position.get(from)!] |= 1 << position.get(to)!;
  }
  const admissible: number[] = [];
  const total = 1 << count;
  for (let mask = 0; mask < total; mask += 1) {
    let conflict = false;
    for (let index = 0; index < count && !conflict; index += 1) {
      if ((mask & (1 << index)) && (attacksMask[index] & mask)) conflict = true;
    }
    if (conflict) continue;
    let counterAttacked = 0;
    for (let index = 0; index < count; index += 1) if (mask & (1 << index)) counterAttacked |= attacksMask[index];
    let defended = true;
    for (let index = 0; index < count && defended; index += 1) {
      if (!(mask & (1 << index))) continue;
      let attackerMask = 0;
      for (let other = 0; other < count; other += 1) if (attacksMask[other] & (1 << index)) attackerMask |= 1 << other;
      if (attackerMask & ~counterAttacked) defended = false;
    }
    if (defended) admissible.push(mask);
  }
  const maximal = admissible.filter(mask => !admissible.some(other => other !== mask && (other & mask) === mask));
  return maximal.map(mask => framework.arguments.filter((_, index) => mask & (1 << index)));
}

export function argumentStatuses(framework: ArgumentationFramework): Record<string, ArgumentStatus> {
  const grounded = new Set(groundedExtension(framework));
  const attacked = attackedBy(framework, grounded);
  const statuses: Record<string, ArgumentStatus> = {};
  for (const argument of framework.arguments) {
    statuses[argument] = grounded.has(argument) ? 'in' : attacked.has(argument) ? 'out' : 'undecided';
  }
  return statuses;
}

/** A compact summary for the UI: extension sizes plus whether the map is stable. */
export function summarizeFramework(framework: ArgumentationFramework): { arguments: number; attacks: number; grounded: string[]; preferred: string[][]; exact: boolean } {
  return {
    arguments: framework.arguments.length,
    attacks: framework.attacks.length,
    grounded: groundedExtension(framework),
    preferred: preferredExtensions(framework),
    exact: framework.arguments.length <= MAX_EXACT_ARGUMENTS,
  };
}

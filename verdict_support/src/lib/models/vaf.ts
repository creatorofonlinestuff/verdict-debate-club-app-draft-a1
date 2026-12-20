// Value-Based Argumentation Framework (Bench-Capon): an attack only succeeds
// for an audience when the attacker's terminal value is at least as preferred
// as the defender's. Different judges hold different value orderings, so the
// same graph yields different persuasive outcomes per audience.

import { attackedBy, normalizeFramework, preferredExtensions, groundedExtension, type ArgumentationFramework } from '../dung';

export type Audience = { id: string; name: string; values: string[] };
export type ValueBasedFramework = { framework: ArgumentationFramework; argumentValues: Record<string, string>; audiences: Audience[] };

export const DEFAULT_AUDIENCES: Audience[] = [
  { id: 'rights-first', name: 'Rights-first judge', values: ['dignity', 'equity', 'security', 'prosperity'] },
  { id: 'security-first', name: 'Security-first judge', values: ['security', 'prosperity', 'dignity', 'equity'] },
  { id: 'prosperity-first', name: 'Economy-first judge', values: ['prosperity', 'security', 'equity', 'dignity'] },
];

export function normalizeVaf(input: { framework?: { arguments?: unknown; attacks?: unknown }; argumentValues?: unknown; audiences?: unknown }): ValueBasedFramework {
  const framework = normalizeFramework(input.framework ?? {});
  const argumentValues: Record<string, string> = {};
  const known = new Set(framework.arguments);
  if (input.argumentValues && typeof input.argumentValues === 'object') {
    for (const [argument, value] of Object.entries(input.argumentValues as Record<string, unknown>)) {
      if (known.has(argument)) argumentValues[argument] = String(value ?? 'default').slice(0, 40);
    }
  }
  const audiences: Audience[] = Array.isArray(input.audiences) ? input.audiences.flatMap(entry => {
    if (!entry || typeof entry !== 'object') return [];
    const item = entry as Record<string, unknown>;
    const values = Array.isArray(item.values) ? item.values.map(value => String(value)).filter(Boolean).slice(0, 12) : [];
    if (!values.length) return [];
    return [{ id: String(item.id ?? values[0]).slice(0, 40), name: String(item.name ?? 'Audience').slice(0, 80), values }];
  }).slice(0, 8) : [];
  return { framework, argumentValues, audiences: audiences.length ? audiences : DEFAULT_AUDIENCES };
}

export function valueRanking(audience: Audience): Map<string, number> {
  return new Map(audience.values.map((value, index) => [value, index]));
}

/** Attacks that survive this audience: attacker's value is preferred or tied. */
export function audienceDefeats(framework: ArgumentationFramework, argumentValues: Record<string, string>, audience: Audience): [string, string][] {
  const ranking = valueRanking(audience);
  const fallback = audience.values.length;
  return framework.attacks.filter(([from, to]) => {
    const attackerValue = ranking.get(argumentValues[from] ?? 'default') ?? fallback;
    const defenderValue = ranking.get(argumentValues[to] ?? 'default') ?? fallback;
    return attackerValue <= defenderValue;
  });
}

export type AudienceAnalysis = {
  audience: Audience;
  defeats: [string, string][];
  grounded: string[];
  preferred: string[][];
  defeated: string[];
  surviving: string[];
};

export function analyseForAudience(vaf: ValueBasedFramework, audienceId: string): AudienceAnalysis {
  const audience = vaf.audiences.find(item => item.id === audienceId) ?? vaf.audiences[0];
  const defeats = audienceDefeats(vaf.framework, vaf.argumentValues, audience);
  const framework: ArgumentationFramework = { arguments: vaf.framework.arguments, attacks: defeats };
  const grounded = groundedExtension(framework);
  const preferred = preferredExtensions(framework);
  const defeated = [...attackedBy(framework, grounded)].filter(argument => !grounded.includes(argument));
  return {
    audience,
    defeats,
    grounded,
    preferred,
    defeated,
    surviving: vaf.framework.arguments.filter(argument => !defeated.includes(argument)),
  };
}

/** Which audience finds a given argument acceptable (in some preferred extension). */
export function argumentAcceptanceByAudience(vaf: ValueBasedFramework): Record<string, { audience: string; status: 'surviving' | 'defeated' }[]> {
  const result: Record<string, { audience: string; status: 'surviving' | 'defeated' }[]> = {};
  for (const audience of vaf.audiences) {
    const analysis = analyseForAudience(vaf, audience.id);
    for (const argument of vaf.framework.arguments) {
      (result[argument] ??= []).push({ audience: audience.name, status: analysis.surviving.includes(argument) ? 'surviving' : 'defeated' });
    }
  }
  return result;
}

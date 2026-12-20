// Combinatorial motion synthesis. Every offline or keyless motion is assembled
// from independent parts - domain, policy lever, setting, mechanism and
// stakeholders - instead of being picked from a fixed catalog, so repeated
// calls never replay the same prompt. Used by server.mjs and api/_lib/routes.ts.

const DOMAINS = [
  {
    category: 'Education',
    settings: ['schools', 'universities', 'classrooms'],
    levers: [
      'make tutoring opt-out rather than opt-in in {setting}',
      'replace graded homework with supervised practice in {setting}',
      'give students a binding vote on a share of the {setting} budget',
      'require {setting} to publish the data behind every algorithmic placement decision',
    ],
    actors: ['students', 'teachers', 'families'],
    tensions: ['equal access against teacher workload', 'privacy against personalised support', 'ambition against student wellbeing'],
    skills: ['analysis', 'argument', 'evidence'],
    tags: ['school life', 'education'],
  },
  {
    category: 'Technology',
    settings: ['platforms', 'public services', 'workplaces'],
    levers: [
      'require {setting} to explain why a recommendation was shown',
      'ban targeted advertising to minors on {setting}',
      'give users a one-click right to export and delete their data from {setting}',
      'mandate independent audits before {setting} deploy automated decisions',
    ],
    actors: ['users', 'engineers', 'regulators'],
    tensions: ['transparency against security', 'innovation against harm prevention', 'convenience against attention and privacy'],
    skills: ['evidence', 'questioning', 'rebuttal'],
    tags: ['technology', 'AI', 'privacy'],
  },
  {
    category: 'Climate and energy',
    settings: ['cities', 'public transport', 'energy markets'],
    levers: [
      'make {setting} free at the point of use for under-25s',
      'require {setting} to disclose embodied emissions on every purchase',
      'shift a fixed share of {setting} budgets from roads to walking and cycling',
      'phase out the most polluting advertising in {setting}',
    ],
    actors: ['residents', 'commuters', 'workers'],
    tensions: ['fast decarbonisation against household costs', 'local benefit against global harm', 'access against congestion'],
    skills: ['analysis', 'stakeholders', 'clash'],
    tags: ['climate', 'transport', 'energy'],
  },
  {
    category: 'Public policy',
    settings: ['local government', 'national agencies', 'public services'],
    levers: [
      'give randomly selected residents a binding say over a share of the {setting} budget',
      'lower the voting age to sixteen for {setting} elections',
      'require {setting} to publish a plain-language cost note before every new rule',
      'make essential services in {setting} keep accepting cash',
    ],
    actors: ['residents', 'civil servants', 'taxpayers'],
    tensions: ['participation against expertise', 'speed against accountability', 'universal access against cost'],
    skills: ['strategy', 'argument', 'listening'],
    tags: ['governance', 'public policy'],
  },
  {
    category: 'Media and culture',
    settings: ['newsrooms', 'streaming services', 'social platforms'],
    levers: [
      'require {setting} to label AI-generated images and audio',
      'cap celebrity coverage in publicly funded {setting}',
      'give creators a collective right to bargain with {setting}',
      'fund a public-interest feed on {setting} chosen by an independent panel',
    ],
    actors: ['audiences', 'creators', 'journalists'],
    tensions: ['trust against free expression', 'public value against audience choice', 'creator income against platform power'],
    skills: ['evidence', 'rebuttal', 'analysis'],
    tags: ['media', 'trust', 'culture'],
  },
  {
    category: 'Health and wellbeing',
    settings: ['hospitals', 'schools', 'community clinics'],
    levers: [
      'make {setting} teach practical digital-wellbeing skills in every year group',
      'tax sugary drinks and ring-fence the revenue for {setting}',
      'provide free sport access for young people through {setting}',
      'require {setting} to offer a same-week mental-health appointment',
    ],
    actors: ['patients', 'families', 'health workers'],
    tensions: ['prevention against treatment capacity', 'individual choice against public cost', 'early support against confidentiality'],
    skills: ['stakeholders', 'evidence', 'listening'],
    tags: ['wellbeing', 'health', 'community'],
  },
  {
    category: 'Economy and work',
    settings: ['small businesses', 'public employers', 'gig platforms'],
    levers: [
      'trial a four-day week without pay cuts across {setting}',
      'require {setting} to publish pay gaps by role',
      'recognise community volunteering as part of secondary education in {setting}',
      'give {setting} workers a legal right to disconnect after hours',
    ],
    actors: ['workers', 'employers', 'customers'],
    tensions: ['wellbeing against service continuity', 'flexibility against fairness', 'small firms against workers'],
    skills: ['stakeholders', 'rebuttal', 'strategy'],
    tags: ['work', 'economy', 'rights'],
  },
  {
    category: 'Ethics and rights',
    settings: ['border agencies', 'police forces', 'schools'],
    levers: [
      'ban facial recognition in {setting} without a warrant',
      'require {setting} to collect the minimum personal data needed to work',
      'prohibit animal testing for non-medical products overseen by {setting}',
      'give {setting} detainees a right to a same-day lawyer',
    ],
    actors: ['citizens', 'officers', 'advocates'],
    tensions: ['security against liberty', 'dignity against administrative cost', 'consent against convenience'],
    skills: ['clash', 'questioning', 'strategy'],
    tags: ['rights', 'ethics', 'privacy'],
  },
];

const FORMATS = ['World Schools', 'British Parliamentary', 'Public Forum', 'Classroom practice'];

function hashSeed(value) {
  let hash = 2166136261;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

function rotate(list, offset) {
  if (!list.length) return [];
  const start = offset % list.length;
  return list.map((_, index) => list[(start + index) % list.length]);
}

function clampFactor(value) {
  return Math.min(5, Math.max(1, Math.round(value)));
}

/**
 * Deterministically synthesise `count` fresh motions from the learner's
 * inputs. Same inputs give the same set; any change (seed, variation,
 * preferences) reshuffles the parts.
 */
export function synthesizeMotionSet(input = {}, count = 2) {
  const seed = String(input.seed ?? '').replace(/\s+/g, ' ').trim().slice(0, 280);
  const categories = Array.isArray(input.categories) ? input.categories.map(value => String(value)).filter(Boolean) : [];
  const skills = Array.isArray(input.skills) ? input.skills.map(value => String(value)).filter(Boolean) : [];
  const variation = Math.max(0, Math.min(50, Math.floor(Number(input.variation) || 0)));
  const challenge = ['gentle', 'balanced', 'stretch'].includes(input.challenge) ? input.challenge : 'balanced';
  const prepMinutes = [15, 30, 60].includes(Number(input.prepMinutes)) ? Number(input.prepMinutes) : 30;
  const format = FORMATS.includes(input.format) ? input.format : '';
  const recent = (Array.isArray(input.recentPractice) ? input.recentPractice : []).map(value => String(value).toLowerCase());
  const base = hashSeed([seed, categories.join('|'), skills.join('|'), challenge, prepMinutes, variation].join('::'));
  const preferred = DOMAINS.filter(domain => categories.includes(domain.category));
  const pool = preferred.length ? rotate(preferred, base) : rotate(DOMAINS, base);
  const difficultyShift = challenge === 'gentle' ? -1 : challenge === 'stretch' ? 1 : 0;
  const researchShift = prepMinutes <= 15 ? -1 : prepMinutes >= 60 ? 1 : 0;

  const motions = [];
  const seen = new Set();
  for (let attempt = 0; motions.length < count && attempt < count * 14; attempt += 1) {
    const domain = pool[(base + attempt * 5) % pool.length];
    const lever = domain.levers[(base >>> (attempt + 1)) % domain.levers.length];
    const setting = domain.settings[(base >>> (attempt + 2)) % domain.settings.length];
    const tension = domain.tensions[(base >>> (attempt + 3)) % domain.tensions.length];
    const wording = `This House would ${lever.replace('{setting}', setting)}.`;
    const key = wording.toLowerCase();
    if (seen.has(key)) continue;
    if (recent.some(line => line.includes(key.slice(0, 32)))) continue;
    seen.add(key);
    const local = hashSeed(`${base}:${attempt}:${wording}`);
    const factor = 2 + (local % 3);
    const difficultyFactors = {
      conceptual: clampFactor(factor + difficultyShift),
      research: clampFactor(factor + difficultyShift + researchShift),
      argument: clampFactor(factor + 1 + difficultyShift),
      stakeholders: clampFactor(factor + (local % 2)),
      rebuttal: clampFactor(factor + 1),
      context: clampFactor(factor + (local % 2) - (local % 3 === 0 ? 1 : 0)),
    };
    const mergedSkills = [...new Set([...skills, ...domain.skills])].slice(0, 3);
    const stakeholders = [...new Set([...domain.actors, 'taxpayers'])].slice(0, 4);
    motions.push({
      id: `synthesised-${(base + attempt).toString(16)}-${local.toString(16).slice(0, 6)}`,
      wording,
      category: domain.category,
      format: format || FORMATS[local % FORMATS.length],
      researchDemand: difficultyFactors.research >= 4 ? 'high' : difficultyFactors.research <= 2 ? 'low' : 'moderate',
      difficultyFactors,
      backgroundContext: `Weigh ${tension}. Name who implements the policy, who bears the cost and what evidence would change your mind.`,
      stakeholders,
      skillNames: mergedSkills,
      rationale: [
        categories.length ? `rooted in your ${domain.category.toLowerCase()} interest` : `a ${domain.category.toLowerCase()} prompt to explore`,
        `${prepMinutes}-minute ${challenge} practice`,
        mergedSkills.length ? `builds ${mergedSkills.slice(0, 2).join(' and ')}` : '',
        seed ? `grown from â€œ${seed.slice(0, 60)}â€` : '',
      ].filter(Boolean).join(' Â· ') + '.',
      tags: domain.tags,
    });
  }
  return motions;
}

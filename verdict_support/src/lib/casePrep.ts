// Case preparation studio: turn a motion into a structured proposition or
// opposition case tree, pre-emptive A2 blocks, and a red-team review. The
// engine is deterministic so a team can diff two versions of a case and the
// tests can pin the shape of every branch.

export type PrepSide = 'proposition' | 'opposition';
export type PrepFormat = 'wsdc' | 'bp' | 'ap';

export type CaseBlock = {
  id: string;
  title: string;
  claim: string;
  warrant: string;
  impact: string;
  evidence: string;
  a2: string[];
};

export type CaseTree = {
  motion: string;
  side: PrepSide;
  format: PrepFormat;
  topic: string;
  definition: string;
  burden: string;
  stance: string;
  contentions: CaseBlock[];
  weighing: string[];
  weakestLink: { target: string; why: string; repair: string };
};

export type RedTeamAttack = {
  target: string;
  severity: 'high' | 'medium' | 'low';
  attack: string;
  judgeQuestion: string;
  response: string;
};

type Domain = { value: string; actor: string; harm: string; evidence: string };

const DOMAINS: { pattern: RegExp; domain: Domain }[] = [
  { pattern: /\b(ai|artificial intelligence|algorithm|model|automation|data|tech)\b/i, domain: { value: 'innovation and accountability', actor: 'the deploying institution', harm: 'opaque decisions that are hard to contest', evidence: 'an audit comparing decisions with and without the system' } },
  { pattern: /\b(school|student|education|exam|university|teacher|curricul)\b/i, domain: { value: 'educational equity', actor: 'the school system', harm: 'unequal access to the opportunity being contested', evidence: 'enrolment and outcome data across income bands' } },
  { pattern: /\b(health|hospital|medic|vaccin|mental|patient|clinic)\b/i, domain: { value: 'public health', actor: 'health authorities', harm: 'preventable harm concentrated on the most vulnerable patients', evidence: 'trial and hospital-admission data from comparable systems' } },
  { pattern: /\b(tax|subsid|market|econom|job|wage|trade|invest|price|cost)\b/i, domain: { value: 'economic welfare', actor: 'the fiscal authority', harm: 'costs that fall on people with the least ability to absorb them', evidence: 'incidence studies showing who actually pays' } },
  { pattern: /\b(climate|environment|emission|carbon|energy|transport|pollut)\b/i, domain: { value: 'environmental sustainability', actor: 'regulators and operators', harm: 'diffuse damage that is cheap to create and expensive to reverse', evidence: 'emissions or exposure baselines before and after the policy' } },
  { pattern: /\b(prison|criminal|police|court|justice|punish|crime)\b/i, domain: { value: 'justice and safety', actor: 'the justice system', harm: 'coercion applied unevenly to people with less legal power', evidence: 'sentencing and recidivism records from matched jurisdictions' } },
  { pattern: /\b(media|press|speech|platform|journal|social)\b/i, domain: { value: 'democratic discourse', actor: 'platforms and public institutions', harm: 'information asymmetry that distorts public choice', evidence: 'reach and engagement data for the affected channels' } },
  { pattern: /\b(sport|athlete|team|coach|olymp)\b/i, domain: { value: 'fair competition', actor: 'the governing body', harm: 'unfair advantage that erodes trust in the result', evidence: 'comparative eligibility and result records' } },
];

const GENERIC: Domain = { value: 'the stated goal', actor: 'the decision-maker', harm: 'the harm the motion names, concentrated on the least powerful', evidence: 'the strongest available baseline from a comparable context' };

function domainOf(motion: string): Domain {
  return DOMAINS.find(item => item.pattern.test(motion))?.domain ?? GENERIC;
}

/** Strip the "This House would/believes" wrapper so the topic reads naturally. */
export function motionTopic(motion: string): string {
  const cleaned = String(motion ?? '').replace(/\s+/g, ' ').trim().slice(0, 300);
  return cleaned
    .replace(/^(this house (?:would|believes that|believes|regrets|prefers|supports|opposes))\s*/i, '')
    .replace(/^(thw|thb|thbt|thp|tho|thr|ths)\s+/i, '')
    .replace(/[.?!]+$/, '')
    .trim() || 'the motion';
}

function policyVerb(topic: string): 'regulate' | 'fund' | 'restrict' | 'evaluate' {
  if (/\b(ban|restrict|criminalis|criminalize|prohibit|cap)\b/i.test(topic)) return 'restrict';
  if (/\b(subsid|fund|invest|finance|free|universal)\b/i.test(topic)) return 'fund';
  if (/\b(regulat|mandate|require|licens)\b/i.test(topic)) return 'regulate';
  return 'evaluate';
}

const SIDE_LABEL: Record<PrepSide, string> = { proposition: 'Proposition', opposition: 'Opposition' };

/** Build the structured case tree for a motion. */
export function buildCaseTree(motion: string, options: { side?: PrepSide; format?: PrepFormat } = {}): CaseTree {
  const side: PrepSide = options.side === 'opposition' ? 'opposition' : 'proposition';
  const format: PrepFormat = options.format === 'bp' || options.format === 'ap' ? options.format : 'wsdc';
  const topic = motionTopic(motion).slice(0, 240);
  const domain = domainOf(`${motion} ${topic}`);
  const verb = policyVerb(topic);
  const sideWord = SIDE_LABEL[side];

  const propBlocks: Omit<CaseBlock, 'id' | 'a2'>[] = [
    {
      title: 'The harm is real and unresolved',
      claim: `${topic} is already producing ${domain.harm}.`,
      warrant: `The current arrangement leaves ${domain.actor} without a reliable incentive to price that harm, so the people least able to protect themselves absorb it first.`,
      impact: `Continuing the status quo keeps ${domain.harm} in place for every group it touches.`,
      evidence: `Baseline: ${domain.evidence}.`,
    },
    {
      title: `Our mechanism changes the decision`,
      claim: verb === 'fund'
        ? `Funding ${topic} moves the cost from the user to the public balance sheet, so use no longer depends on ability to pay.`
        : verb === 'restrict'
          ? `Restricting ${topic} removes the option at the point of decision rather than asking the harmed party to opt out.`
          : verb === 'regulate'
            ? `Regulating ${topic} makes the responsible actor disclose and justify the decision before it lands.`
            : `Defending ${topic} shifts the burden onto those who claim it fails to name a workable alternative.`,
      warrant: 'A rule that changes the default at the decision point beats a rule that only asks people to behave better, because the default is what most people follow.',
      impact: `${domain.value} improves for the people who currently carry the risk.`,
      evidence: `Comparable systems show measurable movement after the default changed (${domain.evidence}).`,
    },
    {
      title: 'Weighing under uncertainty',
      claim: `Even using the opposition's best numbers, ${sideWord.toLowerCase()} wins the comparison.`,
      warrant: 'Reversible, targeted interventions are cheaper to correct than the entrenched harm they address.',
      impact: `A wrong trial costs a revision; a wrong status quo costs ${domain.harm} for as long as it lasts.`,
      evidence: 'Pre-commit a review window and a success metric so the judge can audit the comparison.',
    },
  ];

  const oppBlocks: Omit<CaseBlock, 'id' | 'a2'>[] = [
    {
      title: 'The harm is overstated or self-correcting',
      claim: `The harm the proposition names is not caused by the thing they want to ${verb === 'evaluate' ? 'change' : verb}.`,
      warrant: `Most of ${domain.harm} comes from incentives that survive the policy, so their mechanism moves the number far less than they claim.`,
      impact: 'The benefit is small while the cost is certain - the comparison already fails.',
      evidence: `Ask for the counterfactual: ${domain.evidence} before and after, not a cross-section.`,
    },
    {
      title: 'The mechanism backfires',
      claim: `Changing ${topic} pushes behaviour toward the unregulated substitute.`,
      warrant: 'People respond to the shadow of the rule: if the regulated route is slower, costlier or stigmatised, activity moves to the route nobody monitors.',
      impact: `${domain.harm} gets harder to see and harder to fix.`,
      evidence: 'Look for substitution in the first year of comparable policies - volume shifting, not disappearing.',
    },
    {
      title: 'The trade-off is worse',
      claim: `The resources and legitimacy spent on ${topic} buy more elsewhere.`,
      warrant: 'A finite budget and finite public attention mean the opportunity cost is a real impact, not a bookkeeping entry.',
      impact: 'An alternative that targets the same harm more precisely delivers a larger benefit per unit of cost.',
      evidence: 'Compare marginal returns across options rather than the policy against nothing.',
    },
  ];

  const templates = side === 'proposition' ? propBlocks : oppBlocks;
  const opposing = side === 'proposition' ? oppBlocks : propBlocks;
  const contentions: CaseBlock[] = templates.map((block, index) => ({
    ...block,
    id: `${side[0].toUpperCase()}${index + 1}`,
    a2: [
      `They will say: "${opposing[index % opposing.length].claim}" Answer: name the mechanism they skipped, then show why the counterfactual is worse.`,
      `They will ask for evidence. Offer ${domain.evidence}, and concede the uncertain number instead of inventing one.`,
      `They will weigh ${domain.value} against cost. Compare reversibility: our change is reviewable, their status quo is not.`,
    ],
  }));

  const weakest = contentions.reduce((worst, block) => block.warrant.length < worst.warrant.length ? block : worst, contentions[0]);

  return {
    motion: String(motion ?? '').trim().slice(0, 300) || 'This House would...',
    side,
    format,
    topic,
    definition: `Define the terms of "${topic.slice(0, 80)}" narrowly enough to be testable, and state what does not change under the motion.`,
    burden: side === 'proposition'
      ? `Show a real harm, a mechanism that answers it, and a comparison that survives their best case (${format.toUpperCase()} style).`
      : `Show that the proposition's harm is small, their mechanism fails, or the trade-off is worse - one sufficient route is enough.`,
    stance: `${sideWord}: ${templates[0].claim}`,
    contentions,
    weighing: [
      `Magnitude: which world has the larger ${domain.value} impact?`,
      'Probability: which mechanism has actually worked at scale?',
      'Reversibility: whose error is cheaper to correct?',
      'Timeframe: who delivers the benefit within the round, not in a decade?',
    ],
    weakestLink: {
      target: weakest.id,
      why: `The warrant for "${weakest.claim.slice(0, 80)}" is the least mechanistic branch - it asserts more than it chains.`,
      repair: `Add a because-chain: actor -> incentive -> behaviour -> impact, then attach ${domain.evidence} to the middle link, not the conclusion.`,
    },
  };
}

const BRUTAL_QUESTIONS = [
  (block: CaseBlock) => `What is the mechanism between "${block.claim.slice(0, 60)}" and your impact? Name the actor whose incentive changes.`,
  (block: CaseBlock) => `Who pays for "${block.title}"? If the cost lands on the people you claim to help, why is the net still positive?`,
  (block: CaseBlock) => `Your evidence is "${block.evidence}". Is it from the same population and the same counterfactual, or are you importing a result?`,
  (block: CaseBlock) => `Assume the warrant behind "${block.title}" is 50% right. Does your case still win on magnitude, or does the whole round collapse?`,
];

/** Attack the weakest links of a case tree like a hostile but fair judge. */
export function redTeamCase(tree: CaseTree): RedTeamAttack[] {
  return tree.contentions.map((block, index) => {
    const mechanistic = /\b(because|so that|which means|leads to|results in)\b/i.test(`${block.claim} ${block.warrant}`);
    const hasNumber = /\d|%|per\b|rate\b/i.test(`${block.warrant} ${block.impact} ${block.evidence}`);
    const severity: RedTeamAttack['severity'] = !mechanistic ? 'high' : hasNumber ? 'low' : 'medium';
    return {
      target: block.id,
      severity,
      attack: BRUTAL_QUESTIONS[index % BRUTAL_QUESTIONS.length](block),
      judgeQuestion: `If ${block.title.toLowerCase()} is true, what changes for the person at the centre of the motion - and how would we see it by the end of the round?`,
      response: dynamicResponse(block, severity),
    };
  });
}

function dynamicResponse(block: CaseBlock, severity: RedTeamAttack['severity']): string {
  if (severity === 'high') return `Rebuild the warrant as a chain and concede a smaller impact: "${block.impact.slice(0, 70)}" is defensible even at half the number.`;
  if (severity === 'medium') return `Keep the claim, add the baseline from the evidence line, and pre-commit to a margin so the comparison is auditable.`;
  return `Concede the uncertain number, keep the structural point, and pivot to reversibility in the weighing.`;
}

// Flow-grounded debate coaching engine shared by the Vercel serverless route,
// the local Node server and the test suite. Everything here is pure: the
// provider call lives in the server layers, so the same prompt, parser,
// anti-hallucination filter and deterministic fallback run everywhere.
//
// The contract that keeps the AI honest:
//   1. The model only sees flow nodes that the learner actually entered.
//   2. Every node is addressed by a stable label ([P1], [O2], ...).
//   3. The parser drops any citation that is not one of those labels.
//   4. The RFD keeps the deterministic winner, drop list and speaker-score
//      bounds even when the model writes the prose.

export const DEBATE_COACH_MODES = Object.freeze(['sparring', 'rebuttal', 'rfd']);
export const DEBATE_COACH_SCHEMA = 1;

const FLOW_SIDES = new Set(['proposition', 'opposition', 'neutral']);
const FLOW_KINDS = new Set(['argument', 'rebuttal', 'extension', 'poi', 'weighing']);
const FLOW_STATUSES = new Set(['open', 'answered', 'dropped', 'extended']);

/**
 * One text sanitiser for every model- or learner-supplied string: control
 * characters and null bytes become spaces, HTML tags are removed, dangerous
 * URI schemes are neutralised, and the result is bounded.
 */
export const sanitizeCoachText = (value, max = 4000) => String(value ?? '')
  .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, ' ')
  .replace(/<[^>]{0,300}>/g, ' ')
  .replace(/\b(?:javascript|vbscript|data)\s*:/gi, 'blocked:')
  .replace(/\s+/g, ' ')
  .trim()
  .slice(0, max);

const clean = (value, max) => sanitizeCoachText(value, max);
const round = value => Math.round(value * 1000) / 1000;
const clamp = (value, min, max) => Math.max(min, Math.min(max, value));

/** Normalise a format id to one of the four club formats, or the WSDC default. */
export function normalizeCoachFormat(value) {
  const key = String(value ?? '').toLowerCase().replace(/[^a-z]/g, '');
  if (['bp', 'britishparliamentary', 'parliamentary'].includes(key)) return 'bp';
  if (['pf', 'publicforum'].includes(key)) return 'pf';
  if (['ld', 'lincolndouglas'].includes(key)) return 'ld';
  if (['wsdc', 'worldschools', 'worldschool', 'wsd'].includes(key)) return 'wsdc';
  return 'wsdc';
}

/** Speaker-point bands per format. The adjudicator can never leave the band. */
export const SPEAKER_SCORE_BOUNDS = Object.freeze({
  bp: Object.freeze({ min: 50, max: 100 }),
  wsdc: Object.freeze({ min: 60, max: 80 }),
  pf: Object.freeze({ min: 25, max: 30 }),
  ld: Object.freeze({ min: 25, max: 30 }),
});

export function speakerScoreBounds(formatId) {
  return SPEAKER_SCORE_BOUNDS[normalizeCoachFormat(formatId)] ?? SPEAKER_SCORE_BOUNDS.wsdc;
}

export function clampSpeakerScore(points, formatId) {
  const bounds = speakerScoreBounds(formatId);
  const value = Number(points);
  if (!Number.isFinite(value)) return bounds.min;
  return Math.round(clamp(value, bounds.min, bounds.max));
}

/**
 * Sanitise the flow sheet sent by a client. Unknown ids are regenerated, text
 * is bounded and the list is capped so a prompt cannot be inflated.
 */
export function normalizeFlowNodes(raw, limit = 40) {
  if (!Array.isArray(raw)) return [];
  const seen = new Set();
  const nodes = [];
  for (const entry of raw.slice(0, limit)) {
    if (!entry || typeof entry !== 'object') continue;
    const claim = clean(entry.claim, 400);
    if (claim.length < 3) continue;
    let id = clean(entry.id, 40).replace(/[^a-zA-Z0-9_-]/g, '') || `node-${nodes.length + 1}`;
    if (seen.has(id)) id = `${id}-${nodes.length + 1}`;
    seen.add(id);
    nodes.push({
      id,
      side: FLOW_SIDES.has(entry.side) ? entry.side : 'neutral',
      kind: FLOW_KINDS.has(entry.kind) ? entry.kind : 'argument',
      claim,
      warrant: clean(entry.warrant, 600),
      impact: clean(entry.impact, 400),
      status: FLOW_STATUSES.has(entry.status) ? entry.status : 'open',
      segmentIndex: Number.isFinite(Number(entry.segmentIndex)) ? Math.max(0, Math.round(Number(entry.segmentIndex))) : 0,
    });
  }
  return nodes;
}

/** Stable, human-readable label for a node: P1/O2/N3 by bench and order. */
export function labelFlowNodes(nodes) {
  const counts = { proposition: 0, opposition: 0, neutral: 0 };
  const prefix = { proposition: 'P', opposition: 'O', neutral: 'N' };
  return nodes.map(node => {
    const side = FLOW_SIDES.has(node.side) ? node.side : 'neutral';
    counts[side] += 1;
    return { ...node, side, label: `${prefix[side]}${counts[side]}` };
  });
}

/** A complete, validated request. Returns { ok, input } or { ok: false, error }. */
export function normalizeCoachRequest(body) {
  const form = body && typeof body === 'object' ? body : {};
  const mode = String(form.mode ?? '').toLowerCase();
  if (!DEBATE_COACH_MODES.includes(mode)) return { ok: false, error: 'Choose a coaching mode: sparring, rebuttal or rfd.' };
  const motion = clean(form.motion, 300);
  if (motion.length < 5) return { ok: false, error: 'Choose a motion (at least 5 characters).' };
  const nodes = labelFlowNodes(normalizeFlowNodes(form.nodes));
  if ((mode === 'sparring' || mode === 'rebuttal') && !nodes.length) {
    return { ok: false, error: 'Add at least one flow point so the coach is grounded in your actual argument.' };
  }
  const focusNodeId = nodes.some(node => node.id === form.focusNodeId) ? form.focusNodeId : '';
  return {
    ok: true,
    input: {
      mode,
      motion,
      side: form.side === 'opposition' ? 'opposition' : 'proposition',
      formatId: normalizeCoachFormat(form.formatId),
      nodes,
      focusNodeId,
      message: clean(form.message, 2000),
      transcript: clean(form.transcript, 8000),
      history: Array.isArray(form.history)
        ? form.history.slice(-6).map(turn => ({
          role: turn?.role === 'opponent' ? 'opponent' : 'learner',
          text: clean(turn?.text, 1000),
        })).filter(turn => turn.text)
        : [],
    },
  };
}

const nodeLine = node => {
  const parts = [
    `[${node.label}] ${node.side.toUpperCase()} ${node.kind}${node.status !== 'open' ? ` (${node.status})` : ''} - "${node.claim}"`,
    node.warrant ? `warrant: "${node.warrant}"` : 'warrant: MISSING',
    node.impact ? `impact: "${node.impact}"` : 'impact: MISSING',
  ];
  return parts.join(' | ');
};

const flowBlock = input => input.nodes.length
  ? input.nodes.map(nodeLine).join('\n')
  : '(the flow is empty)';

/** Format-specific paradigm rules shared by the prompt and the fallback. */
export function formatGuidance(formatId) {
  const format = normalizeCoachFormat(formatId);
  if (format === 'bp') return 'BP paradigm: test extension originality (second-half teams must extend, never re-run first-half material) and diagonal engagement (OG answers CO, OO answers CG) before positional claims.';
  if (format === 'wsdc') return 'WSDC paradigm: judge role fulfilment, POI engagement, and a holistic balance of style, strategy and content - not just argument count.';
  if (format === 'pf') return 'Public Forum paradigm: clash on the framework, separate a turn (their impact proves us) from mitigation, and weigh on magnitude, probability, timeframe and reversibility.';
  return 'Lincoln-Douglas paradigm: clash on value and criterion, name the framework burden, separate turn from mitigation, and weigh on magnitude, probability, timeframe and reversibility.';
}

/**
 * The prompt contract. The JSON shape differs per mode but the grounding rules
 * are identical, so a model cannot drift into generic debate advice.
 */
export function buildCoachPrompt(input) {
  const shared = [
    'You are Verdict Debate Club\'s coach and sparring partner for a school-age debater.',
    'GROUNDING RULES, non-negotiable:',
    '1. The flow sheet below is the only record of what was said. Never invent an argument, claim, statistic, study, quotation, source or law that is not in it.',
    '2. Cite the node you are answering with its exact label, for example [P1] or [O2]. Never cite a label that is not listed.',
    '3. Do not attribute a position to the learner that their node does not contain. Quote or closely paraphrase the node before you answer it.',
    '4. If you give an illustrative example, write "illustrative example" and do not dress it up as evidence.',
    '5. If the flow lacks the material needed for a point, say what is missing instead of filling it in.',
    '6. Be specific to this motion and these nodes. No advice that would fit any debate.',
    formatGuidance(input.formatId),
    input.mode === 'rfd'
      ? '7. You write prose only. The deterministic adjudicator owns the winner, the drop tracker and every speaker score; you cannot change them.'
      : '7. End with one concrete next action the learner can take in the next 60 seconds.',
  ].join(' ');

  const context = [
    `Motion: ${input.motion}`,
    `Learner's side: ${input.side}`,
    `Format: ${input.formatId.toUpperCase()}`,
    input.focusNodeId ? `Focus node: [${input.nodes.find(node => node.id === input.focusNodeId)?.label}]` : '',
    `FLOW SHEET (${input.nodes.length} node${input.nodes.length === 1 ? '' : 's'}):` ,
    flowBlock(input),
    input.message ? `Learner's message: ${input.message}` : '',
    input.transcript ? `Latest speech transcript: ${input.transcript}` : '',
    input.history.length ? `Recent exchange:\n${input.history.map(turn => `${turn.role === 'opponent' ? 'Opponent' : 'Learner'}: ${turn.text}`).join('\n')}` : '',
  ].filter(Boolean).join('\n');

  const shapes = {
    sparring: '{"mode":"sparring","clashes":[{"nodeId":"P1","counterClaim":string,"warrant":string,"impact":string,"poi":string}],"pois":[{"nodeId":"P1","question":string}],"droppedExploits":[{"nodeId":"O2","why":string}],"nextMove":string}',
    rebuttal: '{"mode":"rebuttal","nodeId":"P1","signpost":string,"counterWarrant":string,"empiricalExample":string,"weighing":{"magnitude":string,"probability":string,"timeframe":string},"poi":string,"nextAction":string}',
    rfd: '{"mode":"rfd","clashSynthesis":[{"nodeId":"P1","paragraph":string}],"nextArgument":{"target":string,"rebuttal":string,"weighing":string,"poi":string}}',
  };
  const modeRules = {
    sparring: 'MODE sparring: play the opposing bench. Rank three clashes against the learner\'s strongest nodes, press any dropped node they left unanswered, and write two short realistic POIs they must answer mid-speech.',
    rebuttal: 'MODE rebuttal: write a surgical three-step rebuttal - (1) SIGNPOST the exact node, (2) COUNTER-WARRANT the mechanism plus an illustrative example, (3) COMPARATIVE WEIGHING on magnitude, probability and timeframe. No generic "they have no evidence" filler.',
    rfd: 'MODE rfd: synthesise the central clash in two or three short paragraphs, each anchored to node labels, and propose the next argument the losing bench needed. The deterministic winner, drops and speaker scores are supplied separately and are final.',
  };
  return {
    systemInstruction: `${shared} ${modeRules[input.mode]} Return ONLY a single JSON object matching: ${shapes[input.mode]}`,
    conversation: context,
    maxTokens: input.mode === 'rfd' ? 1200 : 1100,
  };
}

/** Tolerant JSON object extraction: models sometimes wrap JSON in prose. */
export function extractCoachJson(text) {
  const raw = String(text ?? '');
  const start = raw.indexOf('{');
  const end = raw.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try { return JSON.parse(raw.slice(start, end + 1)); } catch { return null; }
}

const labelToNode = nodes => new Map(nodes.map(node => [node.label, node]));

/** Every [Xn] citation that does not correspond to a real node. */
export function unknownCitations(text, nodes) {
  const known = new Set(nodes.map(node => node.label));
  const found = String(text ?? '').match(/\[([A-Z]{1,2}\d{1,3})\]/g) ?? [];
  return [...new Set(found.map(token => token.slice(1, -1)).filter(label => !known.has(label)))];
}

const validNodeId = (value, byLabel, byId) => {
  const key = clean(value, 40).replace(/[\[\]]/g, '');
  return byId.has(key) ? key : byLabel.get(key)?.id ?? '';
};

const textField = (value, max) => clean(value, max);

/**
 * Validate a model reply against the flow. Anything anchored to a node that
 * does not exist is dropped, not repaired with invented content.
 */
export function parseCoachReply(mode, text, nodes, formatId = 'wsdc') {
  const parsed = extractCoachJson(text);
  if (!parsed || typeof parsed !== 'object') return null;
  const labelled = nodes.map((node, index) => ({ ...node, label: node.label ?? `N${index + 1}` }));
  const byLabel = labelToNode(labelled);
  const byId = new Map(labelled.map(node => [node.id, node]));
  const rejected = [];

  if (mode === 'sparring') {
    const clashes = (Array.isArray(parsed.clashes) ? parsed.clashes : []).flatMap(entry => {
      const nodeId = validNodeId(entry?.nodeId, byLabel, byId);
      if (!nodeId) { if (entry?.nodeId) rejected.push(String(entry.nodeId)); return []; }
      const counterClaim = textField(entry.counterClaim, 500);
      if (!counterClaim) return [];
      return [{
        nodeId,
        counterClaim,
        warrant: textField(entry.warrant, 700),
        impact: textField(entry.impact, 500),
        poi: textField(entry.poi, 260),
      }];
    }).slice(0, 4);
    const pois = (Array.isArray(parsed.pois) ? parsed.pois : []).flatMap(entry => {
      const nodeId = validNodeId(entry?.nodeId, byLabel, byId);
      const question = textField(entry?.question, 300);
      if (!nodeId || !question) return [];
      return [{ nodeId, question }];
    }).slice(0, 3);
    const droppedExploits = (Array.isArray(parsed.droppedExploits) ? parsed.droppedExploits : []).flatMap(entry => {
      const nodeId = validNodeId(entry?.nodeId, byLabel, byId);
      if (!nodeId) return [];
      return [{ nodeId, why: textField(entry.why, 300) }];
    }).slice(0, 3);
    if (!clashes.length && !pois.length) return null;
    return { reply: { mode, clashes, pois, droppedExploits, nextMove: textField(parsed.nextMove, 400) }, rejected };
  }

  if (mode === 'rebuttal') {
    const nodeId = validNodeId(parsed.nodeId, byLabel, byId) || labelled[0]?.id;
    if (!nodeId) return null;
    const signpost = textField(parsed.signpost, 300);
    const counterWarrant = textField(parsed.counterWarrant, 800);
    if (!signpost || !counterWarrant) return null;
    const weighing = parsed.weighing && typeof parsed.weighing === 'object' ? parsed.weighing : {};
    return {
      reply: {
        mode,
        nodeId,
        signpost,
        counterWarrant,
        empiricalExample: textField(parsed.empiricalExample, 500),
        weighing: {
          magnitude: textField(weighing.magnitude, 300),
          probability: textField(weighing.probability, 300),
          timeframe: textField(weighing.timeframe, 300),
        },
        poi: textField(parsed.poi, 300),
        nextAction: textField(parsed.nextAction, 300),
      },
      rejected,
    };
  }

  if (mode === 'rfd') {
    const clashSynthesis = (Array.isArray(parsed.clashSynthesis) ? parsed.clashSynthesis : []).flatMap(entry => {
      const nodeId = validNodeId(entry?.nodeId, byLabel, byId);
      const paragraph = textField(entry?.paragraph, 900);
      if (!nodeId || !paragraph) return [];
      if (unknownCitations(paragraph, labelled).length) { rejected.push(...unknownCitations(paragraph, labelled)); return []; }
      return [{ nodeId, paragraph }];
    }).slice(0, 3);
    const next = parsed.nextArgument && typeof parsed.nextArgument === 'object' ? parsed.nextArgument : {};
    return {
      reply: {
        mode,
        clashSynthesis,
        nextArgument: {
          target: textField(next.target, 300),
          rebuttal: textField(next.rebuttal, 700),
          weighing: textField(next.weighing, 300),
          poi: textField(next.poi, 300),
        },
      },
      rejected,
    };
  }
  return null;
}

// ---- Deterministic coaching -------------------------------------------------

const STAKEHOLDER_CUES = /\b(students|teachers|patients|workers|families|rural|disabled|consumers|residents|taxpayers|children|elderly|women|migrants|farmers|miners|nurses|parents)\b/gi;
const MECHANISM_CUES = /\b(because|therefore|since|which means|leads to|results in|so that|by)\b/gi;
const CERTAINTY_CUES = /\b(will|must|inevitably|proves?|demonstrated|already|likely|probably)\b/gi;
const SPECULATION_CUES = /\b(may|could|might|perhaps|possibly|potentially|imagine)\b/gi;
const SCALE_CUES = /\b(all|every|entire|millions?|billions?|existential|collapse|catastroph\w*|war|lives?|death\w*)\b/gi;
const SOON_CUES = /\b(now|today|immediate\w*|short[- ]term|urgent)\b/gi;
const FAR_CUES = /\b(long[- ]term|decades?|generations?|eventually|future|century)\b/gi;
const PERMANENT_CUES = /\b(irreversible|permanent\w*|cannot be undone|no going back|forever)\b/gi;
const REVERSIBLE_CUES = /\b(reversible|temporary|can be undone|repair\w*|rebuild\w*|short-lived)\b/gi;

const countMatches = (text, pattern) => (String(text ?? '').match(pattern) ?? []).length;

/** Coarse, explainable impact calculus. Absent cues stay neutral at 0.5. */
export function nodeCalculus(node) {
  const text = [node.claim, node.warrant, node.impact].join(' ');
  return {
    magnitude: round(clamp(0.35 + countMatches(text, SCALE_CUES) * 0.12 + (node.impact ? 0.1 : 0), 0.05, 1)),
    probability: round(clamp(0.5 + countMatches(text, CERTAINTY_CUES) * 0.12 - countMatches(text, SPECULATION_CUES) * 0.1, 0.05, 1)),
    timeframe: round(clamp(0.6 + countMatches(text, SOON_CUES) * 0.12 - countMatches(text, FAR_CUES) * 0.1, 0.1, 1)),
    reversibility: round(clamp(0.6 + countMatches(text, PERMANENT_CUES) * 0.14 - countMatches(text, REVERSIBLE_CUES) * 0.14, 0.1, 1)),
  };
}

export function nodeWeight(node) {
  const calculus = nodeCalculus(node);
  const base = calculus.magnitude * calculus.probability * (0.55 + calculus.timeframe * 0.45) * (0.55 + calculus.reversibility * 0.45);
  const status = node.status === 'dropped' ? 0.15 : node.status === 'answered' ? 0.55 : node.status === 'extended' ? 1.15 : 1;
  const kind = node.kind === 'weighing' ? 1.25 : node.kind === 'extension' ? 1.05 : node.kind === 'poi' ? 0.3 : node.kind === 'rebuttal' ? 0.9 : 1;
  const structure = 0.6 + (node.warrant ? 0.25 : 0) + (node.impact ? 0.15 : 0);
  return round(base * status * kind * structure);
}

const sideScore = nodes => round(nodes.reduce((sum, node) => sum + nodeWeight(node), 0)
  + nodes.filter(node => node.kind === 'weighing').length * 0.25);

const byWeight = nodes => [...nodes].sort((left, right) => nodeWeight(right) - nodeWeight(left) || left.label.localeCompare(right.label));

/** Deterministic RFD: the same decision whether or not a model is available. */
export function deterministicRfd(input) {
  const nodes = labelFlowNodes(input.nodes);
  const proposition = nodes.filter(node => node.side === 'proposition');
  const opposition = nodes.filter(node => node.side === 'opposition');
  const propScore = sideScore(proposition);
  const oppScore = sideScore(opposition);
  const margin = round(Math.abs(propScore - oppScore));
  const winner = !nodes.length || margin < 0.05 ? 'tie' : propScore > oppScore ? 'proposition' : 'opposition';
  const topProp = byWeight(proposition)[0] ?? null;
  const topOpp = byWeight(opposition)[0] ?? null;
  const dropped = nodes.filter(node => node.status === 'dropped');
  const weighing = nodes.filter(node => node.kind === 'weighing');
  const votingIssues = byWeight(nodes).slice(0, 3).map(node => ({
    nodeId: node.id,
    label: node.label,
    side: node.side,
    title: node.claim.slice(0, 140),
    detail: node.status === 'dropped'
      ? 'Dropped: no later node answers it, so it stands unless the other bench responds.'
      : node.status === 'answered'
        ? 'Answered later: the quality of that answer decides how much weight survives.'
        : 'Unanswered on the flow: it carries its full weight.',
    weight: nodeWeight(node),
  }));
  const comparison = topProp && topOpp
    ? compareNodeText(topProp, topOpp)
    : 'Only one bench has material on the flow, so the comparison is one-sided.';
  const paragraphs = [];
  paragraphs.push(`I vote for ${winner === 'tie' ? 'a draw' : `the ${winner}`}. The motion is "${input.motion}". On this flow the ${winner === 'tie' ? 'benches are level' : `${winner} holds the heavier surviving material`}${winner === 'tie' ? '' : ` ${Math.max(propScore, oppScore).toFixed(2)} to ${Math.min(propScore, oppScore).toFixed(2)}`}.`);
  paragraphs.push(`The central comparison: ${comparison}`);
  paragraphs.push(dropped.length
    ? `Drops decide weight: ${dropped.map(node => `[${node.label}] "${node.claim.slice(0, 90)}"`).join('; ')} left unanswered. A dropped point stands as true unless the other bench answers it in the next speech.`
    : 'No argument was left completely unanswered; the decision turns on the quality of the answers rather than a drop.');
  paragraphs.push(weighing.length
    ? `${weighing.length} explicit weighing node${weighing.length === 1 ? '' : 's'} on the flow. Explicit weighing beats an unweighed impact when both are plausible.`
    : 'Neither bench weighed explicitly. Next round, name magnitude, probability, timeframe and reversibility before the judge has to guess.');

  const segments = [...new Set(nodes.map(node => node.segmentIndex))].sort((left, right) => left - right);
  const speakerScores = segments.map(segmentIndex => {
    const segmentNodes = nodes.filter(node => node.segmentIndex === segmentIndex);
    const weight = segmentNodes.reduce((sum, node) => sum + nodeWeight(node), 0);
    const bounds = speakerScoreBounds(input.formatId);
    const midpoint = (bounds.min + bounds.max) / 2;
    const spread = (bounds.max - bounds.min) / 2;
    return {
      segmentIndex,
      label: `Speech ${segmentIndex + 1}`,
      points: clampSpeakerScore(midpoint + clamp(weight - 0.6, -0.6, 0.6) * spread * 0.6, input.formatId),
      scale: input.formatId === 'bp' ? 'bp' : input.formatId === 'pf' || input.formatId === 'ld' ? 'points' : 'wsdc',
      bounds,
      groundedIn: segmentNodes.map(node => node.label),
    };
  });

  const losing = winner === 'opposition' ? 'proposition' : winner === 'proposition' ? 'opposition' : 'proposition';
  const losingNodes = losing === 'proposition' ? proposition : opposition;
  const winningTop = winner === 'opposition' ? topOpp : winner === 'proposition' ? topProp : topOpp ?? topProp;
  const losingTop = byWeight(losingNodes)[0] ?? null;
  return {
    source: 'deterministic',
    mode: 'rfd',
    formatId: input.formatId,
    formatCalibration: formatGuidance(input.formatId),
    winner,
    decisionMargin: margin,
    scores: { proposition: propScore, opposition: oppScore },
    votingIssues,
    dropped: dropped.map(node => ({ nodeId: node.id, label: node.label, side: node.side, claim: node.claim.slice(0, 160) })),
    speakerScores,
    rfdParagraphs: paragraphs,
    nextArgument: {
      target: (winningTop?.claim ?? 'the strongest surviving argument').slice(0, 200),
      rebuttal: `Answer [${winningTop?.label ?? 'P1'}] before extending: ${(losingTop?.claim ?? 'your best material').slice(0, 120)} does not engage its mechanism.`,
      weighing: `Compare on the dimension you can prove: ${winningTop ? strongestDimension(winningTop, losingTop) : 'magnitude, then probability'}.`,
      poi: `What is the concrete mechanism behind "${(winningTop?.claim ?? 'that claim').slice(0, 90)}", and who bears the cost if it fails?`,
    },
    groundedNodeIds: nodes.map(node => node.id),
  };
}

function strongestDimension(winner, loser) {
  const a = nodeCalculus(winner);
  const b = loser ? nodeCalculus(loser) : null;
  const dimensions = ['magnitude', 'probability', 'timeframe', 'reversibility'];
  const best = dimensions.sort((left, right) => (a[right] - (b?.[right] ?? 0)) - (a[left] - (b?.[left] ?? 0)))[0];
  return `you win ${best} (${a[best]} vs ${b?.[best] ?? 'unstated'})`;
}

function compareNodeText(left, right) {
  const a = nodeCalculus(left);
  const b = nodeCalculus(right);
  const dimensions = [
    ['magnitude', 'Magnitude'],
    ['probability', 'Probability'],
    ['timeframe', 'Timeframe'],
    ['reversibility', 'Reversibility'],
  ];
  const lines = dimensions.map(([key, label]) => Math.abs(a[key] - b[key]) < 0.05
    ? `${label} is comparable (${a[key]} vs ${b[key]}).`
    : a[key] > b[key]
      ? `[${left.label}] wins ${label.toLowerCase()} (${a[key]} vs ${b[key]}).`
      : `[${right.label}] wins ${label.toLowerCase()} (${b[key]} vs ${a[key]}).`);
  return `[${left.label}] vs [${right.label}]: ${lines.join(' ')}`;
}

/** Deterministic three-step rebuttal, specific to one node. */
export function deterministicRebuttal(input) {
  const nodes = labelFlowNodes(input.nodes);
  const focus = nodes.find(node => node.id === input.focusNodeId)
    ?? byWeight(nodes.filter(node => node.side !== input.side))[0]
    ?? byWeight(nodes)[0];
  if (!focus) return null;
  const calculus = nodeCalculus(focus);
  const missing = !focus.warrant ? 'the warrant is missing entirely' : !focus.impact ? 'the impact is asserted without a magnitude' : 'the link is asserted more than shown';
  const weaker = ['magnitude', 'probability', 'timeframe', 'reversibility'].sort((left, right) => calculus[left] - calculus[right])[0];
  const stakeholders = [...new Set(([focus.claim, focus.warrant, focus.impact].join(' ').match(STAKEHOLDER_CUES) ?? []).map(value => value.toLowerCase()))];
  return {
    source: 'deterministic',
    mode: 'rebuttal',
    nodeId: focus.id,
    label: focus.label,
    formatCalibration: formatGuidance(input.formatId),
    signpost: `On [${focus.label}] "${focus.claim.slice(0, 110)}":`,
    counterWarrant: `You are treating "${focus.claim.slice(0, 80)}" as if ${missing}. Even granting the claim, the mechanism from it to "${(focus.impact || 'the stated impact').slice(0, 80)}" needs a link you have not shown - and the burden of that link is on the speaker, not the answer.`,
    empiricalExample: `Illustrative example (not evidence): a ${stakeholders[0] ?? 'person affected'} experiences the policy through the weakest link first - the cost arrives before the promised benefit, so the impact is smaller and slower than the claim assumes.`,
    weighing: {
      magnitude: calculus.magnitude < 0.5 ? 'Magnitude: your impact is not quantified; mine survives even if yours is true.' : 'Magnitude: both are large, but mine lands on the group that cannot absorb the harm.',
      probability: calculus.probability < 0.6 ? 'Probability: the mechanism is speculative, so discount the impact by the chance the link fails.' : 'Probability: grant it happens - then the question is who bears it.',
      timeframe: calculus.timeframe < 0.5 ? 'Timeframe: your benefit arrives late; the harm is immediate and compounding.' : 'Timeframe: your impact is short-lived and reversible; mine compounds.',
    },
    poi: `If "${focus.claim.slice(0, 80)}" is true, what is the mechanism, and who bears the cost when it fails?`,
    nextAction: `Answer [${focus.label}] on ${weaker}, then re-weigh instead of opening a new point.`,
  };
}

/** Deterministic sparring partner: counter-cases, POIs and dropped-point pressure. */
export function deterministicSparring(input) {
  const nodes = labelFlowNodes(input.nodes);
  const learnerSide = input.side === 'opposition' ? 'opposition' : 'proposition';
  const targets = byWeight(nodes.filter(node => node.side === learnerSide)).slice(0, 3);
  const pool = targets.length ? targets : byWeight(nodes).slice(0, 3);
  const clashes = pool.map((node, index) => {
    const calculus = nodeCalculus(node);
    const stakeholders = [...new Set(([node.claim, node.warrant, node.impact].join(' ').match(STAKEHOLDER_CUES) ?? []).map(value => value.toLowerCase()))];
    return {
      nodeId: node.id,
      label: node.label,
      counterClaim: [
        `The ${stakeholders[0] ?? 'affected group'} bears the transition cost of "${node.claim.slice(0, 70)}" before any benefit arrives.`,
        `"${node.claim.slice(0, 70)}" assumes the institution enforcing it is competent and uncaptured.`,
        `A narrower remedy captures most of the benefit of "${node.claim.slice(0, 70)}" without its largest harm.`,
      ][index % 3],
      warrant: !node.warrant
        ? 'You have no warrant on the flow: the claim jumps straight to the outcome. The response is that the link is unproven, not that the outcome is impossible.'
        : `Your warrant "${node.warrant.slice(0, 100)}" establishes the link only under ideal implementation; regulatory capture and capacity gaps break it first.`,
      impact: `Even if the impact happens, it is ${calculus.probability < 0.6 ? 'speculative' : 'plausible'} and ${calculus.timeframe < 0.5 ? 'late' : 'fast'}, while the cost is concentrated on ${stakeholders[0] ?? 'the least powerful group'}.`,
      poi: `What is the mechanism from "${node.claim.slice(0, 60)}" to your impact, and who pays if it fails?`,
    };
  });
  const pois = pool.slice(0, 2).map((node, index) => ({
    nodeId: node.id,
    label: node.label,
    question: [
      `You claim "${node.claim.slice(0, 70)}". What is the intermediate effect between that and your impact?`,
      `If "${node.claim.slice(0, 70)}" is true, why does the status quo not already produce it?`,
    ][index % 2],
  }));
  const droppedExploits = nodes.filter(node => node.status === 'dropped').slice(0, 3).map(node => ({
    nodeId: node.id,
    label: node.label,
    why: `[${node.label}] was left unanswered. I re-raise it: "${node.claim.slice(0, 100)}" stands unless you answer the mechanism now.`,
  }));
  return {
    source: 'deterministic',
    mode: 'sparring',
    clashes,
    pois,
    droppedExploits,
    formatCalibration: formatGuidance(input.formatId),
    nextMove: clashes.length ? `Answer [${clashes[0].label}] first: it is your highest-weight point and I am attacking its warrant.` : 'Add a flow point so we can spar on your actual argument.',
  };
}

/** The whole deterministic fallback, keyed by mode. */
export function deterministicCoachReply(input) {
  if (input.mode === 'rfd') return deterministicRfd(input);
  if (input.mode === 'rebuttal') return deterministicRebuttal(input);
  return deterministicSparring(input);
}

/**
 * Hybrid RFD: the deterministic ballot is authoritative for the winner, drops
 * and score bands. Model prose is merged only when every citation is real.
 */
export function mergeHybridRfd(input, parsedReply) {
  const base = deterministicRfd(input);
  if (!parsedReply || parsedReply.mode !== 'rfd') return { ...base, hybrid: false };
  const nodes = labelFlowNodes(input.nodes);
  const validParagraphs = (parsedReply.clashSynthesis ?? []).filter(entry => {
    const node = nodes.find(candidate => candidate.id === entry.nodeId);
    return Boolean(node) && unknownCitations(entry.paragraph, nodes).length === 0;
  });
  if (!validParagraphs.length) return { ...base, hybrid: false };
  const aiParagraphs = validParagraphs.map(entry => {
    const node = nodes.find(candidate => candidate.id === entry.nodeId);
    return `[${node.label}] ${entry.paragraph}`;
  });
  // The target names a node the deterministic engine already ranked; the model
  // may sharpen the drill but cannot point it at an invented argument.
  const nextArgument = parsedReply.nextArgument?.rebuttal
    ? {
      ...base.nextArgument,
      rebuttal: parsedReply.nextArgument.rebuttal,
      weighing: parsedReply.nextArgument.weighing || base.nextArgument.weighing,
      poi: parsedReply.nextArgument.poi || base.nextArgument.poi,
    }
    : base.nextArgument;
  const paragraphs = [base.rfdParagraphs[0], ...aiParagraphs, ...base.rfdParagraphs.slice(2)];
  return {
    ...base,
    source: 'hybrid',
    hybrid: true,
    rfdParagraphs: paragraphs,
    nextArgument,
    groundedNodeIds: [...new Set([...base.groundedNodeIds, ...validParagraphs.map(entry => entry.nodeId)])],
  };
}

/**
 * One entry point used by both servers: validates, asks nothing, and returns
 * either the deterministic reply or a prompt for the provider layer.
 */
export function prepareCoachTurn(body) {
  const normalized = normalizeCoachRequest(body);
  if (!normalized.ok) return normalized;
  return {
    ok: true,
    input: normalized.input,
    prompt: buildCoachPrompt(normalized.input),
    fallback: deterministicCoachReply(normalized.input),
  };
}

/** Parse a provider reply and keep only what the flow supports. */
export function finishCoachTurn(input, providerReply, provider = 'AI') {
  if (input.mode === 'rfd') {
    const parsed = parseCoachReply('rfd', providerReply, input.nodes, input.formatId);
    const merged = mergeHybridRfd(input, parsed?.reply ?? null);
    return { ...merged, provider, rejectedCitations: parsed?.rejected ?? [] };
  }
  const parsed = parseCoachReply(input.mode, providerReply, input.nodes, input.formatId);
  if (!parsed) return { ...deterministicCoachReply(input), offline: true, degraded: true, provider: 'deterministic', reason: 'The model reply was not grounded in the flow.' };
  return { ...parsed.reply, source: 'ai', provider, rejectedCitations: parsed.rejected };
}

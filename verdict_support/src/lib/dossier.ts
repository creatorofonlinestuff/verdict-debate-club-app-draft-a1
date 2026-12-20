// Evidence & stimuli dossier helpers: YouTube parsing, a deterministic balanced
// brief used offline (and as the AI-prompt scaffold), a comparative data table,
// and the "forge a card from a highlighted excerpt" pipeline.

export type DossierBrief = {
  topic: string;
  proposition: string[];
  opposition: string[];
  weighing: string;
  generatedBy: 'ai' | 'offline';
};

export type DossierTableRow = { criterion: string; proposition: string; opposition: string };

export type DossierClip = { id: string; title: string; videoId: string; note: string };

export type ForgedArgument = {
  claim: string;
  warrant: string;
  impact: string;
  side: 'proposition' | 'opposition';
  kind: 'constructive' | 'rebuttal';
};

const clip = (id: string, title: string, videoId: string, note: string): DossierClip => ({ id, title, videoId, note });

/** Starter debate clips. Video ids are editable; learners add their own links. */
export const STARTER_CLIPS: DossierClip[] = [
  clip('starter-1', 'Add a debate clip from YouTube', '', 'Paste any YouTube link below - watch, youtu.be, shorts or embed URLs all work.'),
];

export function parseYouTubeId(input: string): string | null {
  const value = String(input ?? '').trim();
  if (!value) return null;
  if (/^[A-Za-z0-9_-]{11}$/.test(value)) return value;
  let url: URL;
  try {
    url = new URL(value.startsWith('http') ? value : `https://${value}`);
  } catch {
    return null;
  }
  const host = url.hostname.replace(/^www\.|^m\./, '').toLowerCase();
  if (host === 'youtu.be') {
    const id = url.pathname.split('/').filter(Boolean)[0] ?? '';
    return /^[A-Za-z0-9_-]{11}$/.test(id) ? id : null;
  }
  if (host !== 'youtube.com' && host !== 'youtube-nocookie.com') return null;
  const fromQuery = url.searchParams.get('v');
  if (fromQuery && /^[A-Za-z0-9_-]{11}$/.test(fromQuery)) return fromQuery;
  const match = url.pathname.match(/\/(?:embed|shorts|live)\/([A-Za-z0-9_-]{11})/);
  return match ? match[1] : null;
}

export function youTubeEmbedUrl(videoId: string): string {
  return `https://www.youtube-nocookie.com/embed/${videoId}?rel=0&modestbranding=1`;
}

export function sanitizeClips(value: unknown): DossierClip[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap(entry => {
    if (!entry || typeof entry !== 'object') return [];
    const item = entry as Record<string, unknown>;
    const videoId = typeof item.videoId === 'string' && /^[A-Za-z0-9_-]{11}$/.test(item.videoId) ? item.videoId : '';
    if (!videoId) return [];
    return [{
      id: typeof item.id === 'string' && item.id ? item.id.slice(0, 80) : `clip-${videoId}`,
      title: String(item.title ?? 'Debate clip').slice(0, 120),
      videoId,
      note: String(item.note ?? '').slice(0, 240),
    }];
  }).slice(0, 30);
}

const topicLenses: { match: RegExp; proposition: string; opposition: string }[] = [
  { match: /ai|algorithm|tech|data|platform|computer/i, proposition: 'Early rules shape how the technology develops, and the people affected have the least bargaining power.', opposition: 'Rules written before the technology is understood can freeze in the wrong design and push activity somewhere less accountable.' },
  { match: /school|student|education|teacher|exam/i, proposition: 'Students and teachers feel the consequences daily, so a clear default protects the people with the least ability to opt out.', opposition: 'Schools already carry heavy mandates; an unfunded rule trades one harm for workload, compliance theatre and less trust.' },
  { match: /health|clinic|doctor|mental|wellbeing/i, proposition: 'Prevention reaches people before a crisis, and the cost of inaction is borne unevenly by those already underserved.', opposition: 'Health systems are capacity-bound: a new requirement can crowd out the treatment that already works unless it is funded.' },
  { match: /climate|energy|environment|pollut|emission|transport/i, proposition: 'The harm is cumulative and slow, so voluntary action under-provides and early movers need a level playing field.', opposition: 'The cost lands on ordinary households today while the benefit is diffuse and uncertain; cheaper alternatives should come first.' },
  { match: /privacy|free speech|rights|media|press|surveillance/i, proposition: 'A right that depends on the goodwill of the powerful is not a right; a rule makes the limit visible and contestable.', opposition: 'Hard limits in law invite over-broad enforcement and chill legitimate speech; courts and targeted remedies are less blunt.' },
  { match: /econom|worker|job|wage|business|market/i, proposition: 'Markets under-price harms that fall on people with no seat at the negotiating table, so a floor corrects a real imbalance.', opposition: 'Compliance costs are passed on to workers and consumers, and small firms absorb them worse than the large incumbents that survive.' },
];

export function buildOfflineBrief(topic: string, context = ''): DossierBrief {
  const cleaned = String(topic ?? '').replace(/\s+/g, ' ').trim().slice(0, 300) || 'This House would change the current policy';
  const lens = topicLenses.find(item => item.match.test(`${cleaned} ${context}`));
  return {
    topic: cleaned,
    proposition: [
      lens?.proposition ?? 'The status quo leaves a gap that voluntary action has not closed, and the people affected have the least power to opt out.',
      'A clear default is enforceable and visible: it gives people something to rely on and makes decisions easier to challenge.',
      'Even a modest benefit compounds when it reaches everyone rather than only those who already know how to navigate the system.',
    ],
    opposition: [
      lens?.opposition ?? 'A blanket rule can punish the careful majority for the failures of a few, and compliance costs fall on smaller actors.',
      'Enforcement decides the outcome: vague definitions, slow processes and uneven capacity can turn the promise into paperwork.',
      'Less restrictive alternatives - transparency, targeted penalties, funding - may capture the benefit while spreading less harm.',
    ],
    weighing: 'Weigh magnitude and certainty of the benefit against who bears the cost, whether harms are reversible, and whether enforcement can actually deliver the rule. Ask which world is better for the least powerful person in each.',
    generatedBy: 'offline',
  };
}

/** Parse a structured AI reply: "PROP:" / "OPP:" (or PRO/CON) bullets and an optional WEIGH line. */
export function parseAiBrief(topic: string, reply: string): DossierBrief | null {
  const text = String(reply ?? '').replace(/\r/g, '');
  const lines = text.split('\n').map(line => line.trim()).filter(Boolean);
  const proposition: string[] = [];
  const opposition: string[] = [];
  let weighing = '';
  let bucket: 'pro' | 'con' | 'weigh' | null = null;
  for (const line of lines) {
    const cleaned = line.replace(/^#+\s*/, '').replace(/\*\*/g, '');
    if (/^(prop?(osition)?|aff(irmative)?|for)\b/i.test(cleaned) && /:?\s*$/.test(cleaned.replace(/^[^:]*/, ''))) { bucket = 'pro'; continue; }
    if (/^(con|opp(osition)?|neg(ative)?|against)\b/i.test(cleaned) && /:?\s*$/.test(cleaned.replace(/^[^:]*/, ''))) { bucket = 'con'; continue; }
    if (/^(weigh|weighing|comparison)\b/i.test(cleaned)) {
      bucket = 'weigh';
      const rest = cleaned.replace(/^[^:]*:?\s*/, '');
      if (rest) weighing = rest;
      continue;
    }
    const bullet = cleaned.replace(/^[-*•\d.)\s]+/, '').trim();
    if (!bullet) continue;
    if (/^(prop?(osition)?|aff(irmative)?)\s*:/i.test(bullet)) { proposition.push(bullet.replace(/^[^:]+:\s*/, '')); continue; }
    if (/^(con|opp(osition)?|neg(ative)?)\s*:/i.test(bullet)) { opposition.push(bullet.replace(/^[^:]+:\s*/, '')); continue; }
    if (/^(weigh(ing)?|comparison)\s*:/i.test(bullet)) { weighing = bullet.replace(/^[^:]+:\s*/, ''); continue; }
    if (bucket === 'pro' && proposition.length < 4) proposition.push(bullet.slice(0, 400));
    else if (bucket === 'con' && opposition.length < 4) opposition.push(bullet.slice(0, 400));
    else if (bucket === 'weigh') weighing = `${weighing} ${bullet}`.trim().slice(0, 500);
  }
  if (proposition.length < 2 || opposition.length < 2) return null;
  return {
    topic: String(topic ?? '').slice(0, 300),
    proposition: proposition.slice(0, 4),
    opposition: opposition.slice(0, 4),
    weighing: weighing || buildOfflineBrief(topic).weighing,
    generatedBy: 'ai',
  };
}

export function briefToTable(brief: DossierBrief): DossierTableRow[] {
  const criterion = ['Scope: who is reached', 'Mechanism: how change happens', 'Enforcement: can it stick', 'Cost: who pays'];
  return criterion.map((name, index) => ({
    criterion: name,
    proposition: brief.proposition[index] ?? 'Not enough material yet.',
    opposition: brief.opposition[index] ?? 'Not enough material yet.',
  }));
}

export const DOSSIER_PROMPT = (topic: string) => [
  `Build a balanced evidence brief for the debate motion: "${topic}".`,
  'Return five to eight short lines in exactly this format (no other headings):',
  'PROP:',
  '- <strongest proposition argument>',
  '- <second>',
  '- <third>',
  'OPP:',
  '- <strongest opposition argument>',
  '- <second>',
  '- <third>',
  'WEIGH: <one sentence on the criterion that should decide the round>',
  'Do not invent statistics, studies, quotations or sources. Arguments only.',
].join('\n');

function sentences(text: string): string[] {
  return String(text ?? '')
    .replace(/\s+/g, ' ')
    .split(/(?<=[.!?])\s+/)
    .map(sentence => sentence.trim())
    .filter(sentence => sentence.length > 2)
    .slice(0, 12);
}

export function forgeArgument(
  excerpt: string,
  options: { side?: 'proposition' | 'opposition'; kind?: 'constructive' | 'rebuttal'; topic?: string } = {},
): ForgedArgument | null {
  const parts = sentences(excerpt);
  if (!parts.length) return null;
  const side = options.side ?? 'proposition';
  const kind = options.kind ?? 'constructive';
  const first = parts[0];
  const middle = parts.slice(1, -1).join(' ');
  const last = parts.length > 1 ? parts[parts.length - 1] : '';
  const claim = (kind === 'rebuttal' ? `Even on their own terms, ${first.charAt(0).toLowerCase()}${first.slice(1)}` : first).slice(0, 320);
  const warrant = (middle || 'The excerpt links a cause to a concrete effect, so the claim rests on a mechanism rather than assertion.').slice(0, 500);
  const impact = (last || `Therefore this changes outcomes for the people affected by ${String(options.topic ?? 'the motion').slice(0, 120)}.`).slice(0, 320);
  return { claim, warrant, impact, side, kind };
}

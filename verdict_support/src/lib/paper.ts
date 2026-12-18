// Custom paper / exam generation: media stimuli, AI field mapping, schemes.
//
// This module is the client mirror of the server logic in server.mjs
// (/api/paper/generate and /api/paper/grade). Keep the validation rules in
// sync: YouTube references are reduced to a validated video id, images must
// be https (or a bounded data: image from clipboard paste), AI-returned
// media fields are re-normalised here before anything renders, and scores
// are always clamped to the marks available.

export type StimulusKind = 'text' | 'image' | 'youtube' | 'quote' | 'data-table';
export type StimulusInput = {
  id: string;
  kind: StimulusKind;
  title: string;
  /** Passage text, quote, table-as-text, or (for video) a transcript excerpt. */
  text?: string;
  /** Image URL/data URL, or the pasted YouTube URL. */
  url?: string;
  altText?: string;
  caption?: string;
  sourceName?: string;
};

export type PaperMedia = {
  id: string;
  kind: 'text' | 'image' | 'youtube';
  title: string;
  text?: string;
  url?: string;
  videoId?: string;
  embedUrl?: string;
  thumbnailUrl?: string;
  altText?: string;
  caption?: string;
  sourceName?: string;
};

export type PaperQuestion = {
  id: string;
  prompt: string;
  marks: number;
  skillId?: string | null;
  skillName?: string | null;
  stimulusIds: string[];
  media: PaperMedia[];
  modelPoints: string[];
};

export type PaperSection = {
  id: string;
  title: string;
  instructions?: string;
  questions: PaperQuestion[];
};

export type GradingCriterion = { id: string; title: string; description: string; maxScore: number };
export type GradingSchemeType = 'marks' | 'rubric' | 'levels';
export type GradingScheme = { type: GradingSchemeType; totalMarks: number; criteria: GradingCriterion[] };

export type Paper = {
  title: string;
  overview?: string;
  sections: PaperSection[];
  gradingScheme: GradingScheme;
  media: PaperMedia[];
};

export type GradingResult = {
  totalScore: number;
  maxScore: number;
  perQuestion: { questionId: string; prompt: string; score: number; maxScore: number; feedback: string }[];
  criteria: { criterionId: string; title: string; score: number; maxScore: number; evidence: string; nextStep: string }[];
  overallFeedback: string;
  nextSteps: string[];
};

export type YouTubeReference = {
  videoId: string;
  url: string;
  embedUrl: string;
  thumbnailUrl: string;
  startSeconds?: number;
};

const YOUTUBE_ID = /^[A-Za-z0-9_-]{11}$/;

function parseStartSeconds(raw: string | null): number | undefined {
  if (!raw) return undefined;
  const plain = Number(raw);
  if (Number.isFinite(plain) && plain >= 0) return Math.floor(plain);
  const match = /^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?$/.exec(raw);
  if (!match) return undefined;
  const seconds = Number(match[1] ?? 0) * 3600 + Number(match[2] ?? 0) * 60 + Number(match[3] ?? 0);
  return seconds > 0 ? seconds : undefined;
}

/** Accepts watch/youtu.be/shorts/embed/live URLs and bare 11-char ids. */
export function parseYouTubeReference(input: unknown): YouTubeReference | null {
  const value = typeof input === 'string' ? input.trim() : '';
  if (!value) return null;
  if (YOUTUBE_ID.test(value)) {
    return toYouTubeReference(value);
  }
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    return null;
  }
  const host = parsed.hostname.replace(/^www\./, '').replace(/^m\./, '');
  let videoId: string | null = null;
  if (host === 'youtu.be') {
    videoId = parsed.pathname.split('/').filter(Boolean)[0] ?? null;
  } else if (host === 'youtube.com' || host === 'youtube-nocookie.com') {
    videoId = parsed.searchParams.get('v')
      ?? parsed.pathname.split('/').filter(Boolean)[1] ?? null;
  }
  if (!videoId || !YOUTUBE_ID.test(videoId)) return null;
  const startSeconds = parseStartSeconds(parsed.searchParams.get('t') ?? parsed.searchParams.get('start'));
  return toYouTubeReference(videoId, startSeconds);
}

function toYouTubeReference(videoId: string, startSeconds?: number): YouTubeReference {
  const watch = `https://www.youtube.com/watch?v=${videoId}`;
  return {
    videoId,
    url: startSeconds ? `${watch}&t=${startSeconds}s` : watch,
    embedUrl: `https://www.youtube-nocookie.com/embed/${videoId}${startSeconds ? `?start=${startSeconds}` : ''}`,
    thumbnailUrl: `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`,
    ...(startSeconds ? { startSeconds } : {}),
  };
}

const MAX_DATA_IMAGE_CHARS = 2_500_000;

/** https images anywhere; http only on localhost; bounded clipboard data: images. */
export function validateImageReference(input: unknown): string | null {
  const value = typeof input === 'string' ? input.trim() : '';
  if (!value) return null;
  if (/^data:image\/(png|jpe?g|webp|gif);base64,[A-Za-z0-9+/=\s]+$/.test(value)) {
    return value.length <= MAX_DATA_IMAGE_CHARS ? value.replace(/\s+/g, '') : null;
  }
  try {
    const parsed = new URL(value);
    if (parsed.protocol === 'https:') return parsed.href;
    if (parsed.protocol === 'http:' && (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1')) return parsed.href;
  } catch {
    return null;
  }
  return null;
}

const cleanText = (value: unknown, max: number): string =>
  (typeof value === 'string' ? value : '').replace(/\s+/g, ' ').trim().slice(0, max);

export function stimulusToMedia(stimulus: StimulusInput): PaperMedia | null {
  const title = cleanText(stimulus.title, 160) || 'Untitled stimulus';
  const caption = cleanText(stimulus.caption, 400) || undefined;
  const sourceName = cleanText(stimulus.sourceName, 120) || undefined;
  if (stimulus.kind === 'youtube') {
    const ref = parseYouTubeReference(stimulus.url) ?? parseYouTubeReference(stimulus.text);
    if (!ref) return null;
    return {
      id: stimulus.id, kind: 'youtube', title, url: ref.url, videoId: ref.videoId,
      embedUrl: ref.embedUrl, thumbnailUrl: ref.thumbnailUrl,
      text: cleanText(stimulus.text, 4000) || undefined, caption, sourceName,
    };
  }
  if (stimulus.kind === 'image') {
    const url = validateImageReference(stimulus.url);
    if (!url) return null;
    return {
      id: stimulus.id, kind: 'image', title, url,
      altText: cleanText(stimulus.altText, 500) || title, caption, sourceName,
    };
  }
  const text = (typeof stimulus.text === 'string' ? stimulus.text : '').trim().slice(0, 4000);
  if (!text) return null;
  return { id: stimulus.id, kind: 'text', title, text, caption, sourceName };
}

/**
 * Turns whatever a learner pasted (link, markdown image, passage, quote)
 * into a stimulus. This is the copy-paste entry point of the builder.
 */
export function parsePastedStimulus(pasted: string, idSeed = Math.random().toString(36).slice(2, 9)): StimulusInput | null {
  const raw = pasted.trim();
  if (!raw) return null;
  const id = `stimulus-${idSeed}`;

  const youtube = parseYouTubeReference(raw) ?? parseYouTubeReference(raw.split(/\s+/)[0]);
  if (youtube && /(?:youtube\.com|youtu\.be)/i.test(raw)) {
    return { id, kind: 'youtube', title: 'Video reference', url: youtube.url, caption: 'Watch before answering, then use the question prompts.' };
  }

  const markdownImage = /^!\[([^\]]*)\]\((https?:\/\/[^\s)]+)\)/.exec(raw);
  if (markdownImage) {
    const url = validateImageReference(markdownImage[2]);
    if (url) return { id, kind: 'image', title: cleanText(markdownImage[1], 120) || 'Pasted image', url, altText: cleanText(markdownImage[1], 500) };
  }

  const firstToken = raw.split(/\s+/)[0];
  const imageUrl = validateImageReference(firstToken);
  if (imageUrl && raw.split(/\s+/).length <= 3) {
    return { id, kind: 'image', title: 'Pasted image', url: imageUrl, altText: 'Describe this image for learners who cannot see it.' };
  }

  if (/^["“]/.test(raw) && /["”]\s*$/.test(raw) && raw.length <= 1200) {
    return { id, kind: 'quote', title: 'Pasted quotation', text: raw };
  }

  const looksLikeTable = raw.includes('\t') || /^\|.*\|$/m.test(raw);
  const lines = raw.split('\n').map(line => line.trim()).filter(Boolean);
  const title = cleanText(lines[0], 80) || 'Pasted passage';
  return {
    id, kind: looksLikeTable ? 'data-table' : 'text',
    title: lines.length > 1 ? title : 'Pasted passage',
    text: raw.slice(0, 4000),
  };
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function stringField(record: Record<string, unknown>, ...keys: string[]): string {
  for (const key of keys) {
    const value = record[key];
    if (typeof value === 'string' && value.trim()) return value;
    if (typeof value === 'number') return String(value);
  }
  return '';
}

/**
 * Maps AI-returned media (field names vary by model mood) to safe PaperMedia:
 * YouTube ids/URLs are re-derived and validated, images must pass the same
 * https/data rules, text is bounded. User-supplied stimuli are always kept
 * (converted via stimulusToMedia) so a model's omission cannot drop media
 * the learner explicitly attached.
 */
export function mapAiMediaFields(raw: unknown, fallbackStimuli: StimulusInput[] = []): PaperMedia[] {
  const media: PaperMedia[] = [];
  const seen = new Set<string>();
  const push = (item: PaperMedia | null) => {
    if (!item) return;
    const key = `${item.kind}:${item.videoId ?? item.url ?? item.text?.slice(0, 80) ?? item.id}`;
    if (seen.has(key)) return;
    seen.add(key);
    media.push(item);
  };

  // Learner-attached stimuli go first: their ids are canonical (questions
  // link to them), so an AI echo of the same video/image dedupes away
  // instead of replacing the user's stimulus.
  for (const stimulus of fallbackStimuli) push(stimulusToMedia(stimulus));

  const items = Array.isArray(raw) ? raw : [];
  items.slice(0, 8).forEach((entry, index) => {
    const record = asRecord(entry);
    if (!record) return;
    const kindRaw = cleanText(stringField(record, 'kind', 'type', 'mediaType'), 40).toLowerCase();
    const id = cleanText(stringField(record, 'id'), 80) || `media-${index + 1}`;
    const title = cleanText(stringField(record, 'title', 'name', 'label'), 160) || `Media ${index + 1}`;
    const text = stringField(record, 'text', 'body', 'content', 'transcript').trim().slice(0, 4000);
    const urlLike = stringField(record, 'url', 'link', 'href', 'videoUrl', 'imageUrl', 'src');
    const caption = cleanText(stringField(record, 'caption', 'description'), 400) || undefined;
    const sourceName = cleanText(stringField(record, 'sourceName', 'source_name', 'source'), 120) || undefined;
    const altText = cleanText(stringField(record, 'altText', 'alt', 'alt_text'), 500) || undefined;

    const youtubeRef = parseYouTubeReference(stringField(record, 'videoId', 'video_id') || urlLike);
    if (kindRaw.includes('youtube') || kindRaw.includes('video') || (youtubeRef && !kindRaw.includes('image'))) {
      if (youtubeRef) {
        const ref = parseYouTubeReference(stringField(record, 'videoId', 'video_id')) ?? youtubeRef;
        push({
          id, kind: 'youtube', title, url: ref.url, videoId: ref.videoId,
          embedUrl: ref.embedUrl, thumbnailUrl: ref.thumbnailUrl,
          ...(text ? { text } : {}), caption, sourceName,
        });
      }
      return;
    }
    if (kindRaw.includes('image') || kindRaw.includes('picture') || kindRaw.includes('photo')) {
      const url = validateImageReference(urlLike);
      if (url) push({ id, kind: 'image', title, url, altText: altText ?? title, caption, sourceName });
      return;
    }
    if (text) push({ id, kind: 'text', title, text, caption, sourceName });
  });

  return media.slice(0, 10);
}

function clampMarks(value: unknown, fallback = 5): number {
  const marks = Number(value);
  if (!Number.isFinite(marks)) return fallback;
  return Math.min(50, Math.max(1, Math.round(marks)));
}

function flattenQuestionIds(paper: { sections: PaperSection[] }): PaperQuestion[] {
  return paper.sections.flatMap(section => section.questions);
}

/**
 * Normalises anything the model (or a demo generator) returns into a Paper
 * the UI can trust: bounded text, clamped marks, mapped media, and a grading
 * scheme whose criteria always exist (rubric fallback if the model omits it).
 */
export function normalizeGeneratedPaper(raw: unknown, fallbackStimuli: StimulusInput[] = []): Paper | null {
  const record = asRecord(raw);
  if (!record) return null;
  const media = mapAiMediaFields(record.media, fallbackStimuli);
  const mediaById = new Map(media.map(item => [item.id, item]));

  const rawSections = Array.isArray(record.sections) ? record.sections : [];
  const sections: PaperSection[] = rawSections.slice(0, 6).map((entry, sectionIndex) => {
    const section = asRecord(entry) ?? {};
    const rawQuestions = Array.isArray(section.questions) ? section.questions
      : Array.isArray(section.items) ? section.items : [];
    const questions: PaperQuestion[] = rawQuestions.slice(0, 12).map((questionEntry, questionIndex) => {
      const question = asRecord(questionEntry) ?? {};
      const stimulusIds = Array.isArray(question.stimulusIds)
        ? question.stimulusIds.filter((item): item is string => typeof item === 'string').slice(0, 6)
        : Array.isArray(question.stimulus_ids)
          ? question.stimulus_ids.filter((item): item is string => typeof item === 'string').slice(0, 6)
          : [];
      const questionMedia = mapAiMediaFields(question.media, []);
      const linked = [...questionMedia, ...stimulusIds.map(id => mediaById.get(id)).filter((item): item is PaperMedia => Boolean(item))];
      return {
        id: cleanText(stringField(question, 'id'), 80) || `q-${sectionIndex + 1}-${questionIndex + 1}`,
        prompt: cleanText(stringField(question, 'prompt', 'question', 'task', 'text'), 1200),
        marks: clampMarks(question.marks ?? question.maxMarks ?? question.points),
        skillId: cleanText(stringField(question, 'skillId', 'skill_id'), 80) || null,
        skillName: cleanText(stringField(question, 'skillName', 'skill_name', 'skill'), 120) || null,
        stimulusIds,
        media: linked.slice(0, 4),
        modelPoints: Array.isArray(question.modelPoints)
          ? question.modelPoints.filter((item): item is string => typeof item === 'string').map(item => item.trim().slice(0, 400)).filter(Boolean).slice(0, 6)
          : [],
      };
    }).filter(question => question.prompt.length >= 5);
    return {
      id: cleanText(stringField(section, 'id'), 80) || `section-${sectionIndex + 1}`,
      title: cleanText(stringField(section, 'title', 'name', 'heading'), 160) || `Section ${sectionIndex + 1}`,
      instructions: cleanText(stringField(section, 'instructions', 'instruction', 'directions'), 600) || undefined,
      questions,
    };
  }).filter(section => section.questions.length > 0);

  if (!sections.length) return null;
  const totalMarks = flattenQuestionIds({ sections }).reduce((sum, question) => sum + question.marks, 0);

  const schemeRecord = asRecord(record.gradingScheme) ?? asRecord(record.grading_scheme);
  const schemeTypeRaw = cleanText(stringField(schemeRecord ?? {}, 'type'), 40).toLowerCase();
  const schemeType: GradingSchemeType = schemeTypeRaw.includes('level') ? 'levels' : schemeTypeRaw.includes('rubric') ? 'rubric' : 'marks';
  const rawCriteria = Array.isArray(schemeRecord?.criteria) ? schemeRecord.criteria : [];
  const criteria: GradingCriterion[] = rawCriteria.slice(0, 8).map((entry, index) => {
    const criterion = asRecord(entry) ?? {};
    return {
      id: cleanText(stringField(criterion, 'id'), 80) || `criterion-${index + 1}`,
      title: cleanText(stringField(criterion, 'title', 'name'), 160) || `Criterion ${index + 1}`,
      description: cleanText(stringField(criterion, 'description', 'details'), 600),
      maxScore: clampMarks(criterion.maxScore ?? criterion.max_score ?? criterion.points, 5),
    };
  });
  if (!criteria.length) {
    criteria.push({
      id: 'criterion-clarity',
      title: 'Clarity and structure',
      description: 'The answer is organised, signposted, and easy to follow.',
      maxScore: Math.max(1, Math.round(totalMarks / 2)),
    }, {
      id: 'criterion-evidence',
      title: 'Evidence and reasoning',
      description: 'Claims are supported with reasons and relevant examples or stimuli.',
      maxScore: Math.max(1, totalMarks - Math.round(totalMarks / 2)),
    });
  }

  return {
    title: cleanText(stringField(record, 'title', 'name'), 200) || 'Custom practice paper',
    overview: cleanText(stringField(record, 'overview', 'summary', 'introduction'), 800) || undefined,
    sections,
    gradingScheme: { type: schemeType, totalMarks, criteria },
    media,
  };
}

export function normalizeGradingResult(
  raw: unknown,
  questions: { id: string; prompt: string; marks: number }[],
  criteria: GradingCriterion[],
): GradingResult {
  const record = asRecord(raw) ?? {};
  const clamp = (value: unknown, max: number) => {
    const score = Number(value);
    if (!Number.isFinite(score)) return 0;
    return Math.min(max, Math.max(0, Math.round(score * 10) / 10));
  };
  const rawPerQuestion = Array.isArray(record.perQuestion) ? record.perQuestion : Array.isArray(record.per_question) ? record.per_question : [];
  const byId = new Map<string, Record<string, unknown>>();
  for (const entry of rawPerQuestion) {
    const item = asRecord(entry);
    const id = item ? cleanText(stringField(item, 'questionId', 'question_id', 'id'), 80) : '';
    if (item && id) byId.set(id, item);
  }
  const perQuestion = questions.map((question, index) => {
    const item = byId.get(question.id) ?? asRecord(rawPerQuestion[index]);
    return {
      questionId: question.id,
      prompt: question.prompt,
      score: clamp(item?.score, question.marks),
      maxScore: question.marks,
      feedback: cleanText(stringField(item ?? {}, 'feedback', 'comment'), 800),
    };
  });
  const rawCriteria = Array.isArray(record.criteria) ? record.criteria : [];
  const criteriaById = new Map<string, Record<string, unknown>>();
  for (const entry of rawCriteria) {
    const item = asRecord(entry);
    const id = item ? cleanText(stringField(item, 'criterionId', 'criterion_id', 'id'), 80) : '';
    if (item && id) criteriaById.set(id, item);
  }
  const criterionResults = criteria.map(item => {
    const found = criteriaById.get(item.id) ?? {};
    return {
      criterionId: item.id,
      title: item.title,
      score: clamp(found.score, item.maxScore),
      maxScore: item.maxScore,
      evidence: cleanText(stringField(found, 'evidence', 'quote'), 600),
      nextStep: cleanText(stringField(found, 'nextStep', 'next_step', 'improvement'), 400),
    };
  });
  const maxScore = questions.reduce((sum, question) => sum + question.marks, 0);
  const totalScore = perQuestion.reduce((sum, item) => sum + item.score, 0);
  return {
    totalScore: Math.round(totalScore * 10) / 10,
    maxScore: clampMarks(record.maxScore, maxScore) === maxScore ? maxScore : maxScore,
    perQuestion,
    criteria: criterionResults,
    overallFeedback: cleanText(stringField(record, 'overallFeedback', 'overall_feedback', 'summary'), 1200),
    nextSteps: Array.isArray(record.nextSteps)
      ? record.nextSteps.filter((item): item is string => typeof item === 'string').map(item => item.trim().slice(0, 300)).filter(Boolean).slice(0, 5)
      : [],
  };
}

export function paperToMarkdown(paper: Paper): string {
  const lines: string[] = [`# ${paper.title}`];
  if (paper.overview) lines.push('', paper.overview);
  if (paper.media.length) {
    lines.push('', '## Stimuli and media');
    for (const item of paper.media) {
      lines.push(`\n### ${item.title} (${item.kind})`);
      if (item.kind === 'youtube' && item.url) lines.push(`Video: ${item.url}`);
      if (item.kind === 'image' && item.url && !item.url.startsWith('data:')) lines.push(`Image: ${item.url}`);
      if (item.kind === 'image' && item.altText) lines.push(`Alt text: ${item.altText}`);
      if (item.text) lines.push(item.text);
      if (item.caption) lines.push(`_${item.caption}_`);
      if (item.sourceName) lines.push(`Source: ${item.sourceName}`);
    }
  }
  for (const section of paper.sections) {
    lines.push('', `## ${section.title}`);
    if (section.instructions) lines.push(section.instructions);
    for (const question of section.questions) {
      lines.push('', `${question.prompt} [${question.marks} mark${question.marks === 1 ? '' : 's'}]`);
      if (question.skillName) lines.push(`_Skill focus: ${question.skillName}_`);
      for (const point of question.modelPoints) lines.push(`- Model point: ${point}`);
    }
  }
  lines.push('', '## Grading scheme');
  lines.push(`Total: ${paper.gradingScheme.totalMarks} marks (${paper.gradingScheme.type})`);
  for (const criterion of paper.gradingScheme.criteria) {
    lines.push(`- ${criterion.title} (max ${criterion.maxScore}): ${criterion.description}`);
  }
  return lines.join('\n');
}

/** Deterministic offline paper used by the sample preview (no Gemini). */
export function buildLocalDemoPaper(input: {
  title: string;
  topic: string;
  questionCount: number;
  skills: { id: string; name: string }[];
  stimuli: StimulusInput[];
  gradingSchemeType: GradingSchemeType;
}): Paper {
  const media = mapAiMediaFields([], input.stimuli);
  const count = Math.min(12, Math.max(1, Math.round(input.questionCount) || 5));
  const topic = cleanText(input.topic, 200) || 'your chosen motion';
  const stems = [
    'Explain the central issue in this motion and why reasonable people might disagree about it.',
    'Build one argument for the proposition. Support it with a reason and an impact.',
    'Respond to the strongest opposing point you can imagine. Where does it clash with yours?',
    'Use one stimulus above as evidence. Explain how it supports or challenges your case.',
    'Compare two impacts and explain which matters more, and why.',
    'Finish with a short concluding weighing: what should the judge remember most?',
  ];
  const questions: PaperQuestion[] = Array.from({ length: count }, (_, index) => ({
    id: `demo-q-${index + 1}`,
    prompt: stems[index % stems.length] + (index >= stems.length ? ` (Part ${index + 1} — develop the ${media[index]?.kind ?? 'text'} stimulus further.)` : ''),
    marks: 5,
    skillId: input.skills[index % Math.max(1, input.skills.length)]?.id ?? null,
    skillName: input.skills[index % Math.max(1, input.skills.length)]?.name ?? null,
    stimulusIds: media[index] ? [media[index].id] : [],
    media: media[index] ? [media[index]] : [],
    modelPoints: [],
  }));
  return {
    title: cleanText(input.title, 200) || 'Custom practice paper',
    overview: `A ${count}-question practice paper on “${topic}”. Sample preview — connected accounts generate this with AI.`,
    sections: [{ id: 'demo-section-1', title: 'Practice questions', instructions: 'Answer using the stimuli where they are linked. Your answer is graded playfully in preview; a mentor or AI grading gives the fuller picture.', questions }],
    gradingScheme: {
      type: input.gradingSchemeType,
      totalMarks: count * 5,
      criteria: [
        { id: 'criterion-clarity', title: 'Clarity and structure', description: 'Organised, signposted, easy to follow.', maxScore: count * 3 },
        { id: 'criterion-evidence', title: 'Evidence and reasoning', description: 'Claims supported with reasons and stimuli.', maxScore: count * 2 },
      ],
    },
    media,
  };
}

export function buildLocalDemoGrading(paper: Paper, answer: string): GradingResult {
  const questions = flattenQuestionIds(paper).map(question => ({ id: question.id, prompt: question.prompt, marks: question.marks }));
  const words = answer.trim().split(/\s+/).filter(Boolean).length;
  // Playful preview heuristic only — clearly labelled, never presented as a real grade elsewhere.
  const ratio = words >= 400 ? 0.85 : words >= 200 ? 0.7 : words >= 80 ? 0.5 : words > 0 ? 0.3 : 0;
  const raw = {
    overallFeedback: words
      ? `Preview estimate from answer length (${words} words). In a connected workspace, AI grading weighs your actual reasoning against each criterion.`
      : 'Write an answer below, then grade it to see the preview estimate.',
    nextSteps: ['Connect each claim to a stimulus or example.', 'Signpost where your answer changes direction.'],
    perQuestion: questions.map(question => ({
      questionId: question.id,
      score: Math.round(question.marks * ratio * 10) / 10,
      feedback: 'Preview feedback: build from a clear claim, then support it.',
    })),
    criteria: paper.gradingScheme.criteria.map(criterion => ({
      criterionId: criterion.id,
      score: Math.round(criterion.maxScore * ratio * 10) / 10,
      evidence: words ? 'Your preview answer was used as the only evidence here.' : '',
      nextStep: 'Add a signposted example for this criterion.',
    })),
  };
  return normalizeGradingResult(raw, questions, paper.gradingScheme.criteria);
}

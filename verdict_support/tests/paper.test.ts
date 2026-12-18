import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  buildLocalDemoGrading,
  buildLocalDemoPaper,
  mapAiMediaFields,
  normalizeGeneratedPaper,
  normalizeGradingResult,
  paperToMarkdown,
  parsePastedStimulus,
  parseYouTubeReference,
  stimulusToMedia,
  validateImageReference,
  type StimulusInput,
} from '../src/lib/paper.ts';

const youtubeStimulus: StimulusInput = {
  id: 'stimulus-video',
  kind: 'youtube',
  title: 'Opening statements',
  url: 'https://youtu.be/dQw4w9WgXcQ?t=1m30s',
  caption: 'Watch the first two minutes.',
};

test('youtube references parse across URL shapes and reject junk', () => {
  assert.equal(parseYouTubeReference('https://www.youtube.com/watch?v=dQw4w9WgXcQ')?.videoId, 'dQw4w9WgXcQ');
  assert.equal(parseYouTubeReference('https://youtu.be/dQw4w9WgXcQ?t=90')?.startSeconds, 90);
  assert.equal(parseYouTubeReference('https://www.youtube.com/shorts/dQw4w9WgXcQ')?.videoId, 'dQw4w9WgXcQ');
  assert.equal(parseYouTubeReference('https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=1m30s')?.startSeconds, 90);
  assert.equal(parseYouTubeReference('dQw4w9WgXcQ')?.embedUrl.includes('youtube-nocookie.com'), true);
  assert.equal(parseYouTubeReference('https://example.com/watch?v=dQw4w9WgXcQ'), null);
  assert.equal(parseYouTubeReference('https://www.youtube.com/watch?v=short'), null);
  assert.equal(parseYouTubeReference(''), null);
});

test('image references require https (or bounded clipboard data)', () => {
  assert.equal(validateImageReference('https://cdn.example.test/chart.png'), 'https://cdn.example.test/chart.png');
  assert.equal(validateImageReference('http://cdn.example.test/chart.png'), null);
  assert.equal(validateImageReference('javascript:alert(1)'), null);
  assert.match(validateImageReference('data:image/png;base64,iVBORw0KGgo=') ?? '', /^data:image\/png/);
  assert.equal(validateImageReference(`data:image/png;base64,${'A'.repeat(2_600_000)}`), null);
});

test('copy-paste parsing detects video, image, quote, table and passage', () => {
  assert.equal(parsePastedStimulus('https://youtu.be/dQw4w9WgXcQ')?.kind, 'youtube');
  const md = parsePastedStimulus('![Crowd at a rally](https://cdn.example.test/rally.jpg)');
  assert.equal(md?.kind, 'image');
  assert.equal(md?.altText, 'Crowd at a rally');
  assert.equal(parsePastedStimulus('https://cdn.example.test/chart.png')?.kind, 'image');
  assert.equal(parsePastedStimulus('"We must listen before we lead."')?.kind, 'quote');
  assert.equal(parsePastedStimulus('Topic\tVotes\nSchools\t42')?.kind, 'data-table');
  const passage = parsePastedStimulus('First line of a passage\nSecond line of evidence.');
  assert.equal(passage?.kind, 'text');
  assert.match(passage?.text ?? '', /Second line/);
  assert.equal(parsePastedStimulus('   '), null);
});

test('stimuli map to safe media fields', () => {
  const video = stimulusToMedia(youtubeStimulus);
  assert.equal(video?.kind, 'youtube');
  assert.equal(video?.videoId, 'dQw4w9WgXcQ');
  assert.match(video?.thumbnailUrl ?? '', /ytimg\.com\/vi\/dQw4w9WgXcQ/);
  assert.equal(stimulusToMedia({ id: 'x', kind: 'image', title: 'Bad', url: 'http://insecure.example.test/a.png' }), null);
  assert.equal(stimulusToMedia({ id: 'y', kind: 'text', title: 'Empty', text: '  ' }), null);
});

test('AI media fields are remapped defensively and user stimuli survive', () => {
  const mapped = mapAiMediaFields([
    { type: 'video', videoId: 'dQw4w9WgXcQ', title: 'Clip' },
    { kind: 'image', imageUrl: 'http://insecure.example.test/a.png', title: 'Dropped unsafe image' },
    { kind: 'image', url: 'https://cdn.example.test/b.png', alt: 'A chart' },
    { kind: 'text', content: 'A short stimulus passage.' },
    { kind: 'youtube', url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ' },
  ], [youtubeStimulus]);
  assert.equal(mapped.filter(item => item.kind === 'youtube').length, 1);
  assert.equal(mapped.some(item => item.kind === 'image' && item.url?.startsWith('https://')), true);
  assert.equal(mapped.some(item => item.kind === 'text'), true);
  assert.equal(mapped.some(item => item.id === 'stimulus-video'), true);
});

test('generated papers normalise sections, marks, media and schemes', () => {
  const paper = normalizeGeneratedPaper({
    title: 'Transport paper',
    media: [{ kind: 'youtube', videoUrl: 'https://youtu.be/dQw4w9WgXcQ', title: 'Clip' }],
    sections: [{
      title: 'Questions',
      questions: [
        { prompt: 'Explain one benefit of free public transport.', marks: 999, stimulusIds: ['stimulus-video'], media: [{ kind: 'text', text: 'Linked reading.' }] },
        { prompt: 'x', marks: 5 },
      ],
    }],
    gradingScheme: { type: 'rubric', criteria: [{ title: 'Reasoning', maxScore: 10, description: 'Clear chain of reasons.' }] },
  }, [youtubeStimulus]);
  assert.ok(paper);
  assert.equal(paper.sections[0].questions.length, 1);
  assert.equal(paper.sections[0].questions[0].marks, 50);
  assert.equal(paper.gradingScheme.totalMarks, 50);
  assert.equal(paper.gradingScheme.criteria[0].maxScore, 10);
  assert.equal(paper.sections[0].questions[0].media.some(item => item.kind === 'youtube'), true);
  assert.match(paperToMarkdown(paper), /Video: https:\/\/www\.youtube\.com\/watch\?v=dQw4w9WgXcQ/);
});

test('grading results clamp to available marks', () => {
  const result = normalizeGradingResult({
    perQuestion: [{ questionId: 'q1', score: 99, feedback: 'Generous.' }],
    criteria: [{ criterionId: 'c1', score: 99, evidence: 'Quote here.', nextStep: 'Sharpen.' }],
    overallFeedback: 'Good structure.',
    nextSteps: ['Use the stimulus in paragraph two.'],
  }, [{ id: 'q1', prompt: 'Explain…', marks: 5 }], [{ id: 'c1', title: 'Reasoning', description: '', maxScore: 10 }]);
  assert.equal(result.totalScore, 5);
  assert.equal(result.maxScore, 5);
  assert.equal(result.criteria[0].score, 10);
  assert.match(result.overallFeedback, /Good structure/);
});

test('offline demo paper and preview grading stay bounded', () => {
  const paper = buildLocalDemoPaper({
    title: 'Demo', topic: 'school start times', questionCount: 3,
    skills: [{ id: 's1', name: 'Argument' }], stimuli: [youtubeStimulus], gradingSchemeType: 'rubric',
  });
  assert.equal(paper.sections[0].questions.length, 3);
  assert.equal(paper.media[0].kind, 'youtube');
  const grading = buildLocalDemoGrading(paper, 'word '.repeat(120));
  assert.ok(grading.totalScore > 0 && grading.totalScore <= grading.maxScore);
});

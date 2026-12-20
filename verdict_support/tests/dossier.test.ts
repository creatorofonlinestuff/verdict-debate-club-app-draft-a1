import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  briefToTable, buildOfflineBrief, forgeArgument, parseAiBrief, parseYouTubeId, sanitizeClips, youTubeEmbedUrl,
} from '../src/lib/dossier.ts';

test('YouTube links of every common shape resolve to an id', () => {
  assert.equal(parseYouTubeId('https://www.youtube.com/watch?v=dQw4w9WgXcQ'), 'dQw4w9WgXcQ');
  assert.equal(parseYouTubeId('https://youtu.be/dQw4w9WgXcQ?t=10'), 'dQw4w9WgXcQ');
  assert.equal(parseYouTubeId('https://www.youtube.com/embed/dQw4w9WgXcQ'), 'dQw4w9WgXcQ');
  assert.equal(parseYouTubeId('https://youtube.com/shorts/dQw4w9WgXcQ'), 'dQw4w9WgXcQ');
  assert.equal(parseYouTubeId('dQw4w9WgXcQ'), 'dQw4w9WgXcQ');
  assert.equal(parseYouTubeId('https://example.com/watch?v=dQw4w9WgXcQ'), null);
  assert.equal(parseYouTubeId('not a link'), null);
});

test('embeds use the privacy-preserving nocookie host', () => {
  assert.equal(youTubeEmbedUrl('dQw4w9WgXcQ'), 'https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ?rel=0&modestbranding=1');
});

test('offline briefs are balanced and deterministic', () => {
  const first = buildOfflineBrief('This House would regulate AI in schools');
  const second = buildOfflineBrief('This House would regulate AI in schools');
  assert.deepEqual(first, second);
  assert.equal(first.proposition.length, 3);
  assert.equal(first.opposition.length, 3);
  assert.equal(first.generatedBy, 'offline');
  assert.ok(first.weighing.length > 20);
  assert.notEqual(first.proposition[0], first.opposition[0]);
});

test('AI briefs parse the structured reply format', () => {
  const reply = [
    'PROP:',
    '- Rules protect people who cannot bargain.',
    '- A default is easier to enforce than case-by-case judgement.',
    'OPP:',
    '- Compliance costs hit small actors hardest.',
    '- Enforcement capacity decides whether the rule is real.',
    'WEIGH: Compare certainty of the harm with reversibility of the fix.',
  ].join('\n');
  const brief = parseAiBrief('This House would do the thing', reply);
  assert.ok(brief);
  assert.equal(brief.generatedBy, 'ai');
  assert.equal(brief.proposition.length, 2);
  assert.equal(brief.opposition.length, 2);
  assert.match(brief.weighing, /reversibility/);
});

test('unstructured AI prose is rejected rather than half-rendered', () => {
  assert.equal(parseAiBrief('motion', 'Great question! Here are some thoughts...'), null);
});

test('the comparative table pairs proposition and opposition evidence', () => {
  const brief = buildOfflineBrief('This House would fund public transport');
  const table = briefToTable(brief);
  assert.equal(table.length, 4);
  assert.ok(table.every(row => row.criterion.length > 0 && row.proposition.length > 0 && row.opposition.length > 0));
});

test('forging a constructive splits an excerpt into claim, warrant and impact', () => {
  const forged = forgeArgument('School start times are too early. Sleep research links early starts to worse attention. Students would learn more from a later start.', { side: 'proposition', kind: 'constructive' });
  assert.ok(forged);
  assert.equal(forged.claim, 'School start times are too early.');
  assert.match(forged.warrant, /Sleep research/);
  assert.match(forged.impact, /learn more/);
  assert.equal(forged.kind, 'constructive');
});

test('forging a rebuttal reframes the first sentence and handles single sentences', () => {
  const forged = forgeArgument('The cost argument assumes fixed budgets.', { side: 'opposition', kind: 'rebuttal', topic: 'school funding' });
  assert.ok(forged);
  assert.match(forged.claim, /^Even on their own terms/);
  assert.match(forged.impact, /school funding/);
  assert.equal(forged.side, 'opposition');
});

test('empty excerpts cannot be forged', () => {
  assert.equal(forgeArgument('   '), null);
});

test('clip lists are sanitised and capped', () => {
  const clips = sanitizeClips([
    { id: 'one', title: 'Debate clip', videoId: 'dQw4w9WgXcQ', note: 'Opening' },
    { title: 'Broken', videoId: 'short' },
    'nonsense',
  ]);
  assert.equal(clips.length, 1);
  assert.equal(clips[0].videoId, 'dQw4w9WgXcQ');
  assert.equal(sanitizeClips(undefined).length, 0);
});

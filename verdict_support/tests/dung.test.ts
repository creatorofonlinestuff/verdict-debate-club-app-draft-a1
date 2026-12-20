import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  argumentStatuses, groundedExtension, isAdmissible, isConflictFree, normalizeFramework, preferredExtensions, summarizeFramework,
} from '../src/lib/dung.ts';

const frame = (arguments_: string[], attacks: [string, string][]) => normalizeFramework({ arguments: arguments_, attacks });

test('grounded extension is the least fixed point', () => {
  // a -> b -> c: a and c are in, b is out.
  const framework = frame(['a', 'b', 'c'], [['a', 'b'], ['b', 'c']]);
  assert.deepEqual(groundedExtension(framework), ['a', 'c']);
  assert.deepEqual(argumentStatuses(framework), { a: 'in', b: 'out', c: 'in' });
});

test('a mutual attack leaves both arguments undecided', () => {
  const framework = frame(['a', 'b'], [['a', 'b'], ['b', 'a']]);
  assert.deepEqual(groundedExtension(framework), []);
  assert.deepEqual(preferredExtensions(framework).map(extension => extension.join(',')).sort(), ['a', 'b']);
  assert.deepEqual(argumentStatuses(framework), { a: 'undecided', b: 'undecided' });
});

test('an odd attack cycle only admits the empty set', () => {
  const framework = frame(['a', 'b', 'c'], [['a', 'b'], ['b', 'c'], ['c', 'a']]);
  assert.deepEqual(groundedExtension(framework), []);
  // No singleton is defended in a 3-cycle, so the empty set is the only admissible set.
  assert.deepEqual(preferredExtensions(framework), [[]]);
});

test('self-attacking arguments never join an extension', () => {
  const framework = frame(['a', 'b'], [['a', 'a'], ['a', 'b']]);
  assert.deepEqual(groundedExtension(framework), []);
  for (const extension of preferredExtensions(framework)) assert.ok(!extension.includes('a'));
});

test('admissibility requires conflict-freedom and defence', () => {
  const framework = frame(['a', 'b', 'c'], [['a', 'b'], ['b', 'c']]);
  assert.equal(isConflictFree(framework, ['a', 'c']), true);
  assert.equal(isConflictFree(framework, ['a', 'b']), false);
  assert.equal(isAdmissible(framework, ['a', 'c']), true);
  assert.equal(isAdmissible(framework, ['c']), false);
});

test('normalisation drops unknown endpoints and duplicate attacks', () => {
  const framework = normalizeFramework({ arguments: ['a', 'a', 'b'], attacks: [['a', 'b'], ['a', 'b'], ['ghost', 'a'], ['a', 'ghost']] });
  assert.deepEqual(framework.arguments, ['a', 'b']);
  assert.deepEqual(framework.attacks, [['a', 'b']]);
});

test('summary reports counts and exactness', () => {
  const summary = summarizeFramework(frame(['a', 'b'], [['a', 'b']]));
  assert.equal(summary.arguments, 2);
  assert.equal(summary.attacks, 1);
  assert.equal(summary.exact, true);
  assert.deepEqual(summary.grounded, ['a']);
});

test('large frameworks fall back to the grounded extension instead of exploding', () => {
  const arguments_ = Array.from({ length: 20 }, (_, index) => `a${index}`);
  const attacks: [string, string][] = arguments_.slice(0, -1).map((name, index) => [name, arguments_[index + 1]]);
  const framework = frame(arguments_, attacks);
  const preferred = preferredExtensions(framework);
  assert.equal(preferred.length, 1);
  assert.deepEqual(preferred[0], groundedExtension(framework));
});

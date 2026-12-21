import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  MAX_EXACT_ARGUMENTS, admissibleSetMasks, argumentStrengthRanking, attackedMask, bitCount,
  characteristicFunction, completeExtensionMasks, decodeFramework, encodeFramework, extensionArguments,
  fullMask, groundedExtension, hCategorizer, isConflictFreeMask, lowestBitIndex, preferredExtensionMasks,
  stableExtensionMasks, summarizeSemantics,
} from '../src/lib/math/argumentSemantics.ts';

const framework = (argumentsList: string[], attacks: [string, string][]) => encodeFramework({ arguments: argumentsList, attacks });
const maskOf = (names: string[], extension: string[]) => names.reduce((mask, name, index) => extension.includes(name) ? (mask | (1 << index)) >>> 0 : mask, 0);

test('encoding round-trips arguments and attacks into CSR', () => {
  const encoded = framework(['a', 'b', 'c'], [['a', 'b'], ['b', 'c'], ['c', 'b'], ['a', 'b']]);
  assert.deepEqual(decodeFramework(encoded).arguments, ['a', 'b', 'c']);
  assert.deepEqual(decodeFramework(encoded).attacks, [['a', 'b'], ['b', 'c'], ['c', 'b']]);
  assert.equal(encoded.r.length, 4);
  assert.equal(encoded.rr.length, 4);
  assert.equal(encoded.r.at(-1), 3);
  assert.equal(encoded.rr.at(-1), 3);
  assert.ok(encoded.m && encoded.am);
});

test('reverse CSR lists exactly the attackers of each node', () => {
  const encoded = framework(['a', 'b', 'c'], [['a', 'c'], ['b', 'c']]);
  const c = encoded.id.indexOf('c');
  const attackers = encoded.ra.slice(encoded.rr[c], encoded.rr[c + 1]);
  assert.deepEqual(attackers.map(index => encoded.id[index]), ['a', 'b']);
});

test('mask helpers agree with the CSR adjacency', () => {
  const encoded = framework(['a', 'b', 'c'], [['a', 'b'], ['b', 'c']]);
  assert.equal(attackedMask(encoded, maskOf(encoded.id, ['a'])), maskOf(encoded.id, ['b']));
  assert.equal(attackedMask(encoded, maskOf(encoded.id, ['a', 'b'])), maskOf(encoded.id, ['b', 'c']));
  assert.equal(attackedMask(encoded, 0), 0);
  assert.equal(bitCount(0b1011), 3);
  assert.equal(lowestBitIndex(0b1000), 3);
  assert.equal(fullMask(3), 0b111);
});

test('grounded extension keeps an unattacked root', () => {
  const result = groundedExtension(framework(['a'], []));
  assert.deepEqual(result.extension, ['a']);
  assert.equal(result.converged, true);
  assert.equal(result.exact, true);
});

test('grounded extension alternates along an attack chain', () => {
  const result = groundedExtension(framework(['a', 'b', 'c'], [['a', 'b'], ['b', 'c']]));
  assert.deepEqual(result.extension, ['a', 'c']);
});

test('grounded extension is empty for a mutual attack cycle', () => {
  assert.deepEqual(groundedExtension(framework(['a', 'b'], [['a', 'b'], ['b', 'a']])).extension, []);
});

test('grounded extension defends and reinstates', () => {
  // a attacks b, b attacks c, c attacks b: b is defeated, c is reinstated.
  const result = groundedExtension(framework(['a', 'b', 'c'], [['a', 'b'], ['b', 'c'], ['c', 'b']]));
  assert.deepEqual(result.extension, ['a', 'c']);
});

test('a self-attacking argument never enters the grounded extension', () => {
  assert.deepEqual(groundedExtension(framework(['a'], [['a', 'a']])).extension, []);
});

test('the characteristic function defends exactly what the set attacks', () => {
  const encoded = framework(['a', 'b'], [['a', 'b']]);
  assert.equal(characteristicFunction(encoded, maskOf(encoded.id, ['a'])), maskOf(encoded.id, ['a']));
  assert.equal(characteristicFunction(encoded, 0), maskOf(encoded.id, ['a']));
  assert.equal(characteristicFunction(encoded, maskOf(encoded.id, ['b'])), maskOf(encoded.id, ['a']));
});

test('the characteristic function is monotone', () => {
  // d attacks both a and c, which in turn attack b: {d} defends b.
  const encoded = framework(['a', 'b', 'c', 'd'], [['a', 'b'], ['c', 'b'], ['d', 'a'], ['d', 'c']]);
  const empty = characteristicFunction(encoded, 0);
  const withD = characteristicFunction(encoded, maskOf(encoded.id, ['d']));
  const withAD = characteristicFunction(encoded, maskOf(encoded.id, ['a', 'd']));
  assert.equal(empty & ~withD, 0);
  assert.equal(withD & ~withAD, 0);
  assert.ok(withD & maskOf(encoded.id, ['b']), 'both attackers covered defends b');
});

test('the grounded extension is the least fixed point of F', () => {
  const encoded = framework(['a', 'b', 'c', 'd'], [['a', 'b'], ['b', 'c'], ['c', 'b'], ['d', 'c']]);
  const grounded = groundedExtension(encoded);
  assert.equal(characteristicFunction(encoded, grounded.mask), grounded.mask);
  assert.ok(admissibleSetMasks(encoded).masks.includes(grounded.mask), 'grounded is admissible');
  assert.ok(completeExtensionMasks(encoded).masks.includes(grounded.mask), 'grounded is complete');
  assert.ok(completeExtensionMasks(encoded).masks.every(mask => (mask & grounded.mask) === grounded.mask), 'grounded is contained in every complete extension');
});

test('conflict-free and admissible sets behave on a two-cycle', () => {
  const encoded = framework(['a', 'b'], [['a', 'b'], ['b', 'a']]);
  assert.equal(isConflictFreeMask(encoded, maskOf(encoded.id, ['a', 'b'])), false);
  assert.equal(isConflictFreeMask(encoded, maskOf(encoded.id, ['a'])), true);
  const admissible = admissibleSetMasks(encoded);
  assert.deepEqual(admissible.masks, [0, 1, 2], 'each singleton defends itself by attacking the other');
  assert.deepEqual(preferredExtensionMasks(encoded).masks, [1, 2]);
});

test('an unattacked argument is the unique preferred extension of a chain', () => {
  const encoded = framework(['a', 'b'], [['a', 'b']]);
  const preferred = preferredExtensionMasks(encoded);
  assert.equal(preferred.exact, true);
  assert.deepEqual(extensionArguments(encoded, preferred.masks), [['a']]);
});

test('a three-cycle has only the empty preferred extension', () => {
  const encoded = framework(['a', 'b', 'c'], [['a', 'b'], ['b', 'c'], ['c', 'a']]);
  assert.deepEqual(extensionArguments(encoded, preferredExtensionMasks(encoded).masks), [[]]);
});

test('complete extensions are admissible closed sets', () => {
  const encoded = framework(['a', 'b'], [['a', 'b']]);
  assert.deepEqual(extensionArguments(encoded, completeExtensionMasks(encoded).masks), [['a']]);
  const cycle = framework(['a', 'b'], [['a', 'b'], ['b', 'a']]);
  assert.deepEqual(extensionArguments(cycle, completeExtensionMasks(cycle).masks), [[], ['a'], ['b']]);
});

test('stable extensions cover what they do not contain', () => {
  const chain = framework(['a', 'b'], [['a', 'b']]);
  assert.deepEqual(extensionArguments(chain, stableExtensionMasks(chain).masks), [['a']]);
  const cycle = framework(['a', 'b'], [['a', 'b'], ['b', 'a']]);
  assert.deepEqual(extensionArguments(cycle, stableExtensionMasks(cycle).masks), [['a'], ['b']]);
});

test('H-categorizer values a simple attack chain', () => {
  const result = hCategorizer(framework(['a', 'b', 'c'], [['a', 'b'], ['b', 'c']]));
  assert.equal(result.converged, true);
  assert.equal(result.values.a, 1);
  assert.equal(result.values.b, 0.5);
  assert.ok(result.values.c > 0.6 && result.values.c < 0.7);
});

test('H-categorizer converges on a mutual attack cycle to the golden ratio value', () => {
  const result = hCategorizer(framework(['a', 'b'], [['a', 'b'], ['b', 'a']]));
  assert.equal(result.converged, true);
  assert.ok(Math.abs(result.values.a - 0.618034) < 1e-4, `got ${result.values.a}`);
  assert.ok(Math.abs(result.values.b - 0.618034) < 1e-4);
});

test('H-categorizer handles a self-attack', () => {
  const result = hCategorizer(framework(['a'], [['a', 'a']]));
  assert.ok(Math.abs(result.values.a - 0.618034) < 1e-4);
});

test('an added attack can only lower a target value', () => {
  const before = hCategorizer(framework(['a', 'b'], [['a', 'b']])).values.b;
  const after = hCategorizer(framework(['a', 'b', 'c'], [['a', 'b'], ['c', 'b']])).values.b;
  assert.ok(after < before, `${after} should be below ${before}`);
});

test('H-categorizer respects argument weights', () => {
  const encoded = framework(['a', 'b'], [['a', 'b']]);
  const result = hCategorizer(encoded, { weights: { a: 2 } });
  assert.equal(result.values.a, 2);
  assert.ok(Math.abs(result.values.b - 1 / 3) < 1e-6);
});

test('strength ranking is deterministic and sorted', () => {
  const encoded = framework(['a', 'b', 'c'], [['a', 'b'], ['c', 'b']]);
  const ranking = argumentStrengthRanking(encoded, hCategorizer(encoded).values);
  assert.deepEqual(ranking.map(row => row.argument), ['a', 'c', 'b']);
  assert.ok(ranking[0].strength >= ranking.at(-1)!.strength);
});

test('summary reports extension counts and the strongest arguments', () => {
  const summary = summarizeSemantics(framework(['a', 'b', 'c'], [['a', 'b'], ['b', 'c']]));
  assert.equal(summary.arguments, 3);
  assert.equal(summary.attacks, 2);
  assert.deepEqual(summary.grounded, ['a', 'c']);
  assert.equal(summary.exact, true);
  assert.ok(summary.preferred >= 1);
  assert.equal(summary.hcategorizerTop[0], 'a');
});

test('exact enumeration stops at the documented cap but grounded still runs', () => {
  const names = Array.from({ length: MAX_EXACT_ARGUMENTS + 1 }, (_, index) => `arg-${index}`);
  const attacks = names.slice(0, -1).map((name, index) => [name, names[index + 1]] as [string, string]);
  const encoded = framework(names, attacks);
  assert.equal(admissibleSetMasks(encoded).exact, false);
  assert.equal(preferredExtensionMasks(encoded).exact, false);
  assert.equal(groundedExtension(encoded).extension.length, Math.ceil(names.length / 2));
});

test('frameworks wider than one machine word still compute grounded via CSR', () => {
  const names = Array.from({ length: 31 }, (_, index) => `wide-${index}`);
  const attacks = names.slice(0, -1).map((name, index) => [name, names[index + 1]] as [string, string]);
  const encoded = framework(names, attacks);
  assert.equal(encoded.m, undefined, 'no 32-bit masks beyond the word limit');
  const grounded = groundedExtension(encoded);
  assert.equal(grounded.exact, false);
  assert.equal(grounded.extension[0], 'wide-0');
  assert.equal(grounded.extension.length, 16);
  assert.throws(() => attackedMask(encoded, 1), /at most 30 arguments/);
});

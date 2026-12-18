import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  CUSTOM_PALETTES_STORAGE_KEY,
  PALETTE_STORAGE_KEY,
  applyPaletteToDocument,
  contrastRatio,
  deriveThemeTokens,
  generatePalette,
  parseAiPalette,
  parsePaletteCatalog,
  parseStoredPalettes,
  readStoredPalette,
  type PaletteDefinition,
} from '../src/lib/palette-generator.ts';

const here = path.dirname(fileURLToPath(import.meta.url));
const catalog = parsePaletteCatalog(JSON.parse(readFileSync(path.resolve(here, '../src/styles/palettes.json'), 'utf8')));

test('the palette catalog contains the ten seeded Figma palettes', () => {
  assert.equal(catalog.length, 10);
  assert.equal(new Set(catalog.map(palette => palette.id)).size, 10);
  for (const palette of catalog) {
    assert.match(palette.colors.join(','), /^(#[0-9A-F]{6},){3}#[0-9A-F]{6}$/);
    assert.equal(new Set(palette.colors).size, 4, `${palette.name} should have four distinct colours`);
  }
});

test('every catalog and generated palette derives WCAG AA readable tokens', () => {
  const pairs = [
    ['ink', 'canvas', 4.5],
    ['ink', 'surface', 4.5],
    ['muted', 'surface', 4.5],
    ['brand-strong', 'surface', 4.5],
    ['brand-strong', 'surface-soft', 4.5],
  ] as const;
  const palettes = [...catalog, ...Array.from({ length: 200 }, (_, index) => generatePalette(`contrast seed ${index}`))];
  for (const palette of palettes) {
    const tokens = deriveThemeTokens(palette);
    for (const [foreground, background, minimum] of pairs) {
      const ratio = contrastRatio(tokens[foreground], tokens[background]);
      assert.ok(ratio >= minimum, `${palette.name}: ${foreground} on ${background} is ${ratio.toFixed(2)}:1 (needs ${minimum}:1)`);
    }
  }
});

test('the local palette generator is deterministic and produces distinct palettes', () => {
  const first = generatePalette('quiet forest final');
  assert.deepEqual(generatePalette('quiet forest final'), first);
  assert.notEqual(generatePalette('neon city opener').id, first.id);
  const ids = new Set(Array.from({ length: 100 }, (_, index) => generatePalette(`seed ${index}`).id));
  assert.ok(ids.size >= 90, `expected mostly unique ids, got ${ids.size}`);
  assert.equal(first.colors.length, 4);
});

test('AI palettes are strictly validated', () => {
  const accepted = parseAiPalette({ name: 'Coastal Calm', colors: ['#0B1F33', '#1F4E79', '#3E92CC', '#E8F1F8'] });
  assert.ok(accepted);
  assert.equal(accepted.source, 'ai');
  assert.equal(accepted.colors[0], '#0B1F33');
  assert.equal(parseAiPalette({ name: 'bad', colors: ['red', '#000000', '#FFFFFF', '#123456'] }), null);
  assert.equal(parseAiPalette({ name: 'short', colors: ['#000000'] }), null);
  assert.equal(parseAiPalette(null), null);
  assert.equal(parseAiPalette('nope'), null);
});

test('catalog parsing rejects malformed and duplicate entries', () => {
  const parsed = parsePaletteCatalog({ palettes: [
    { id: 'ok', name: 'Ok', colors: ['#000000', '#111111', '#EEEEEE', '#FFFFFF'] },
    { id: 'ok', name: 'Duplicate', colors: ['#000000', '#111111', '#EEEEEE', '#FFFFFF'] },
    { id: 'bad-hex', name: 'Bad', colors: ['#000000', 'nope', '#EEEEEE', '#FFFFFF'] },
    { id: 'short', name: 'Short', colors: ['#000000'] },
  ] });
  assert.deepEqual(parsed.map(palette => palette.id), ['ok']);
  assert.deepEqual(parsePaletteCatalog('not a catalog'), []);
});

test('applying a palette sets and clears the semantic tokens', () => {
  const properties = new Map<string, string>();
  const dataset: Record<string, string | undefined> = {};
  const root = {
    style: {
      setProperty: (name: string, value: string) => { properties.set(name, value); },
      removeProperty: (name: string) => { properties.delete(name); },
    },
    dataset,
  };
  applyPaletteToDocument(catalog[0], root);
  assert.equal(properties.get('--canvas'), deriveThemeTokens(catalog[0]).canvas);
  assert.equal(dataset.palette, catalog[0].id);
  applyPaletteToDocument(null, root);
  assert.equal(properties.size, 0);
  assert.equal(dataset.palette, undefined);
});

test('stored palette selection resolves catalog and custom palettes', () => {
  const custom: PaletteDefinition = { id: 'custom-one', name: 'Custom One', source: 'generated', colors: ['#101010', '#303030', '#AAAAAA', '#F5F5F5'] };
  const map = new Map<string, string>([
    [PALETTE_STORAGE_KEY, 'custom-one'],
    [CUSTOM_PALETTES_STORAGE_KEY, JSON.stringify([custom])],
  ]);
  const storage = { getItem: (key: string) => map.get(key) ?? null };
  assert.equal(readStoredPalette(catalog, storage)?.id, 'custom-one');
  map.set(PALETTE_STORAGE_KEY, catalog[2].id);
  assert.equal(readStoredPalette(catalog, storage)?.id, catalog[2].id);
  map.set(PALETTE_STORAGE_KEY, 'missing');
  assert.equal(readStoredPalette(catalog, storage), null);
  assert.deepEqual(parseStoredPalettes('garbage'), []);
});

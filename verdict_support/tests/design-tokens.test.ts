import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const src = path.resolve(here, '../src');
const read = (relative: string) => readFileSync(path.join(src, relative), 'utf8');

type Rgb = [number, number, number];

function parseHex(value: string): Rgb {
  const match = value.trim().match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i);
  assert.ok(match, `Expected a hex color, received: ${value}`);
  const digits = match[1].length === 3
    ? [...match[1]].map(character => character + character).join('')
    : match[1];
  return [
    parseInt(digits.slice(0, 2), 16),
    parseInt(digits.slice(2, 4), 16),
    parseInt(digits.slice(4, 6), 16),
  ];
}

function channel(value: number): number {
  const normalized = value / 255;
  return normalized <= 0.04045
    ? normalized / 12.92
    : ((normalized + 0.055) / 1.055) ** 2.4;
}

function luminance(rgb: Rgb): number {
  return 0.2126 * channel(rgb[0]) + 0.7152 * channel(rgb[1]) + 0.0722 * channel(rgb[2]);
}

function contrast(foreground: string, background: string): number {
  const first = luminance(parseHex(foreground));
  const second = luminance(parseHex(background));
  const lighter = Math.max(first, second);
  const darker = Math.min(first, second);
  return (lighter + 0.05) / (darker + 0.05);
}

function declarations(css: string): Map<string, string> {
  const result = new Map<string, string>();
  const cleaned = css.replace(/\/\*[\s\S]*?\*\//g, '');
  for (const match of cleaned.matchAll(/(--[a-z0-9-]+)\s*:\s*([^;]+);/gi)) {
    result.set(match[1], match[2].trim());
  }
  return result;
}

function themeMap(css: string): Map<string, Map<string, string>> {
  const themes = new Map<string, Map<string, string>>();
  const cleaned = css.replace(/\/\*[\s\S]*?\*\//g, '');
  for (const match of cleaned.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const theme = match[1].match(/data-theme="([a-z]+)"/)?.[1] ?? 'garden';
    const values = themes.get(theme) ?? new Map<string, string>();
    for (const [key, value] of declarations(match[2])) {
      values.set(key, value);
    }
    themes.set(theme, values);
  }
  return themes;
}

const themes = themeMap(read('styles/themes.css'));
const tokens = declarations(read('styles/tokens.css'));

test('every theme defines the core semantic palette', () => {
  const required = [
    'canvas', 'surface', 'surface-raised', 'surface-soft', 'field', 'ink', 'muted', 'line',
    'brand', 'brand-strong', 'accent', 'accent-soft', 'deep', 'success-bg', 'error-bg',
  ];
  assert.deepEqual([...themes.keys()].sort(), ['dusk', 'espresso', 'garden', 'linen', 'parchment', 'rose', 'velvet']);
  for (const [name, theme] of themes) {
    for (const key of required) {
      assert.ok(theme.get(`--${key}`), `Theme ${name} is missing --${key}`);
    }
  }
});

test('text and brand colors meet WCAG AA on every theme surface', () => {
  const pairs = [
    ['body text on canvas', '--ink', '--canvas', 4.5],
    ['body text on surface', '--ink', '--surface', 4.5],
    ['muted text on surface', '--muted', '--surface', 4.5],
    ['brand text on surface', '--brand-strong', '--surface', 4.5],
    ['brand text on soft surface', '--brand-strong', '--surface-soft', 4.5],
  ] as const;

  for (const [name, theme] of themes) {
    for (const [label, foreground, background, minimum] of pairs) {
      const ratio = contrast(theme.get(foreground)!, theme.get(background)!);
      assert.ok(ratio >= minimum, `${name}: ${label} is ${ratio.toFixed(2)}:1 (needs ${minimum}:1)`);
    }
  }
});

test('status feedback colors meet WCAG AA on every theme', () => {
  const successText = tokens.get('--vs-color-success-text')!;
  const dangerText = tokens.get('--vs-color-danger-text')!;
  const warningText = tokens.get('--vs-color-warning-text')!;
  const warningSurface = tokens.get('--vs-color-warning-surface')!;

  for (const [name, theme] of themes) {
    const success = contrast(successText, theme.get('--success-bg')!);
    const danger = contrast(dangerText, theme.get('--error-bg')!);
    const warning = contrast(warningText, warningSurface);
    assert.ok(success >= 4.5, `${name}: success text is ${success.toFixed(2)}:1`);
    assert.ok(danger >= 4.5, `${name}: danger text is ${danger.toFixed(2)}:1`);
    assert.ok(warning >= 4.5, `${name}: warning text is ${warning.toFixed(2)}:1`);
  }
});

test('every --vs-* token used by the new layers is defined', () => {
  const layerFiles = [
    'styles/base.css',
    'styles/layout.css',
    'styles/components.css',
    'styles/motion-generator.css',
    'styles/greeting.css',
    'styles/board-studio.css',
    'styles/flow-lab.css',
    'styles/test-lab.css',
    'styles/guest-access.css',
    'styles/admin-dashboard.css',
    'styles/states.css',
    'styles/papertrail.css',
    'styles/arena.css',
    'styles/dossier.css',
    'styles/rbac.css',
    'styles/auth.css',
    'styles/appearance.css',
    'styles/tournament.css',
  ];
  const css = layerFiles.map(read).join('\n');
  const defined = new Set(
    [...read('styles/tokens.css').matchAll(/(--vs-[a-z0-9-]+)\s*:/g)].map(match => match[1]),
  );
  const used = new Set([...css.matchAll(/var\((--vs-[a-z0-9-]+)/g)].map(match => match[1]));
  for (const token of used) {
    assert.ok(defined.has(token), `Undefined token: ${token}`);
  }
});

test('tokens are declared exactly once', () => {
  const names = [...read('styles/tokens.css').matchAll(/(--vs-[a-z0-9-]+)\s*:/g)].map(match => match[1]);
  assert.equal(new Set(names).size, names.length);
});

test('the Papertrail skin replaces the legacy stylesheets', () => {
  assert.equal(existsSync(path.join(src, 'styles.css')), false, 'legacy styles.css still exists');
  assert.equal(existsSync(path.join(src, 'comfort.css')), false, 'legacy comfort.css still exists');
  assert.ok(read('styles/papertrail.css').includes('Papertrail'), 'the skin should identify its design language');
  assert.ok(read('styles/index.css').includes('./papertrail.css'), 'index.css should import the skin');
});
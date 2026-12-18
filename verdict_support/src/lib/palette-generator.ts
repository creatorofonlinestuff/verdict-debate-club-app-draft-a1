export type PaletteColorTuple = [string, string, string, string];
export type PaletteSource = 'figma' | 'curated' | 'generated' | 'ai';

export interface PaletteDefinition {
  id: string;
  name: string;
  source: PaletteSource;
  colors: PaletteColorTuple;
  tags?: string[];
}

export interface ThemeTokens {
  canvas: string;
  surface: string;
  'surface-raised': string;
  'surface-soft': string;
  field: string;
  ink: string;
  muted: string;
  line: string;
  brand: string;
  'brand-strong': string;
  accent: string;
  'accent-soft': string;
  deep: string;
  'success-bg': string;
  'error-bg': string;
}

export const THEME_TOKEN_NAMES = [
  'canvas', 'surface', 'surface-raised', 'surface-soft', 'field', 'ink', 'muted', 'line',
  'brand', 'brand-strong', 'accent', 'accent-soft', 'deep', 'success-bg', 'error-bg',
] as const;

export interface Rgb {
  r: number;
  g: number;
  b: number;
}

const HEX_PATTERN = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i;
const SOURCES: PaletteSource[] = ['figma', 'curated', 'generated', 'ai'];

export function parseHexColor(value: string): Rgb | null {
  const match = HEX_PATTERN.exec(String(value ?? '').trim());
  if (!match) return null;
  const digits = match[1].length === 3 ? [...match[1]].map(character => character + character).join('') : match[1];
  return {
    r: parseInt(digits.slice(0, 2), 16),
    g: parseInt(digits.slice(2, 4), 16),
    b: parseInt(digits.slice(4, 6), 16),
  };
}

export function normalizeHex(value: string): string | null {
  const rgb = parseHexColor(value);
  return rgb ? toHex(rgb) : null;
}

export function toHex({ r, g, b }: Rgb): string {
  const clamp = (channel: number) => Math.round(Math.min(255, Math.max(0, channel))).toString(16).padStart(2, '0');
  return `#${clamp(r)}${clamp(g)}${clamp(b)}`.toUpperCase();
}

function linearChannel(value: number): number {
  const normalized = value / 255;
  return normalized <= 0.04045 ? normalized / 12.92 : ((normalized + 0.055) / 1.055) ** 2.4;
}

export function relativeLuminance(rgb: Rgb): number {
  return 0.2126 * linearChannel(rgb.r) + 0.7152 * linearChannel(rgb.g) + 0.0722 * linearChannel(rgb.b);
}

export function contrastRatio(foreground: string, background: string): number {
  const first = parseHexColor(foreground);
  const second = parseHexColor(background);
  if (!first || !second) return 1;
  const lighter = Math.max(relativeLuminance(first), relativeLuminance(second));
  const darker = Math.min(relativeLuminance(first), relativeLuminance(second));
  return (lighter + 0.05) / (darker + 0.05);
}

export function mixColors(from: string, to: string, weight: number): string {
  const a = parseHexColor(from);
  const b = parseHexColor(to);
  if (!a || !b) return from;
  const w = Math.min(1, Math.max(0, weight));
  return toHex({ r: a.r + (b.r - a.r) * w, g: a.g + (b.g - a.g) * w, b: a.b + (b.b - a.b) * w });
}

export function ensureContrast(foreground: string, background: string, minimum = 4.5): string {
  let rgb = parseHexColor(foreground) ?? { r: 0, g: 0, b: 0 };
  const backgroundLuminance = relativeLuminance(parseHexColor(background) ?? { r: 255, g: 255, b: 255 });
  const lighten = backgroundLuminance < 0.5;
  for (let step = 0; step < 40 && contrastRatio(toHex(rgb), background) < minimum; step += 1) {
    rgb = lighten
      ? { r: rgb.r + (255 - rgb.r) * 0.16, g: rgb.g + (255 - rgb.g) * 0.16, b: rgb.b + (255 - rgb.b) * 0.16 }
      : { r: rgb.r * 0.84, g: rgb.g * 0.84, b: rgb.b * 0.84 };
  }
  const result = toHex(rgb);
  if (contrastRatio(result, background) >= minimum) return result;
  return lighten ? '#FFFFFF' : '#000000';
}

export function rgbToHsl({ r, g, b }: Rgb): { h: number; s: number; l: number } {
  const red = r / 255;
  const green = g / 255;
  const blue = b / 255;
  const maximum = Math.max(red, green, blue);
  const minimum = Math.min(red, green, blue);
  const lightness = (maximum + minimum) / 2;
  if (maximum === minimum) return { h: 0, s: 0, l: lightness };
  const delta = maximum - minimum;
  const saturation = lightness > 0.5 ? delta / (2 - maximum - minimum) : delta / (maximum + minimum);
  let hue: number;
  if (maximum === red) hue = ((green - blue) / delta + (green < blue ? 6 : 0)) / 6;
  else if (maximum === green) hue = ((blue - red) / delta + 2) / 6;
  else hue = ((red - green) / delta + 4) / 6;
  return { h: hue * 360, s: saturation, l: lightness };
}

export function hslToRgb(hue: number, saturation: number, lightness: number): Rgb {
  const h = ((hue % 360) + 360) % 360 / 360;
  const s = Math.min(1, Math.max(0, saturation));
  const l = Math.min(1, Math.max(0, lightness));
  if (s === 0) {
    const value = Math.round(l * 255);
    return { r: value, g: value, b: value };
  }
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  const convert = (t: number) => {
    let value = t;
    if (value < 0) value += 1;
    if (value > 1) value -= 1;
    if (value < 1 / 6) return p + (q - p) * 6 * value;
    if (value < 1 / 2) return q;
    if (value < 2 / 3) return p + (q - p) * (2 / 3 - value) * 6;
    return p;
  };
  return { r: Math.round(convert(h + 1 / 3) * 255), g: Math.round(convert(h) * 255), b: Math.round(convert(h - 1 / 3) * 255) };
}

export function deriveThemeTokens(palette: PaletteDefinition): ThemeTokens {
  const valid = palette.colors.map(color => parseHexColor(color)).filter((color): color is Rgb => color !== null);
  if (valid.length !== 4) throw new Error('A palette needs four valid hex colours.');
  const parsed = valid.map(color => ({ hex: toHex(color), luminance: relativeLuminance(color) }));
  const ordered = parsed.slice().sort((left, right) => left.luminance - right.luminance);
  const darkest = ordered[0].hex;
  const dark = ordered[1].hex;
  const bright = ordered[2].hex;
  const lightest = ordered[3].hex;

  const canvas = mixColors(lightest, '#FFFFFF', 0.5);
  const surface = mixColors(lightest, '#FFFFFF', 0.72);
  const surfaceRaised = mixColors(lightest, '#FFFFFF', 0.62);
  const surfaceSoft = mixColors(bright, '#FFFFFF', 0.68);
  const field = mixColors(lightest, '#FFFFFF', 0.66);

  const ink = ensureContrast(darkest, canvas, 7);
  const muted = ensureContrast(mixColors(dark, darkest, 0.35), surface, 4.6);
  const brand = dark;
  const brandStrong = ensureContrast(ensureContrast(darkest, surfaceSoft, 4.6), surface, 4.6);

  return {
    canvas,
    surface,
    'surface-raised': surfaceRaised,
    'surface-soft': surfaceSoft,
    field,
    ink,
    muted,
    line: mixColors(surface, dark, 0.22),
    brand,
    'brand-strong': brandStrong,
    accent: bright,
    'accent-soft': mixColors(bright, '#FFFFFF', 0.6),
    deep: darkest,
    'success-bg': mixColors('#D5E6D6', surface, 0.3),
    'error-bg': mixColors('#F1E2E3', surface, 0.3),
  };
}

export function parsePaletteCatalog(raw: unknown): PaletteDefinition[] {
  const entries = Array.isArray(raw) ? raw : (raw && typeof raw === 'object' && Array.isArray((raw as { palettes?: unknown }).palettes) ? (raw as { palettes: unknown[] }).palettes : []);
  const palettes: PaletteDefinition[] = [];
  const seen = new Set<string>();
  for (const entry of entries) {
    if (!entry || typeof entry !== 'object') continue;
    const item = entry as Record<string, unknown>;
    const id = typeof item.id === 'string' ? item.id.trim().toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '') : '';
    const name = typeof item.name === 'string' ? item.name.trim().slice(0, 60) : '';
    const source = SOURCES.includes(item.source as PaletteSource) ? item.source as PaletteSource : 'curated';
    if (!id || !name || seen.has(id) || !Array.isArray(item.colors) || item.colors.length !== 4) continue;
    const colors = item.colors.map(color => normalizeHex(String(color)));
    if (colors.some(color => !color)) continue;
    seen.add(id);
    palettes.push({
      id,
      name,
      source,
      colors: colors as PaletteColorTuple,
      tags: Array.isArray(item.tags) ? item.tags.filter((tag): tag is string => typeof tag === 'string').slice(0, 6) : undefined,
    });
  }
  return palettes;
}

function hashString(value: string): number {
  let hash = 0x811c9dc5;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash >>> 0;
}

export function generatePalette(prompt: string): PaletteDefinition {
  const seed = String(prompt ?? '').trim() || 'verdict debate';
  const hash = hashString(seed.toLowerCase());
  const baseHue = hash % 360;
  const schemes: number[][] = [
    [0, 26, -24, 58],
    [0, 180, 32, 212],
    [0, 120, 240, 60],
    [0, 150, 210, 30],
  ];
  const offsets = schemes[(hash >>> 7) % schemes.length];
  const saturationBase = 34 + ((hash >>> 11) % 34);
  const colors = offsets.map((offset, index) => {
    const hue = baseHue + offset;
    const lightness = Math.min(94, Math.max(14, [90, 72, 52, 26][index] + ((hash >>> (index * 4)) % 9) - 4));
    const saturation = Math.min(82, Math.max(20, saturationBase - index * 5));
    return toHex(hslToRgb(hue, saturation / 100, lightness / 100));
  }) as PaletteColorTuple;
  for (let index = 1; index < colors.length; index += 1) {
    while (colors.slice(0, index).includes(colors[index])) {
      const rgb = parseHexColor(colors[index])!;
      colors[index] = toHex({ r: Math.max(0, rgb.r - 9), g: Math.max(0, rgb.g - 9), b: Math.max(0, rgb.b - 9) });
    }
  }
  return {
    id: `generated-${hash.toString(16)}`,
    name: seed.length > 42 ? `${seed.slice(0, 42)}…` : seed.charAt(0).toUpperCase() + seed.slice(1),
    source: 'generated',
    colors,
    tags: ['generated'],
  };
}

export const PALETTE_STORAGE_KEY = 'verdict-color-palette';
export const CUSTOM_PALETTES_STORAGE_KEY = 'verdict-palettes';

export interface PaletteDocumentRoot {
  style: { setProperty(name: string, value: string): void; removeProperty(name: string): void };
  dataset: Record<string, string | undefined>;
}

export function applyPaletteToDocument(palette: PaletteDefinition | null, root: PaletteDocumentRoot): void {
  if (!palette) {
    for (const token of THEME_TOKEN_NAMES) root.style.removeProperty(`--${token}`);
    delete root.dataset.palette;
    return;
  }
  const tokens = deriveThemeTokens(palette);
  for (const token of THEME_TOKEN_NAMES) root.style.setProperty(`--${token}`, tokens[token]);
  root.dataset.palette = palette.id;
}

export function parseStoredPalettes(raw: string | null): PaletteDefinition[] {
  if (!raw) return [];
  try { return parsePaletteCatalog(JSON.parse(raw)); } catch { return []; }
}

export function readStoredPalette(catalog: PaletteDefinition[], storage: Pick<Storage, 'getItem'>): PaletteDefinition | null {
  const selected = storage.getItem(PALETTE_STORAGE_KEY);
  if (!selected) return null;
  const custom = parseStoredPalettes(storage.getItem(CUSTOM_PALETTES_STORAGE_KEY));
  return [...catalog, ...custom].find(palette => palette.id === selected) ?? null;
}

export function parseAiPalette(raw: unknown): PaletteDefinition | null {
  if (!raw || typeof raw !== 'object') return null;
  const item = raw as Record<string, unknown>;
  const colors = Array.isArray(item.colors) ? item.colors.map(color => normalizeHex(String(color))) : [];
  if (colors.length !== 4 || colors.some(color => !color)) return null;
  const name = typeof item.name === 'string' && item.name.trim() ? item.name.trim().slice(0, 60) : 'AI palette';
  const hash = hashString(`${name}:${colors.join(':')}`);
  return { id: `ai-${hash.toString(16)}`, name, source: 'ai', colors: colors as PaletteColorTuple, tags: ['ai'] };
}

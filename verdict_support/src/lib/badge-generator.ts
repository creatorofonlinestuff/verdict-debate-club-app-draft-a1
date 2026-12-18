// Deterministic, seed-based SVG badge generator.
// Produces unique, reproducible "Study Badges" from a student's notes + personal seed.
// No external dependencies, no AI image generation, zero latency.
// 5 base shapes × 6 eye styles × 6 mouths × 5 accessories = 900 unique badges.

import { SeededPRNG } from './encryption';

type BadgePart = {
  id: string;
  svg: string;
};

// Base body shapes (hand-drawn style, layered)
const SHAPES: BadgePart[] = [
  { id: 'circle-head', svg: '<circle cx="64" cy="64" r="48" fill="var(--badge-shape)" stroke="var(--badge-stroke)" stroke-width="3"/>' },
  { id: 'rounded-square', svg: '<rect x="16" y="16" width="96" height="96" rx="24" fill="var(--badge-shape)" stroke="var(--badge-stroke)" stroke-width="3"/>' },
  { id: 'shield', svg: '<path d="M64 12 C40 12 20 36 20 60 C20 96 64 116 64 116 S108 96 108 60 C108 36 88 12 64 12 Z" fill="var(--badge-shape)" stroke="var(--badge-stroke)" stroke-width="3"/>' },
  { id: 'blob', svg: '<path d="M64 16 C84 16 104 32 112 60 C116 88 96 112 64 112 C32 112 12 88 16 60 C24 32 44 16 64 16 Z" fill="var(--badge-shape)" stroke="var(--badge-stroke)" stroke-width="3"/>' },
  { id: 'star', svg: '<path d="M64 12 L70 38 L96 38 L74 56 L81 80 L64 64 L47 80 L54 56 L32 38 L58 38 Z" fill="var(--badge-shape)" stroke="var(--badge-stroke)" stroke-width="3"/>' },
];

// Eye styles
const EYES: BadgePart[] = [
  { id: 'focused', svg: '<circle cx="48" cy="56" r="5" fill="var(--badge-eye)"/><circle cx="80" cy="56" r="5" fill="var(--badge-eye)"/>' },
  { id: 'sleepy', svg: '<path d="M42 54 Q48 58 54 54" stroke="var(--badge-eye)" stroke-width="3" fill="none"/><path d="M74 54 Q68 58 62 54" stroke="var(--badge-eye)" stroke-width="3" fill="none"/>' },
  { id: 'sparkle', svg: '<circle cx="48" cy="56" r="4" fill="var(--badge-eye)"/><circle cx="50" cy="54" r="1.5" fill="#fff"/><circle cx="80" cy="56" r="4" fill="var(--badge-eye)"/><circle cx="82" cy="54" r="1.5" fill="#fff"/>' },
  { id: 'glasses', svg: '<circle cx="48" cy="56" r="6" fill="none" stroke="var(--badge-eye)" stroke-width="2"/><circle cx="80" cy="56" r="6" fill="none" stroke="var(--badge-eye)" stroke-width="2"/><path d="M54 56 L74 56" stroke="var(--badge-eye)" stroke-width="2"/><circle cx="50" cy="56" r="2" fill="var(--badge-eye)"/><circle cx="78" cy="56" r="2" fill="var(--badge-eye)"/>' },
  { id: 'wink', svg: '<circle cx="48" cy="56" r="5" fill="var(--badge-eye)"/><path d="M74 54 Q80 58 74 62" stroke="var(--badge-eye)" stroke-width="3" fill="none"/>' },
  { id: 'nerd', svg: '<rect x="40" y="50" width="16" height="12" fill="none" stroke="var(--badge-eye)" stroke-width="2" rx="2"/><rect x="72" y="50" width="16" height="12" fill="none" stroke="var(--badge-eye)" stroke-width="2" rx="2"/><path d="M56 56 L66 56" stroke="var(--badge-eye)" stroke-width="2"/><circle cx="44" cy="56" r="2.5" fill="var(--badge-eye)"/><circle cx="76" cy="56" r="2.5" fill="var(--badge-eye)"/>' },
];

// Mouth expressions
const MOUTHS: BadgePart[] = [
  { id: 'smile', svg: '<path d="M52 72 Q64 80 76 72" fill="none" stroke="var(--badge-mouth)" stroke-width="3" stroke-linecap="round"/>' },
  { id: 'neutral', svg: '<line x1="52" y1="74" x2="76" y2="74" stroke="var(--badge-mouth)" stroke-width="3" stroke-linecap="round"/>' },
  { id: 'grin', svg: '<path d="M46 70 Q64 84 82 70" fill="none" stroke="var(--badge-mouth)" stroke-width="3" stroke-linecap="round"/>' },
  { id: 'focus', svg: '<line x1="54" y1="76" x2="74" y2="76" stroke="var(--badge-mouth)" stroke-width="4" stroke-linecap="round"/>' },
  { id: 'surprised', svg: '<circle cx="64" cy="72" r="4" fill="none" stroke="var(--badge-mouth)" stroke-width="3"/>' },
  { id: 'tongue', svg: '<path d="M52 74 Q64 82 76 74" fill="none" stroke="var(--badge-mouth)" stroke-width="3" stroke-linecap="round"/><rect x="62" y="78" width="4" height="6" fill="var(--badge-mouth)" rx="2"/>' },
];

// Study accessories
const ACCESSORIES: BadgePart[] = [
  { id: 'none', svg: '' },
  { id: 'glasses-accessory', svg: '<path d="M44 50 Q64 54 84 50" fill="none" stroke="var(--badge-accent)" stroke-width="2"/><circle cx="52" cy="50" r="5" fill="none" stroke="var(--badge-accent)" stroke-width="2"/><circle cx="76" cy="50" r="5" fill="none" stroke="var(--badge-accent)" stroke-width="2"/>' },
  { id: 'pencil', svg: '<path d="M20 86 L36 70 L32 66 L16 82 Z" fill="var(--badge-accent)"/><rect x="30" y="64" width="4" height="8" fill="#d4a373"/>' },
  { id: 'headphones', svg: '<path d="M34 48 Q30 30 42 24 L86 24 Q98 30 94 48" fill="none" stroke="var(--badge-accent)" stroke-width="3"/><circle cx="42" cy="24" r="8" fill="none" stroke="var(--badge-accent)" stroke-width="2"/><circle cx="86" cy="24" r="8" fill="none" stroke="var(--badge-accent)" stroke-width="2"/>' },
  { id: 'coffee', svg: '<rect x="20" y="82" width="12" height="14" fill="var(--badge-accent)"/><path d="M20 82 Q26 76 32 82" fill="none" stroke="#fff" stroke-width="2"/><rect x="24" y="78" width="4" height="2" fill="#fff"/>' },
  { id: 'lightning', svg: '<path d="M58 52 L64 40 L60 52 L66 68 L62 68 L58 56 Z" fill="var(--badge-accent)"/>' },
];

const COLOR_PALETTES: string[][] = [
  ['#4A90E2', '#2C3E50', '#E74C3C', '#F39C12'],
  ['#27AE60', '#16A085', '#F1C40F', '#E67E22'],
  ['#8E44AD', '#9B59B6', '#F39C12', '#E74C3C'],
  ['#1ABC9C', '#3498DB', '#9B59B6', '#E74C3C'],
  ['#D35400', '#C0392B', '#7F8C8D', '#2C3E50'],
];

function hashString(str: string): number {
  let hash = 0;
  for (let i = 0; i < str.length; i++) {
    const char = str.charCodeAt(i);
    hash = (hash << 5) - hash + char;
    hash |= 0;
  }
  return hash;
}

export function generateBadgeSeed(input: string): string {
  return String(Math.abs(hashString(input)));
}

/**
 * Generates a deterministic SVG badge from a seed string.
 * Same seed always produces the same badge.
 * 900 unique combinations (5×6×6×5).
 */
export function generateStudyBadge(seed: string, size: number = 128): string {
  const hash = hashString(seed);
  const rng = new SeededPRNG(String(hash));

  const shape = SHAPES[rng.nextRange(SHAPES.length)];
  const eyes = EYES[rng.nextRange(EYES.length)];
  const mouth = MOUTHS[rng.nextRange(MOUTHS.length)];
  const accessory = ACCESSORIES[rng.nextRange(ACCESSORIES.length)];
  const palette = COLOR_PALETTES[rng.nextRange(COLOR_PALETTES.length)];

  const scale = size / 128;

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 128 128" role="img" aria-label="Study badge">
    <defs>
      <style>
        .badge-shape { fill: ${palette[0]}; }
        .badge-stroke { stroke: ${palette[1]}; }
        .badge-eye { fill: ${palette[2]}; }
        .badge-mouth { stroke: ${palette[3]}; }
        .badge-accent { fill: ${palette[1]}; }
      </style>
    </defs>
    <rect width="128" height="128" rx="24" fill="var(--badge-bg, #f8fafc)" />
    ${shape.svg.replace('var(--badge-shape)', palette[0]).replace('var(--badge-stroke)', palette[1])}
    ${eyes.svg}
    ${mouth.svg.replace('var(--badge-mouth)', palette[3])}
    ${accessory.svg.replace('var(--badge-accent)', palette[1])}
  </svg>`;
}

/**
 * Generates a data URI for the badge so it can be used directly as an img src.
 */
export function generateBadgeDataUri(seed: string, size: number = 128): string {
  const svg = generateStudyBadge(seed, size);
  return `data:image/svg+xml;base64,${btoa(svg)}`;
}

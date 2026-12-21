// Papertrail-TEA tokens trimmed for a native surface: parchment canvas,
// burgundy action, espresso ink and a linen navy for secondary data.

export const theme = {
  colors: {
    canvas: '#f7f1e6',
    surface: '#fffaf1',
    raised: '#f2e9da',
    ink: '#2b1d16',
    muted: '#7a6a5c',
    line: '#ddcfba',
    brand: '#7a1f2b',
    brandSoft: '#f3e0e1',
    navy: '#1f3a4d',
    navySoft: '#e2ebf0',
    gold: '#b98a2e',
    success: '#2f6b4f',
    successSoft: '#e2efe7',
    warning: '#a3661c',
    warningSoft: '#f6ead8',
    danger: '#9b2c2c',
    dangerSoft: '#f7e1e1',
    onBrand: '#fff7ee',
  },
  spacing: (steps: number): number => steps * 4,
  radius: { sm: 8, md: 12, lg: 18, pill: 999 },
  type: {
    display: 28,
    title: 20,
    body: 15,
    small: 12,
    mono: 13,
  },
} as const;

export type Theme = typeof theme;

// Chamber themes shared by the login screen and the standalone Arena.
//
// Each sign-in role maps to one debate phase and one palette. The mapping is
// pure so the radial wipe and the role-aware Arena header can be unit-tested
// without a DOM.

export type ChamberRole = 'student' | 'mentor' | 'club_admin';
export type ChamberId = 'constructive' | 'rebuttal' | 'adjudication';
export type WipeOrigin = { x: number; y: number };

export type ChamberTheme = {
  id: ChamberId;
  role: ChamberRole;
  phase: string;
  badge: string;
  color: string;
  accent: string;
  ink: string;
  summary: string;
};

export const CHAMBER_STORAGE_KEY = 'verdict-chamber-role';
export const OAUTH_ROLE_STORAGE_KEY = 'verdict-oauth-role';
export const CHAMBER_ORDER: readonly ChamberRole[] = ['student', 'mentor', 'club_admin'];
export const DEFAULT_WIPE_ORIGIN: WipeOrigin = { x: 50, y: 38 };

export const CHAMBER_THEMES: Record<ChamberRole, ChamberTheme> = {
  student: {
    id: 'constructive',
    role: 'student',
    phase: 'Constructive proposition',
    badge: 'CONSTRUCTIVE · STUDENT',
    color: '#18392B',
    accent: '#B8D8B4',
    ink: '#F7F2E8',
    summary: 'A calm drafting chamber for arguments, evidence and practice notes.',
  },
  mentor: {
    id: 'rebuttal',
    role: 'mentor',
    phase: 'Cross-examination',
    badge: 'REBUTTAL · MENTOR',
    color: '#111315',
    accent: '#E0B86A',
    ink: '#F7F2E8',
    summary: 'A high-contrast analytical chamber for rebuttals, attack graphs and fallacies.',
  },
  club_admin: {
    id: 'adjudication',
    role: 'club_admin',
    phase: 'Adjudication',
    badge: 'ADJUDICATION · ORGANISER',
    color: '#5C1D24',
    accent: '#F0B6A2',
    ink: '#FFF5EF',
    summary: 'A tournament chamber for live rounds, criteria and calm adjudication.',
  },
};

export function isChamberRole(value: unknown): value is ChamberRole {
  return value === 'student' || value === 'mentor' || value === 'club_admin';
}

export function chamberForRole(value: unknown): ChamberTheme {
  return CHAMBER_THEMES[isChamberRole(value) ? value : 'student'];
}

export function nextChamberRole(value: unknown): ChamberRole {
  const current = isChamberRole(value) ? value : 'student';
  return CHAMBER_ORDER[(CHAMBER_ORDER.indexOf(current) + 1) % CHAMBER_ORDER.length];
}

export function roleLabel(value: unknown): string {
  const role = isChamberRole(value) ? value : 'student';
  return role === 'club_admin' ? 'Club organiser' : role === 'mentor' ? 'Mentor' : 'Student';
}

/** Clamp a wipe origin to the panel; missing or non-finite values use the calm default. */
export function normalizeWipeOrigin(x?: unknown, y?: unknown): WipeOrigin {
  const safe = (value: unknown, fallback: number) => {
    const number = typeof value === 'number' ? value : Number(value);
    return Number.isFinite(number) ? Math.round(Math.min(100, Math.max(0, number)) * 100) / 100 : fallback;
  };
  return { x: safe(x, DEFAULT_WIPE_ORIGIN.x), y: safe(y, DEFAULT_WIPE_ORIGIN.y) };
}

/**
 * Convert a pointer position to a clip-path origin without ever leaving the
 * panel. `viewport` may carry the panel's left/top offset, so a click on the
 * sign-in card maps into the editorial panel that actually performs the wipe.
 */
export function wipeOriginFromPoint(
  point: { x?: unknown; y?: unknown },
  viewport: { width?: unknown; height?: unknown; left?: unknown; top?: unknown },
): WipeOrigin {
  const width = Number(viewport.width);
  const height = Number(viewport.height);
  const left = Number.isFinite(Number(viewport.left)) ? Number(viewport.left) : 0;
  const top = Number.isFinite(Number(viewport.top)) ? Number(viewport.top) : 0;
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    return { ...DEFAULT_WIPE_ORIGIN };
  }
  return normalizeWipeOrigin(((Number(point.x) - left) / width) * 100, ((Number(point.y) - top) / height) * 100);
}

export type ChamberStyleVars = {
  '--chamber-color': string;
  '--chamber-accent': string;
  '--chamber-ink': string;
};

export function chamberCssVars(theme: ChamberTheme): ChamberStyleVars {
  return {
    '--chamber-color': theme.color,
    '--chamber-accent': theme.accent,
    '--chamber-ink': theme.ink,
  };
}

export type RoleStorage = { getItem(key: string): string | null; setItem?(key: string, value: string): void };

export function readChamberRole(storage: RoleStorage | null | undefined): ChamberRole {
  try {
    const value = storage?.getItem(CHAMBER_STORAGE_KEY);
    return isChamberRole(value) ? value : 'student';
  } catch {
    return 'student';
  }
}

export function writeChamberRole(storage: RoleStorage | null | undefined, role: ChamberRole): void {
  try {
    storage?.setItem?.(CHAMBER_STORAGE_KEY, role);
  } catch {
    // Storage can be blocked; the theme still follows in-memory state.
  }
}

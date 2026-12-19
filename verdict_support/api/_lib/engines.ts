import { envValue, type Env } from './core.js';

// TypeScript mirror of the Go engines (go-engine/) with a runtime fallback:
// on Vercel the API calls the Go function when it is reachable, otherwise it
// computes locally. Keep the scoring rules in sync with go-engine/*.go.

export type FingerprintInput = {
  userAgent?: string;
  language?: string;
  timezone?: string;
  platform?: string;
  screenWidth?: number;
  screenHeight?: number;
  hardwareConcurrency?: number;
};

export type BallotInput = { judge?: string; ranks?: string[]; speakerPoints?: Record<string, number> };
export type Standing = { team: string; wins: number; points: number; rankSum: number };

function screenBucket(width?: number, height?: number): string {
  if (!width || !height || width <= 0 || height <= 0) return '';
  const shape = width / height < 0.9 ? 'portrait' : 'landscape';
  return `${shape}:${width * height < 900_000 ? 'small' : 'large'}`;
}

function browserFamily(userAgent?: string): string {
  const lower = String(userAgent ?? '').toLowerCase();
  if (!lower) return '';
  if (lower.includes('edg')) return 'edge';
  if (lower.includes('firefox')) return 'firefox';
  if (lower.includes('chrome') || lower.includes('chromium')) return 'chrome';
  if (lower.includes('safari')) return 'safari';
  return 'other';
}

export function fingerprintSimilarity(a: FingerprintInput = {}, b: FingerprintInput = {}): number {
  let total = 0;
  let score = 0;
  const add = (weight: number, same: boolean) => { total += weight; if (same) score += weight; };
  add(2, Boolean(a.platform) && a.platform?.toLowerCase() === b.platform?.toLowerCase());
  add(2, Boolean(a.timezone) && a.timezone === b.timezone);
  add(1.5, screenBucket(a.screenWidth, a.screenHeight) !== '' && screenBucket(a.screenWidth, a.screenHeight) === screenBucket(b.screenWidth, b.screenHeight));
  add(1.5, Boolean(a.hardwareConcurrency) && a.hardwareConcurrency === b.hardwareConcurrency);
  add(1, Boolean(a.language) && a.language?.toLowerCase() === b.language?.toLowerCase());
  add(1, browserFamily(a.userAgent) !== '' && browserFamily(a.userAgent) === browserFamily(b.userAgent));
  return total === 0 ? 0 : Math.round((score / total) * 1000) / 1000;
}

export function tabulateBallots(ballots: BallotInput[]): Standing[] {
  const byTeam = new Map<string, Standing>();
  for (const ballot of Array.isArray(ballots) ? ballots : []) {
    (Array.isArray(ballot?.ranks) ? ballot.ranks : []).forEach((team, index) => {
      if (!team) return;
      const row = byTeam.get(team) ?? { team, wins: 0, points: 0, rankSum: 0 };
      row.rankSum += index + 1;
      if (index === 0) row.wins += 1;
      row.points += Number(ballot.speakerPoints?.[team]) || 0;
      byTeam.set(team, row);
    });
  }
  return [...byTeam.values()].sort((a, b) =>
    b.wins - a.wins || b.points - a.points || a.rankSum - b.rankSum || a.team.localeCompare(b.team));
}

export async function callEngine<T>(engine: 'ballot-engine' | 'fingerprint-score', payload: unknown, env: Env): Promise<{ result: T; engine: 'go' | 'ts' }> {
  const host = envValue(env, 'VERCEL_URL');
  if (host && !host.includes('localhost')) {
    try {
      const response = await fetch(`https://${host}/api/go/${engine}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(3000),
      });
      if (response.ok) return { result: await response.json() as T, engine: 'go' };
    } catch { /* fall through to the local implementation */ }
  }
  const fallback = engine === 'ballot-engine'
    ? { engine: 'ts-ballot', standings: tabulateBallots((payload as { ballots?: BallotInput[] })?.ballots ?? []) }
    : (() => {
      const { a = {}, b = {} } = (payload ?? {}) as { a?: FingerprintInput; b?: FingerprintInput };
      const similarity = fingerprintSimilarity(a, b);
      return { engine: 'ts-fingerprint', similarity, sameDevice: similarity >= 0.8 };
    })();
  return { result: fallback as T, engine: 'ts' };
}

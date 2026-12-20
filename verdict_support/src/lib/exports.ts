// Shareable, one-click exports for completed ballots, calibration summaries and
// club leaderboards. Pure string builders for Markdown / JSON / CSV, plus a
// guarded browser download and clipboard helper.

import type { FacetResult } from './models/mfrm';

export type ExportableBallot = {
  room: number;
  judge: string;
  round?: number;
  motion?: string;
  proposition: string;
  opposition: string;
  scores: { speaker: string; content?: number; style?: number; strategy?: number; total?: number }[];
  rfd?: string;
  bestSpeaker?: string;
  teamPoints?: { proposition: number; opposition: number };
};

export type ExportMeta = { tournament?: string; round?: number; generatedAt?: string; speakerScale?: 'wsdc' | 'bp' };

const cell = (value: unknown): string => String(value ?? '').replace(/\|/g, '\\|').replace(/\n+/g, ' ').trim();

export function ballotsToMarkdown(ballots: ExportableBallot[], meta: ExportMeta = {}): string {
  const lines: string[] = [`# Adjudicator ballots${meta.tournament ? ` - ${meta.tournament}` : ''}`, '', `Generated ${meta.generatedAt ?? new Date().toISOString()} · speaker scale ${meta.speakerScale ?? 'wsdc'}`, ''];
  for (const ballot of ballots) {
    lines.push(`## Room ${ballot.room}${meta.round ? ` · Round ${meta.round}` : ballot.round ? ` · Round ${ballot.round}` : ''}`);
    lines.push('', `- **Judge:** ${cell(ballot.judge) || 'Unassigned'}`, `- **Proposition:** ${cell(ballot.proposition)}`, `- **Opposition:** ${cell(ballot.opposition)}`);
    if (ballot.motion) lines.push(`- **Motion:** ${cell(ballot.motion)}`);
    lines.push('', '| Speaker | Content | Style | Strategy | Total |', '| --- | --- | --- | --- | --- |');
    for (const score of ballot.scores) lines.push(`| ${cell(score.speaker)} | ${score.content ?? ''} | ${score.style ?? ''} | ${score.strategy ?? ''} | ${score.total ?? ''} |`);
    if (ballot.bestSpeaker) lines.push('', `**Best speaker:** ${cell(ballot.bestSpeaker)}`);
    if (ballot.teamPoints) lines.push(`**Team points:** Proposition ${ballot.teamPoints.proposition} · Opposition ${ballot.teamPoints.opposition}`);
    lines.push('', `**Reason for decision:** ${cell(ballot.rfd) || '_Not recorded._'}`, '');
  }
  return lines.join('\n');
}

export function ballotsToJson(ballots: ExportableBallot[], meta: ExportMeta = {}): string {
  return JSON.stringify({ version: 1, kind: 'adjudicator-ballots', meta: { ...meta, generatedAt: meta.generatedAt ?? new Date().toISOString() }, ballots }, null, 2);
}

export function calibrationToMarkdown(result: FacetResult): string {
  const lines = ['# Judge calibration (MFRM)', '', `Person separation: ${result.personSeparation} · iterations: ${result.iterations}`, '', '| Judge | Severity | Infit | Outfit | Obs. | Reading |', '| --- | --- | --- | --- | --- | --- |'];
  for (const [judge, fit] of Object.entries(result.fit)) {
    lines.push(`| ${cell(judge)} | ${fit.severity} | ${fit.infit} | ${fit.outfit} | ${fit.observations} | ${fit.interpretation} |`);
  }
  lines.push('', 'Severity > 0 is lenient, < 0 is strict. Infit/outfit above 1.5 suggests an inconsistent panel.');
  return lines.join('\n');
}

export type LeaderboardRow = { team: string; rating: number; deviation: number; wins: number; losses: number; draws: number };

export function leaderboardToMarkdown(rows: LeaderboardRow[], title = 'Club leaderboard'): string {
  const lines = [`# ${title}`, '', '| # | Team | Rating | RD | W-D-L |', '| --- | --- | --- | --- | --- |'];
  rows.forEach((row, index) => lines.push(`| ${index + 1} | ${cell(row.team)} | ${Math.round(row.rating)} | ±${Math.round(row.deviation)} | ${row.wins}-${row.draws}-${row.losses} |`));
  return lines.join('\n');
}

const csvCell = (value: unknown): string => {
  const text = String(value ?? '');
  return /[",\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
};

export function leaderboardToCsv(rows: LeaderboardRow[]): string {
  return [['team', 'rating', 'deviation', 'wins', 'draws', 'losses'].join(','), ...rows.map(row => [row.team, Math.round(row.rating), Math.round(row.deviation), row.wins, row.draws, row.losses].map(csvCell).join(','))].join('\n');
}

export function toJson(value: unknown): string {
  try { return JSON.stringify(value, null, 2); } catch { return 'null'; }
}

/** Guarded download: returns false outside a browser (tests, SSR). */
export function downloadTextFile(filename: string, content: string, mime = 'text/plain'): boolean {
  if (typeof document === 'undefined' || typeof URL === 'undefined') return false;
  try {
    const blob = new Blob([content], { type: `${mime};charset=utf-8` });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = filename.replace(/[^a-zA-Z0-9._-]+/g, '-');
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 2000);
    return true;
  } catch {
    return false;
  }
}

export async function copyToClipboard(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

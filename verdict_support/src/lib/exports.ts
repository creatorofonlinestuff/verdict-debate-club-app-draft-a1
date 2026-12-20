// Shareable, one-click exports for completed ballots, calibration summaries and
// club leaderboards. Pure string builders for Markdown / JSON / CSV, plus a
// guarded browser download and clipboard helper.

import type { FacetResult } from './models/mfrm';
import type { TeamStanding } from './tournament';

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

export type BreakPacketOptions = { tournament?: string; round?: number; breakSize?: number; generatedAt?: string };

/** Tournament break packet: standings, the projected break line and the tie-break order. */
export function breakPacketToMarkdown(standings: TeamStanding[], options: BreakPacketOptions = {}): string {
  const breakSize = Math.max(1, Math.min(64, Math.round(options.breakSize ?? 8)));
  const rows = Array.isArray(standings) ? standings : [];
  const lines = [
    `# Break packet${options.tournament ? ` - ${options.tournament}` : ''}`,
    '',
    `Generated ${options.generatedAt ?? new Date().toISOString()} · round ${options.round ?? 1} · break to ${breakSize}`,
    '',
    '| # | Team | Wins | Speaker pts | Rank sum | Ballots | Break |',
    '| --- | --- | --- | --- | --- | --- | --- |',
  ];
  rows.slice(0, Math.max(breakSize * 2, 8)).forEach((row, index) => {
    lines.push(`| ${index + 1} | ${cell(row.name)} | ${row.wins} | ${row.points} | ${row.rankSum} | ${row.ballots} | ${index < breakSize ? 'IN' : index === breakSize ? 'Bubble' : '-'} |`);
  });
  const bubble = rows[breakSize];
  lines.push('', bubble ? `**Bubble team:** ${cell(bubble.name)} - ${bubble.wins} win(s), ${bubble.points} speaker point(s), rank sum ${bubble.rankSum}.` : '**Bubble team:** the field is smaller than the break.', '', 'Tie-breaks in order: wins, speaker points, rank sum, then name.');
  return lines.join('\n');
}

/** Adjudicator feedback packet: severity, fit and a coaching note for every judge. */
export function feedbackPacketToMarkdown(result: FacetResult, options: { tournament?: string; generatedAt?: string } = {}): string {
  const lines = [
    `# Adjudicator feedback packet${options.tournament ? ` - ${options.tournament}` : ''}`,
    '',
    `Generated ${options.generatedAt ?? new Date().toISOString()} · person separation ${result.personSeparation} · iterations ${result.iterations}`,
    '',
    '| Judge | Severity | Infit | Outfit | Obs. | Reading | Coaching note |',
    '| --- | --- | --- | --- | --- | --- | --- |',
  ];
  for (const [judge, fit] of Object.entries(result.fit)) {
    const note = fit.infit > 1.5
      ? 'Inconsistent scoring - re-read the rubric anchors and compare with the panel.'
      : fit.severity > 0.5
        ? 'Lenient relative to the panel - hold the middle of the scale to its definition.'
        : fit.severity < -0.5
          ? 'Strict relative to the panel - check whether the bottom band is being used for average speeches.'
          : 'Consistent with the panel - keep the current calibration.';
    lines.push(`| ${cell(judge)} | ${fit.severity > 0 ? '+' : ''}${fit.severity} | ${fit.infit} | ${fit.outfit} | ${fit.observations} | ${fit.interpretation} | ${note} |`);
  }
  lines.push('', 'Severity > 0 is lenient, < 0 is strict. Infit/outfit above 1.5 suggests an inconsistent panel.');
  return lines.join('\n');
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

const escapeHtml = (value: unknown): string => String(value ?? '').replace(/[&<>"]/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[character] ?? character));

/** Standalone printable HTML ballot packet (opens straight in a browser, no build step). */
export function ballotsToHtml(ballots: ExportableBallot[], meta: ExportMeta = {}): string {
  const rows = ballots.map(ballot => `
    <section class="ballot">
      <header><h2>Room ${escapeHtml(ballot.room)}${meta.round ? ` · Round ${escapeHtml(meta.round)}` : ''}</h2><p>Judge: <b>${escapeHtml(ballot.judge || 'Unassigned')}</b></p></header>
      ${ballot.motion ? `<p class="motion"><b>Motion:</b> ${escapeHtml(ballot.motion)}</p>` : ''}
      <p class="teams"><b>${escapeHtml(ballot.proposition)}</b> (Proposition) <span>vs</span> <b>${escapeHtml(ballot.opposition)}</b> (Opposition)</p>
      <table><thead><tr><th>Speaker</th><th>Content</th><th>Style</th><th>Strategy</th><th>Total</th></tr></thead><tbody>
        ${ballot.scores.map(score => `<tr><td>${escapeHtml(score.speaker)}</td><td>${escapeHtml(score.content ?? '')}</td><td>${escapeHtml(score.style ?? '')}</td><td>${escapeHtml(score.strategy ?? '')}</td><td>${escapeHtml(score.total ?? '')}</td></tr>`).join('')}
      </tbody></table>
      <p><b>Best speaker:</b> ${escapeHtml(ballot.bestSpeaker ?? '____________')}</p>
      <p><b>Reason for decision:</b> ${escapeHtml(ballot.rfd ?? '')}</p>
      <p class="sign">Signature: ____________________</p>
    </section>`).join('');
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Adjudicator ballots${meta.tournament ? ` - ${escapeHtml(meta.tournament)}` : ''}</title>
<style>:root{color-scheme:light}body{font-family:'Plus Jakarta Sans','Segoe UI',sans-serif;color:#2b2622;background:#faf8f5;margin:0;padding:32px}h1{font-family:Lora,Georgia,serif;font-size:26px;margin:0 0 4px}p.meta{color:#6e6257;font-size:12px;margin:0 0 24px}.ballot{background:#fff;border:1px solid #e2d8cb;border-radius:12px;padding:20px;margin:0 0 16px;page-break-inside:avoid}.ballot header{display:flex;justify-content:space-between;gap:12px;align-items:baseline}.ballot h2{font-family:Lora,Georgia,serif;font-size:17px;margin:0}.ballot header p{margin:0;font-size:12px}.motion,.teams{font-size:13px}.teams span{color:#6e6257;margin:0 8px}table{width:100%;border-collapse:collapse;margin:10px 0;font-size:12px}th,td{border:1px solid #e2d8cb;padding:6px 8px;text-align:left}th{background:#f3eee6;font-size:10px;text-transform:uppercase;letter-spacing:.5px}.sign{margin-top:14px}@media print{body{padding:0;background:#fff}.ballot{border:0;border-bottom:1px dashed #999;border-radius:0}}</style></head>
<body><h1>Adjudicator ballots${meta.tournament ? ` - ${escapeHtml(meta.tournament)}` : ''}</h1><p class="meta">Generated ${escapeHtml(meta.generatedAt ?? new Date().toISOString())} · speaker scale ${escapeHtml(meta.speakerScale ?? 'wsdc')}</p>${rows}</body></html>`;
}

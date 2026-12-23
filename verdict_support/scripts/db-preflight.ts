// Migration preflight for the linked Supabase project.
//
// It probes what PostgREST can see (tables and RPCs) and reports the rest as
// manual checks with the exact SQL to paste. It never prints a key or a value.
//
//   $env:VITE_SUPABASE_URL='https://<project>.supabase.co'
//   $env:SUPABASE_SERVICE_ROLE_KEY='<service role key>'
//   npm run db:preflight
//
// Exit codes: 0 all automated checks pass, 1 something is missing,
// 2 the environment is not configured (nothing was probed).

import { existsSync, readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { createClient } from '@supabase/supabase-js';

export type CheckState = 'pass' | 'missing' | 'manual' | 'blocked';
export type Check = { name: string; state: CheckState; detail?: string };

/** A rejected key is not a missing table: report it as a configuration block. */
const authFailure = (error: { message?: string; code?: string } | null | undefined): boolean =>
  /invalid api key|jwt|unauthorized|401/i.test(`${error?.message ?? ''} ${error?.code ?? ''}`);

export const PENDING_HINT = [
  'Apply the pending migrations with one of:',
  '  npx supabase db push --linked',
  '  or paste supabase/combined_pending_003_005.sql into the Supabase SQL editor.',
].join('\n');

/** Load .env/.env.local without overriding an existing process variable. */
export function loadEnv(files: string[] = ['.env', '.env.local']): void {
  for (const file of files) {
    if (!existsSync(file)) continue;
    for (const line of readFileSync(file, 'utf8').split(/\r?\n/)) {
      const match = /^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/.exec(line.trim());
      if (!match || process.env[match[1]] !== undefined) continue;
      process.env[match[1]] = match[2].replace(/^['"]|['"]$/g, '');
    }
  }
}

/** Format the probe results; only a real `missing` fails the gate. */
export function summarise(checks: Check[]): { exitCode: number; lines: string[] } {
  const badges: Record<CheckState, string> = { pass: 'PASS   ', missing: 'MISSING', manual: 'MANUAL ', blocked: 'BLOCKED' };
  const lines = (Array.isArray(checks) ? checks : []).map(check => `${badges[check.state]}  ${check.name}${check.detail ? `  (${check.detail})` : ''}`);
  const blocked = (Array.isArray(checks) ? checks : []).some(check => check.state === 'blocked');
  const missing = (Array.isArray(checks) ? checks : []).some(check => check.state === 'missing');
  if (blocked) lines.push('', 'The API rejected the credentials: set VITE_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY locally (never commit them).');
  if (missing) lines.push('', PENDING_HINT);
  return { exitCode: blocked ? 2 : missing ? 1 : 0, lines };
}

/** Probe the tables and RPCs the pending migrations introduce. */
export async function probe(url: string, key: string): Promise<Check[]> {
  const client = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
  const checks: Check[] = [];
  for (const table of ['club_ballots', 'debate_audit_events', 'club_round_ops']) {
    const { error } = await client.from(table).select('*').limit(0);
    checks.push({ name: `table ${table}`, state: error ? (authFailure(error) ? 'blocked' : 'missing') : 'pass', detail: error ? String(error.message).slice(0, 120) : undefined });
  }
  for (const [name, call] of [
    ['club_panel_round', () => client.rpc('club_panel_round', { topic: 'club-panel:00000000-0000-4000-8000-000000000000' })],
    ['is_service_role', () => client.rpc('is_service_role')],
  ] as const) {
    const { error } = await call();
    checks.push({ name: `function ${name}`, state: error ? (authFailure(error) ? 'blocked' : error.code === 'PGRST202' ? 'missing' : 'pass') : 'pass', detail: error ? String(error.message).slice(0, 120) : undefined });
  }
  checks.push({ name: 'append-only triggers (ballots, audit, op log)', state: 'manual', detail: 'verify with the schema audit query in TESTING.md' });
  checks.push({ name: 'realtime.messages panel policies', state: 'manual', detail: 'verify with the schema audit query in TESTING.md' });
  return checks;
}

async function main(): Promise<void> {
  loadEnv();
  const url = process.env.VITE_SUPABASE_URL ?? '';
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY ?? '';
  if (!url || !key) {
    console.log('Not configured: set VITE_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY (never commit them).');
    console.log(`Target project: lxrrvbdrhpfikbhmickj. ${PENDING_HINT}`);
    process.exitCode = 2;
    return;
  }
  const summary = summarise(await probe(url, key));
  console.log(summary.lines.join('\n'));
  process.exitCode = summary.exitCode;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) void main();

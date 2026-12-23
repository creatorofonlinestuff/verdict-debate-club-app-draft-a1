/* eslint-disable no-console -- this is a CLI gate: its output is the report. */
// Production verification gate.
//
// Runs the same chain as the old `verify:prod` npm script, but promotes the
// signed-in four-context chaos audit automatically: when a local .env (or the
// environment) carries VERDICT_TEST_AUTH_SECRET, VERDICT_CHAOS_E2E is switched
// on for the Playwright phase. Without the secret the audit skips with one
// clear line instead of demanding a second manual flag.
import { existsSync, readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';

const env = { ...process.env };
for (const file of ['.env', '.env.local']) {
  if (!existsSync(file)) continue;
  for (const line of readFileSync(file, 'utf8').split(/\r?\n/)) {
    const match = /^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/.exec(line.trim());
    if (!match || env[match[1]] !== undefined) continue;
    env[match[1]] = match[2].replace(/^['"]|['"]$/g, '');
  }
}

const secret = String(env.VERDICT_TEST_AUTH_SECRET ?? '');
if (secret.length >= 32) {
  env.VERDICT_CHAOS_E2E = '1';
  console.log('chaos audit enabled: VERDICT_TEST_AUTH_SECRET is present');
} else {
  console.log('chaos audit skipped: set VERDICT_TEST_AUTH_SECRET (32+ chars) to run the signed-in four-context audit');
}
if (process.argv.includes('--dry-run')) process.exit(0);

const windows = process.platform === 'win32';
const run = (command, args) => {
  // .cmd shims need a shell on Windows; a full node.exe path must NOT get one,
  // or "C:\Program Files\nodejs\node.exe" is split at the space.
  const result = spawnSync(command, args, { stdio: 'inherit', env, shell: command.endsWith('.cmd') });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
};

run(windows ? 'npm.cmd' : 'npm', ['run', 'lint']);
run(windows ? 'npm.cmd' : 'npm', ['run', 'typecheck:api']);
run(windows ? 'npm.cmd' : 'npm', ['test']);
run(windows ? 'npm.cmd' : 'npm', ['run', 'build']);
run(process.execPath, ['scripts/verify-dist.mjs']);
run(windows ? 'npm.cmd' : 'npm', ['run', 'test:e2e']);

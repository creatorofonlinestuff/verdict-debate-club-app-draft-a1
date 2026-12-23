/* eslint-disable no-console -- this is a CLI gate: its output is the report. */
// Production bundle audit: gzipped initial-chunk budget, no source maps and no
// server-only secret material in dist. Runs after `npm run build` and before
// any deploy; exits non-zero with a short, non-sensitive reason.
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { gzipSync } from 'node:zlib';

// Load local env files so the value scan can compare against real secrets
// without ever printing them. Existing process env wins.
for (const file of ['.env', '.env.local']) {
  if (!existsSync(file)) continue;
  for (const line of readFileSync(file, 'utf8').split(/\r?\n/)) {
    const match = /^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/.exec(line.trim());
    if (!match || process.env[match[1]] !== undefined) continue;
    process.env[match[1]] = match[2].replace(/^['"]|['"]$/g, '');
  }
}

const root = process.cwd();
const dist = join(root, 'dist');
const INITIAL_JS_BUDGET = 250 * 1024;
// The initial stylesheet is close to its cap: new feature CSS belongs in an
// async chunk imported by its lazy component (see PostRoundAnalytics).
const INITIAL_CSS_BUDGET = 50 * 1024;

const walk = directory => readdirSync(directory).flatMap(entry => {
  const full = join(directory, entry);
  return statSync(full).isDirectory() ? walk(full) : [full];
});

const files = walk(dist);
const indexHtml = readFileSync(join(dist, 'index.html'), 'utf8');
const initialAssets = [...indexHtml.matchAll(/(?:src|href)="(\/assets\/[^"]+\.(?:js|css))"/g)].map(match => match[1]);
if (!initialAssets.length) throw new Error('dist/index.html references no built assets.');

const rows = [];
for (const asset of initialAssets) {
  const file = join(dist, asset.replace(/^\//, ''));
  const buffer = readFileSync(file);
  const gzip = gzipSync(buffer, { level: 9 }).length;
  const budget = asset.endsWith('.css') ? INITIAL_CSS_BUDGET : INITIAL_JS_BUDGET;
  if (gzip > budget) throw new Error(`${asset} is ${(gzip / 1024).toFixed(1)} KB gzipped, over the ${(budget / 1024)} KB budget.`);
  rows.push({ asset, raw: buffer.length, gzip });
}

const sourceMaps = files.filter(file => file.endsWith('.map'));
if (sourceMaps.length) throw new Error(`dist contains ${sourceMaps.length} source map(s); production builds must not ship them.`);

// Names never belong in a browser bundle. Values are checked without printing.
const forbiddenNames = [
  'VERDICT_TEST_AUTH_SECRET', 'SUPABASE_SERVICE_ROLE_KEY', 'GEMINI_API_KEY', 'OPENAI_API_KEY',
  'ANTHROPIC_API_KEY', 'MISTRAL_API_KEY', 'OPENROUTER_API_KEY', 'GOOGLE_CLIENT_SECRET',
  'x-verdict-test-secret',
];
const textFiles = files.filter(file => /\.(js|mjs|css|html|json|txt)$/.test(file));
const contents = textFiles.map(file => ({ file: relative(root, file), text: readFileSync(file, 'utf8') }));
for (const name of forbiddenNames) {
  const leaked = contents.filter(entry => entry.text.includes(name));
  if (leaked.length) throw new Error(`Server-only name ${name} appears in ${leaked.map(entry => entry.file).join(', ')}.`);
}
for (const name of forbiddenNames) {
  const value = process.env[name];
  if (!value || value.length < 8) continue;
  const leaked = contents.filter(entry => entry.text.includes(value));
  if (leaked.length) throw new Error(`The value of ${name} appears in ${leaked.map(entry => entry.file).join(', ')}.`);
}

const largest = [...rows].sort((left, right) => right.gzip - left.gzip)[0];
console.log('dist audit passed');
for (const row of rows.sort((left, right) => right.gzip - left.gzip).slice(0, 5)) {
  console.log(`  ${row.asset}  ${(row.raw / 1024).toFixed(1)} KB raw / ${(row.gzip / 1024).toFixed(1)} KB gzip`);
}
console.log(`  largest initial asset: ${largest.asset} at ${(largest.gzip / 1024).toFixed(1)} KB gzip (budget 250 KB)`);

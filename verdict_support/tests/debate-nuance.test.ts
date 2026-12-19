import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const nuanceScript = path.resolve(here, '../python/debate_nuance.py');
const ingestScript = path.resolve(here, '../python/ingest_debate_corpus.py');

type NuanceResult = {
  nuance_score: number;
  dimensions: Record<string, number>;
  gaps: string[];
  suggestions: string[];
  cliche_hits: string[];
  corpus: { available: boolean; matches?: { similarity: number; source: string; excerpt: string }[] };
};

function run(command: string, args: string[], input: string, env: Record<string, string>) {
  return spawnSync(command, args, {
    input, encoding: 'utf8', timeout: 30_000,
    env: { ...process.env, ...env },
  });
}

function runNuance(payload: unknown, corpusDir: string): NuanceResult | null {
  for (const command of ['python', 'python3']) {
    const result = run(command, [nuanceScript], JSON.stringify(payload), { VERDICT_CORPUS_DIR: corpusDir });
    if (result.error) continue;
    assert.equal(result.status, 0, result.stderr);
    return JSON.parse(result.stdout) as NuanceResult;
  }
  return null;
}

const probeDir = mkdtempSync(path.join(tmpdir(), 'verdict-nuance-probe-'));
const available = runNuance({ text: 'probe' }, probeDir) !== null;
rmSync(probeDir, { recursive: true, force: true });
const skip = !available;

const emptyCorpus = () => mkdtempSync(path.join(tmpdir(), 'verdict-corpus-'));

test('a nuanced argument scores higher than a generic one', { skip }, () => {
  const corpusDir = emptyCorpus();
  try {
    const generic = runNuance({ text: 'I think banning cars is bad because it is bad. Everyone knows people need cars. It is obvious.', motion: 'This House would ban cars' }, corpusDir);
    const nuanced = runNuance({
      text: 'The opposition claims a ban hurts businesses, but even if some lose revenue, the harm is reversible while air-quality gains are long-term. Because delivery vans idle in residential streets, children and elderly residents absorb the pollution; the magnitude outweighs a temporary cost. A study of pedestrian zones could verify this.',
      motion: 'This House would ban cars',
      opposing_points: ['A ban would hurt small businesses and deliveries.'],
    }, corpusDir);
    assert.ok(generic && nuanced);
    assert.ok(nuanced.nuance_score > generic.nuance_score, `expected nuanced ${nuanced.nuance_score} > generic ${generic.nuance_score}`);
    assert.deepEqual(Object.keys(nuanced.dimensions).sort(), ['clash', 'evidence', 'mechanism', 'specificity', 'stakeholders', 'weighing']);
    assert.ok(generic.cliche_hits.includes('everyone knows'));
    assert.ok(generic.suggestions.length > 0);
    assert.equal(nuanced.corpus.available, false);
  } finally {
    rmSync(corpusDir, { recursive: true, force: true });
  }
});

test('an ingested open-source corpus is validated, deduplicated and used for exemplars', { skip }, () => {
  const corpusDir = emptyCorpus();
  const sourceFile = path.join(corpusDir, 'input.jsonl');
  try {
    const speech = 'The proposition assumes that cost alone decides this debate. Even if the policy is expensive, the harm it prevents is irreversible while the spending is reversible; on balance the magnitude of the benefit outweighs a short-term budget cost.';
    writeFileSync(sourceFile, [
      JSON.stringify({ text: speech, source: 'Open debate corpus', license: 'CC BY 4.0' }),
      JSON.stringify({ text: 'This entry has no license and must be refused by the pipeline.', source: 'unknown' }),
      JSON.stringify({ text: 'too short', license: 'CC0' }),
    ].join('\n'));

    const first = run('python', [ingestScript, sourceFile], '', { VERDICT_CORPUS_DIR: corpusDir });
    if (first.error) {
      const fallback = run('python3', [ingestScript, sourceFile], '', { VERDICT_CORPUS_DIR: corpusDir });
      assert.equal(fallback.status, 0, fallback.stderr);
    } else {
      assert.equal(first.status, 0, first.stderr);
      const summary = JSON.parse(first.stdout);
      assert.equal(summary.added, 1);
      assert.equal(summary.entries, 1);
      assert.equal(summary.skipped.missing_license, 1);
      assert.equal(summary.skipped.too_short, 1);
    }

    const manifest = JSON.parse(readFileSync(path.join(corpusDir, 'manifest.json'), 'utf8'));
    assert.equal(manifest.entries, 1);
    assert.equal(manifest.licenses[0][0], 'CC BY 4.0');
    assert.ok(existsSync(path.join(corpusDir, 'corpus.jsonl')));

    const second = run('python', [ingestScript, sourceFile], '', { VERDICT_CORPUS_DIR: corpusDir });
    if (!second.error) {
      const summary = JSON.parse(second.stdout);
      assert.equal(summary.added, 0);
      assert.equal(summary.skipped.duplicate, 1);
    }

    const analysis = runNuance({ text: 'Even if the policy costs money, the harm prevented is irreversible and the benefit outweighs the short-term budget cost.' }, corpusDir);
    assert.ok(analysis);
    assert.equal(analysis.corpus.available, true);
    assert.ok((analysis.corpus.matches ?? []).length >= 1);
    assert.equal(analysis.corpus.matches![0].source, 'Open debate corpus');
    assert.ok(analysis.corpus.matches![0].excerpt.length <= 240);
  } finally {
    rmSync(corpusDir, { recursive: true, force: true });
  }
});

test('empty input produces a zero score without crashing', { skip }, () => {
  const corpusDir = emptyCorpus();
  try {
    const result = runNuance({}, corpusDir);
    assert.ok(result);
    assert.equal(result.nuance_score, 0);
    assert.deepEqual(Object.values(result.dimensions), [0, 0, 0, 0, 0, 0]);
    assert.equal(result.suggestions.length, 3);
  } finally {
    rmSync(corpusDir, { recursive: true, force: true });
  }
});

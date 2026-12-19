import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const script = path.resolve(here, '../python/ai_gateway.py');

type GatewayResult = { allowed: boolean; conversation?: string; systemInstruction?: string; redactions?: number; audited?: boolean; auditId?: string; reason?: string };
type AuditResult = { records: Record<string, unknown>[]; invalid: number };

function runPython(payload: unknown, auditDir: string, extraArgs: string[] = []): { ok: boolean; json: GatewayResult & AuditResult | null } {
  for (const command of ['python', 'python3']) {
    const result = spawnSync(command, [script, '--audit-path', auditDir, ...extraArgs], {
      input: JSON.stringify(payload), encoding: 'utf8', timeout: 20_000,
      env: { ...process.env, VERDICT_AI_AUDIT_DIR: auditDir },
    });
    if (result.error) continue;
    assert.equal(result.status, 0, result.stderr);
    return { ok: true, json: JSON.parse(result.stdout) };
  }
  return { ok: false, json: null };
}

const probeDir = mkdtempSync(path.join(tmpdir(), 'verdict-gateway-probe-'));
const available = runPython({ conversation: 'probe' }, probeDir).ok;
rmSync(probeDir, { recursive: true, force: true });
const skip = !available;

function freshAuditDir(): string {
  return mkdtempSync(path.join(tmpdir(), 'verdict-gateway-'));
}

test('the gateway redacts identifiers and secrets before AI transmission', { skip }, () => {
  const auditDir = freshAuditDir();
  try {
    const { json } = runPython({
      task: 'motion-generate',
      actor: 'student-123',
      systemInstruction: 'You are a coach.',
      conversation: 'Email riley.morgan@example.com or call +1 555-123-4567. Key: sk-abcdefghijklmnopqrstuvwxyz123456',
    }, auditDir);
    assert.ok(json);
    assert.equal(json.allowed, true);
    assert.ok(json.conversation);
    assert.ok(!json.conversation.includes('riley.morgan@example.com'));
    assert.ok(!json.conversation.includes('sk-abcdefghijklmnopqrstuvwxyz123456'));
    assert.ok(!json.conversation.includes('555-123-4567'));
    assert.match(json.conversation, /\[email\]/);
    assert.match(json.conversation, /\[secret\]/);
    assert.ok((json.redactions ?? 0) >= 3);
    assert.equal(json.audited, true);
  } finally {
    rmSync(auditDir, { recursive: true, force: true });
  }
});

test('the audit log is encrypted at rest with its own key and decrypts on demand', { skip }, () => {
  const auditDir = freshAuditDir();
  try {
    const secret = 'riley.morgan@example.com';
    runPython({ task: 'coach', actor: 'student-123', conversation: `My email is ${secret}` }, auditDir);
    const log = readFileSync(path.join(auditDir, 'audit.log'), 'utf8');
    assert.ok(!log.includes(secret), 'the audit log must not contain the raw email');
    assert.ok(!log.includes('student-123'), 'the audit log must not contain the raw actor id');
    assert.ok(existsSync(path.join(auditDir, 'ai-audit.key')));
    assert.equal(readFileSync(path.join(auditDir, 'ai-audit.key')).length, 32);

    const { json } = runPython({}, auditDir, ['--decrypt-audit']);
    assert.ok(json);
    assert.equal(json.records.length, 1);
    assert.equal(json.invalid, 0);
    const record = json.records[0] as { task: string; conversation: string; actor: string };
    assert.equal(record.task, 'coach');
    assert.match(record.conversation, /\[email\]/);
    assert.match(record.actor, /^sha256:/);
  } finally {
    rmSync(auditDir, { recursive: true, force: true });
  }
});

test('a tampered audit record is rejected instead of silently trusted', { skip }, () => {
  const auditDir = freshAuditDir();
  try {
    runPython({ task: 'coach', conversation: 'First request' }, auditDir);
    runPython({ task: 'coach', conversation: 'Second request' }, auditDir);
    const logPath = path.join(auditDir, 'audit.log');
    const lines = readFileSync(logPath, 'utf8').trim().split('\n');
    const tampered = lines[1].split('');
    tampered[10] = tampered[10] === 'A' ? 'B' : 'A';
    lines[1] = tampered.join('');
    writeFileSync(logPath, `${lines.join('\n')}\n`);
    const { json } = runPython({}, auditDir, ['--decrypt-audit']);
    assert.ok(json);
    assert.equal(json.records.length, 1);
    assert.equal(json.invalid, 1);
  } finally {
    rmSync(auditDir, { recursive: true, force: true });
  }
});

test('oversized requests are refused before any model call', { skip }, () => {
  const auditDir = freshAuditDir();
  try {
    const { json } = runPython({ conversation: 'x'.repeat(60_001) }, auditDir);
    assert.ok(json);
    assert.equal(json.allowed, false);
    assert.match(json.reason ?? '', /too large/);
  } finally {
    rmSync(auditDir, { recursive: true, force: true });
  }
});

test('retention keeps only the newest audit records', { skip }, () => {
  const auditDir = freshAuditDir();
  try {
    for (let index = 0; index < 4; index += 1) {
      const result = spawnSync(process.platform === 'win32' ? 'python' : 'python3', [script, '--audit-path', auditDir], {
        input: JSON.stringify({ task: `request-${index}`, conversation: `round ${index}` }),
        encoding: 'utf8', timeout: 20_000,
        env: { ...process.env, VERDICT_AI_AUDIT_DIR: auditDir, VERDICT_AI_AUDIT_MAX_RECORDS: '2' },
      });
      assert.equal(result.status, 0, result.stderr);
    }
    const { json } = runPython({}, auditDir, ['--decrypt-audit']);
    assert.ok(json);
    assert.equal(json.records.length, 2);
    assert.deepEqual(json.records.map(record => record.task), ['request-2', 'request-3']);
  } finally {
    rmSync(auditDir, { recursive: true, force: true });
  }
});

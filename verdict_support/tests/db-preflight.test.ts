import assert from 'node:assert/strict';
import { test } from 'node:test';
import { summarise, type Check } from '../scripts/db-preflight.ts';

test('the preflight gate fails only on a missing object', () => {
  const healthy: Check[] = [{ name: 'table club_round_ops', state: 'pass' }, { name: 'realtime policies', state: 'manual' }];
  assert.equal(summarise(healthy).exitCode, 0, 'manual checks never fail the gate');
  const result = summarise([...healthy, { name: 'table club_ballots', state: 'missing', detail: '42P01' }]);
  assert.equal(result.exitCode, 1);
  assert.ok(result.lines.some(line => line.includes('MISSING') && line.includes('table club_ballots') && line.includes('42P01')));
  assert.ok(result.lines.some(line => line.includes('supabase db push --linked')));
  assert.ok(result.lines.some(line => line.includes('combined_pending_003_005.sql')));
});

test('an empty probe result is a clean gate', () => {
  assert.deepEqual(summarise([]), { exitCode: 0, lines: [] });
});

test('rejected credentials block the gate instead of pretending tables are missing', () => {
  const result = summarise([{ name: 'table club_ballots', state: 'blocked', detail: 'Invalid API key' }]);
  assert.equal(result.exitCode, 2);
  assert.ok(result.lines.some(line => line.includes('BLOCKED') && line.includes('Invalid API key')));
  assert.ok(result.lines.some(line => line.includes('SUPABASE_SERVICE_ROLE_KEY')));
});

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { bootstrapProfile, withTimeout } from '../src/lib/auth/profile.ts';
import type { Profile } from '../src/lib/supabase.ts';

const row: Profile = { id: 'user-1', display_name: 'Ada Lovelace', role: 'student' };

test('an existing profile resolves without degradation', async () => {
  let provisioned = 0;
  const result = await bootstrapProfile({
    userId: 'user-1',
    provision: async () => { provisioned += 1; },
    load: async () => row,
  });
  assert.equal(provisioned, 1);
  assert.equal(result.degraded, false);
  assert.deepEqual(result.profile, row);
});

test('a brand-new user with no profile row gets a provisional profile, not a spinner', async () => {
  const result = await bootstrapProfile({
    userId: 'user-new',
    provision: async () => ({ data: null, error: null }),
    load: async () => null,
    fallback: { displayName: '  New   Student  ' },
  });
  assert.equal(result.degraded, true);
  assert.equal(result.profile.id, 'user-new');
  assert.equal(result.profile.display_name, 'New Student');
  assert.equal(result.profile.role, 'student');
  assert.equal(result.profile.provisional, true);
  assert.ok(result.reason);
});

test('a rejected profile read keeps the session fallback', async () => {
  const result = await bootstrapProfile({
    userId: 'user-2',
    provision: async () => { throw new Error('ensure_my_profile is not deployed'); },
    load: async () => { throw new Error('permission denied for table profiles'); },
    fallback: { displayName: 'Fallback Name', role: 'mentor' },
  });
  assert.equal(result.degraded, true);
  assert.equal(result.profile.role, 'mentor');
  assert.equal(result.profile.display_name, 'Fallback Name');
  assert.match(result.reason ?? '', /not deployed|permission denied/);
});

test('a hung provision or read hits the timeout and still resolves', async () => {
  const started = Date.now();
  const result = await bootstrapProfile({
    userId: 'user-3',
    provision: () => new Promise(() => {}),
    load: () => new Promise(() => {}),
    timeoutMs: 25,
  });
  assert.ok(Date.now() - started < 1_000, 'the bootstrap is bounded by its timeout');
  assert.equal(result.degraded, true);
  assert.equal(result.profile.provisional, true);
  assert.match(result.reason ?? '', /timed out/);
});

test('withTimeout clears its timer and propagates rejection', async () => {
  await assert.rejects(() => withTimeout(Promise.reject(new Error('boom')), 50, 'read'), /boom/);
  assert.equal(await withTimeout(Promise.resolve(7), 50, 'read'), 7);
});

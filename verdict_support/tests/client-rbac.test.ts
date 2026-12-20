import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  appealOverrideFor, canManageClientTarget, canWithRole, defaultRbacState, loadRbacState, pendingRbacTasks, queueRbacSync,
  recordAppealOverride, saveRbacState, setActiveRole, togglePermission,
} from '../src/lib/client-rbac.ts';
import type { StorageLike } from '../src/lib/resilientStorage.ts';

const memory = (): StorageLike => {
  const map = new Map<string, string>();
  return {
    getItem: key => map.get(key) ?? null,
    setItem: (key, value) => { map.set(key, String(value)); },
    removeItem: key => { map.delete(key); },
    key: index => [...map.keys()][index] ?? null,
    get length() { return map.size; },
  };
};

test('role switching persists through the resilient storage layer', () => {
  const storage = memory();
  const owner = setActiveRole(defaultRbacState(), 'owner', new Date('2026-01-01T00:00:00Z'));
  assert.equal(owner.activeRole, 'owner');
  assert.deepEqual(saveRbacState(owner, storage), { ok: true });
  const reloaded = loadRbacState(storage);
  assert.equal(reloaded.activeRole, 'owner');
  assert.equal(reloaded.updatedAt, '2026-01-01T00:00:00.000Z');
});

test('switching to sub-admin seeds every permission and member clears them', () => {
  const subAdmin = setActiveRole(defaultRbacState(), 'sub_admin');
  assert.equal(subAdmin.permissions.length, 6);
  const member = setActiveRole(subAdmin, 'member');
  assert.deepEqual(member.permissions, []);
});

test('permission toggles only accept known permissions', () => {
  let state = setActiveRole(defaultRbacState(), 'sub_admin');
  state = togglePermission(state, 'can_review_appeals');
  assert.equal(state.permissions.includes('can_review_appeals'), false);
  state = togglePermission(state, 'can_invite_members');
  assert.equal(state.permissions.includes('can_invite_members'), false);
  state = togglePermission(state, 'made_up_permission');
  assert.equal(state.permissions.length, 4);
});

test('permission checks mirror the server RBAC rules', () => {
  assert.equal(canWithRole('owner', [], 'can_review_appeals'), true);
  assert.equal(canWithRole('admin', [], 'anything'), true);
  assert.equal(canWithRole('sub_admin', ['can_manage_debates'], 'can_manage_debates'), true);
  assert.equal(canWithRole('sub_admin', ['can_manage_debates'], 'can_view_audit_logs'), false);
  assert.equal(canWithRole('member', [], 'can_manage_debates'), false);
});

test('target management protects the owner and peer admins', () => {
  assert.equal(canManageClientTarget({ actorRole: 'owner', targetRole: 'admin' }).allowed, true);
  assert.equal(canManageClientTarget({ actorRole: 'admin', targetRole: 'admin', targetId: 'other' }).allowed, false);
  assert.equal(canManageClientTarget({ actorRole: 'admin', targetRole: 'admin', actorId: 'me', targetId: 'me' }).allowed, true);
  assert.equal(canManageClientTarget({ actorRole: 'admin', targetRole: 'owner' }).allowed, false);
  assert.equal(canManageClientTarget({ actorRole: 'sub_admin', targetRole: 'member' }).allowed, false);
  assert.equal(canManageClientTarget({ actorRole: 'admin', targetRole: 'member', action: 'restrict', actorId: 'me', targetId: 'me' }).allowed, false);
});

test('appeal overrides replace older decisions for the same appeal', () => {
  let state = recordAppealOverride(defaultRbacState(), 'appeal-1', 'denied', 'Upheld');
  state = recordAppealOverride(state, 'appeal-1', 'approved', 'New evidence', new Date('2026-02-02T00:00:00Z'));
  assert.equal(state.appealOverrides.length, 1);
  const override = appealOverrideFor(state, 'appeal-1');
  assert.equal(override?.decision, 'approved');
  assert.equal(override?.note, 'New evidence');
  assert.equal(appealOverrideFor(state, 'missing'), null);
});

test('rbac changes are mirrored into the outbox', () => {
  const storage = memory();
  const first = queueRbacSync('role_change', { role: 'admin' }, storage);
  queueRbacSync('appeal_override', { appealId: 'appeal-1', decision: 'approved' }, storage);
  queueRbacSync('unrelated', { ok: true }, storage);
  assert.equal(first.queued, true);
  assert.ok(first.taskId);
  assert.equal(pendingRbacTasks(storage), 2);
});

test('corrupted state heals back to defaults', () => {
  const storage = memory();
  storage.setItem('verdict-rbac:state', '{not json');
  const state = loadRbacState(storage);
  assert.equal(state.activeRole, 'member');
  assert.deepEqual(state.permissions, []);
});

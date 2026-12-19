import assert from 'node:assert/strict';
import { test } from 'node:test';
import { adminLevelFor, canManageTarget, hasPermission, parsePermissions } from '../shared/rbac.js';

test('the owner from the environment always wins over stored roles', () => {
  assert.equal(adminLevelFor({ userId: 'u1', userEmail: 'Owner@Example.com', ownerEmail: 'owner@example.com', grantedRole: '' }), 'owner');
  assert.equal(adminLevelFor({ userId: 'u1', ownerUserId: 'u1', grantedRole: '' }), 'owner');
  assert.equal(adminLevelFor({ userId: 'u2', userEmail: 'b@example.com', ownerEmail: 'owner@example.com', grantedRole: 'admin' }), 'admin');
  assert.equal(adminLevelFor({ userId: 'u3', grantedRole: 'sub_admin' }), 'sub_admin');
  assert.equal(adminLevelFor({ userId: 'u4', grantedRole: 'member' }), null);
  assert.equal(adminLevelFor({}), null);
});

test('permissions are whitelisted and sub-admins only get what they were granted', () => {
  assert.deepEqual(parsePermissions(['can_invite_members', 'not_a_permission', 'can_view_audit_logs']), ['can_view_audit_logs', 'can_invite_members']);
  assert.equal(hasPermission({ level: 'owner', permission: 'can_review_appeals' }), true);
  assert.equal(hasPermission({ level: 'admin', permission: 'can_manage_debates' }), true);
  assert.equal(hasPermission({ level: 'sub_admin', permissions: ['can_review_appeals'], permission: 'can_review_appeals' }), true);
  assert.equal(hasPermission({ level: 'sub_admin', permissions: ['can_review_appeals'], permission: 'can_manage_debates' }), false);
  assert.equal(hasPermission({ level: null, permission: 'can_review_appeals' }), false);
});

test('the owner cannot be demoted or restricted by anyone', () => {
  const demoteOwner = canManageTarget({ actorLevel: 'admin', actorId: 'a', targetLevel: 'owner', targetId: 'o' });
  assert.equal(demoteOwner.allowed, false);
  assert.match(demoteOwner.reason, /owner/i);
  const selfOwner = canManageTarget({ actorLevel: 'owner', actorId: 'o', targetLevel: 'owner', targetId: 'o' });
  assert.equal(selfOwner.allowed, false);
});

test('admins manage members and sub-admins but only the owner manages admins', () => {
  assert.equal(canManageTarget({ actorLevel: 'admin', actorId: 'a1', targetLevel: 'member', targetId: 'm' }).allowed, true);
  assert.equal(canManageTarget({ actorLevel: 'admin', actorId: 'a1', targetLevel: 'sub_admin', targetId: 's' }).allowed, true);
  assert.equal(canManageTarget({ actorLevel: 'admin', actorId: 'a1', targetLevel: 'admin', targetId: 'a2' }).allowed, false);
  assert.equal(canManageTarget({ actorLevel: 'owner', actorId: 'o', targetLevel: 'admin', targetId: 'a2' }).allowed, true);
  assert.equal(canManageTarget({ actorLevel: 'sub_admin', actorId: 's', targetLevel: 'member', targetId: 'm' }).allowed, false);
  assert.equal(canManageTarget({ actorLevel: null, targetLevel: 'member' }).allowed, false);
});

test('restrictions never apply to yourself or the owner', () => {
  assert.equal(canManageTarget({ actorLevel: 'admin', actorId: 'a1', targetLevel: 'member', targetId: 'a1', action: 'restrict' }).allowed, false);
  assert.equal(canManageTarget({ actorLevel: 'admin', actorId: 'a1', targetLevel: 'sub_admin', targetId: 's', action: 'restrict' }).allowed, true);
  assert.equal(canManageTarget({ actorLevel: 'owner', actorId: 'o', targetLevel: 'owner', targetId: 'o', action: 'restrict' }).allowed, false);
});

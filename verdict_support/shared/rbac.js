// Hierarchical RBAC for admin management, shared by server.mjs and the tests.
// The owner is configured through OWNER_EMAIL / OWNER_USER_ID and can never be
// demoted, restricted or removed by anyone, including admins.

export const SUB_ADMIN_PERMISSIONS = Object.freeze([
  'can_review_appeals',
  'can_restrict_or_unban_users',
  'can_manage_debates',
  'can_view_audit_logs',
  'can_invite_members',
  'can_create_multiple_accounts',
]);

export function parsePermissions(value) {
  const list = Array.isArray(value) ? value : typeof value === 'string' ? value.split(',') : [];
  return SUB_ADMIN_PERMISSIONS.filter(permission => list.includes(permission));
}

export function normalizeAdminRole(value) {
  return value === 'owner' || value === 'admin' || value === 'sub_admin' ? value : 'member';
}

/** Effective level: owner (env-matched) > admin > sub_admin > member/null. */
export function adminLevelFor({ userId, userEmail, ownerUserId = '', ownerEmail = '', grantedRole = '' } = {}) {
  if (ownerUserId && String(userId) === String(ownerUserId)) return 'owner';
  if (ownerEmail && String(userEmail ?? '').toLowerCase() === String(ownerEmail).toLowerCase()) return 'owner';
  const role = normalizeAdminRole(grantedRole);
  return role === 'member' ? null : role;
}

export function hasPermission({ level, permissions = [], permission } = {}) {
  if (level === 'owner' || level === 'admin') return true;
  if (level !== 'sub_admin') return false;
  return parsePermissions(permissions).includes(permission);
}

/**
 * Whether an actor may change a target's role or restriction. The owner is
 * untouchable; admins manage members and sub-admins (and may add admins), but
 * only the owner can demote another admin.
 */
export function canManageTarget({ actorLevel, actorId, targetLevel, targetId, action = 'role_change' } = {}) {
  if (!actorLevel) return { allowed: false, reason: 'You do not have admin access.' };
  if (targetLevel === 'owner') return { allowed: false, reason: 'The owner account is protected and cannot be changed.' };
  if (action === 'restrict' && String(targetId) === String(actorId)) return { allowed: false, reason: 'You cannot restrict your own account.' };
  if (actorLevel === 'owner') return { allowed: true, reason: '' };
  if (actorLevel === 'admin') {
    if (targetLevel === 'admin' && String(targetId) !== String(actorId)) return { allowed: false, reason: 'Only the owner can change another admin.' };
    return { allowed: true, reason: '' };
  }
  return { allowed: false, reason: 'Sub-admins cannot change roles or restrictions.' };
}

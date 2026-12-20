// Client-side RBAC without a database. The role sandbox, permission toggles and
// appeal overrides live in the self-healing resilient storage layer, and every
// change is mirrored into its sync outbox so it can be replayed to Supabase
// once the admin tables are migrated. The rules mirror shared/rbac.js.

import { ResilientStorage, type StorageLike } from './resilientStorage';

export type ClientRole = 'owner' | 'admin' | 'sub_admin' | 'member';
export type AppealDecision = 'approved' | 'denied';
export type AppealOverride = { appealId: string; decision: AppealDecision; note: string; at: string };

export type ClientRbacState = {
  activeRole: ClientRole;
  activeUserName: string;
  permissions: string[];
  appealOverrides: AppealOverride[];
  updatedAt: string;
};

export const SUB_ADMIN_PERMISSIONS = [
  'can_review_appeals',
  'can_restrict_or_unban_users',
  'can_manage_debates',
  'can_view_audit_logs',
  'can_invite_members',
  'can_create_multiple_accounts',
] as const;

export type SubAdminPermission = typeof SUB_ADMIN_PERMISSIONS[number];

export const PERMISSION_LABELS: Record<string, string> = {
  can_review_appeals: 'Review AI appeals',
  can_restrict_or_unban_users: 'Restrict or restore users',
  can_manage_debates: 'Manage debate content',
  can_view_audit_logs: 'View audit logs',
  can_invite_members: 'Invite members',
  can_create_multiple_accounts: 'Create multiple accounts',
};

export const ROLE_LABELS: Record<ClientRole, string> = {
  owner: 'Owner',
  admin: 'Admin',
  sub_admin: 'Sub-admin',
  member: 'Member',
};

const NAMESPACE = 'verdict-rbac';
const STATE_KEY = 'state';

export function createRbacStorage(storage?: StorageLike | null): ResilientStorage {
  return new ResilientStorage({ namespace: NAMESPACE, schemaVersion: 1, storage });
}

function nowIso(now?: Date): string {
  return (now ?? new Date()).toISOString();
}

export function defaultRbacState(now?: Date): ClientRbacState {
  return {
    activeRole: 'member',
    activeUserName: 'Local tester',
    permissions: [],
    appealOverrides: [],
    updatedAt: nowIso(now),
  };
}

export function normalizeClientRole(value: unknown): ClientRole {
  return value === 'owner' || value === 'admin' || value === 'sub_admin' ? value : 'member';
}

function sanitizeOverrides(value: unknown): AppealOverride[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap(entry => {
    if (!entry || typeof entry !== 'object') return [];
    const item = entry as Record<string, unknown>;
    if (typeof item.appealId !== 'string' || !item.appealId) return [];
    const decision: AppealDecision = item.decision === 'approved' ? 'approved' : 'denied';
    return [{ appealId: item.appealId.slice(0, 80), decision, note: String(item.note ?? '').slice(0, 300), at: String(item.at ?? '') }];
  }).slice(0, 100);
}

export function sanitizeRbacState(value: unknown, now?: Date): ClientRbacState {
  const fallback = defaultRbacState(now);
  if (!value || typeof value !== 'object') return fallback;
  const record = value as Record<string, unknown>;
  return {
    activeRole: normalizeClientRole(record.activeRole),
    activeUserName: typeof record.activeUserName === 'string' && record.activeUserName.trim() ? record.activeUserName.trim().slice(0, 80) : fallback.activeUserName,
    permissions: Array.isArray(record.permissions)
      ? SUB_ADMIN_PERMISSIONS.filter(permission => (record.permissions as unknown[]).includes(permission))
      : [],
    appealOverrides: sanitizeOverrides(record.appealOverrides),
    updatedAt: typeof record.updatedAt === 'string' && record.updatedAt ? record.updatedAt : fallback.updatedAt,
  };
}

export function loadRbacState(storage?: StorageLike | null): ClientRbacState {
  const store = createRbacStorage(storage);
  return sanitizeRbacState(store.read<unknown>(STATE_KEY, defaultRbacState()).data);
}

export function saveRbacState(state: ClientRbacState, storage?: StorageLike | null): { ok: boolean; error?: string } {
  const store = createRbacStorage(storage);
  return store.write(STATE_KEY, sanitizeRbacState(state));
}

export function setActiveRole(state: ClientRbacState, role: ClientRole, now?: Date): ClientRbacState {
  const activeRole = normalizeClientRole(role);
  return {
    ...state,
    activeRole,
    permissions: activeRole === 'sub_admin' ? [...SUB_ADMIN_PERMISSIONS] : [],
    updatedAt: nowIso(now),
  };
}

export function togglePermission(state: ClientRbacState, permission: string, now?: Date): ClientRbacState {
  if (!SUB_ADMIN_PERMISSIONS.includes(permission as SubAdminPermission)) return state;
  const has = state.permissions.includes(permission);
  return {
    ...state,
    permissions: has ? state.permissions.filter(item => item !== permission) : [...state.permissions, permission],
    updatedAt: nowIso(now),
  };
}

/** Mirror of shared/rbac.js hasPermission. */
export function canWithRole(role: ClientRole, permissions: string[], permission: string): boolean {
  if (role === 'owner' || role === 'admin') return true;
  if (role !== 'sub_admin') return false;
  return SubAdminPermissionList(permissions).includes(permission);
}

function SubAdminPermissionList(permissions: string[]): string[] {
  return SUB_ADMIN_PERMISSIONS.filter(item => Array.isArray(permissions) && permissions.includes(item));
}

/**
 * Mirror of shared/rbac.js canManageTarget: the owner is untouchable, an admin
 * cannot change another admin, and sub-admins cannot change roles at all.
 */
export function canManageClientTarget(input: { actorRole: ClientRole; actorId?: string; targetRole: ClientRole; targetId?: string; action?: 'role_change' | 'restrict' }): { allowed: boolean; reason: string } {
  const { actorRole, actorId = '', targetRole, targetId = '', action = 'role_change' } = input;
  if (actorRole === 'member') return { allowed: false, reason: 'You do not have admin access.' };
  if (targetRole === 'owner') return { allowed: false, reason: 'The owner account is protected and cannot be changed.' };
  if (action === 'restrict' && targetId && targetId === actorId) return { allowed: false, reason: 'You cannot restrict your own account.' };
  if (actorRole === 'owner') return { allowed: true, reason: '' };
  if (actorRole === 'admin') {
    if (targetRole === 'admin' && targetId !== actorId) return { allowed: false, reason: 'Only the owner can change another admin.' };
    return { allowed: true, reason: '' };
  }
  return { allowed: false, reason: 'Sub-admins cannot change roles or restrictions.' };
}

export function recordAppealOverride(state: ClientRbacState, appealId: string, decision: AppealDecision, note: string, now?: Date): ClientRbacState {
  const id = String(appealId ?? '').slice(0, 80);
  if (!id) return state;
  const override: AppealOverride = { appealId: id, decision, note: String(note ?? '').slice(0, 300), at: nowIso(now) };
  return {
    ...state,
    appealOverrides: [override, ...state.appealOverrides.filter(item => item.appealId !== id)].slice(0, 100),
    updatedAt: nowIso(now),
  };
}

export function appealOverrideFor(state: ClientRbacState, appealId: string): AppealOverride | null {
  return state.appealOverrides.find(item => item.appealId === appealId) ?? null;
}

/** Mirror a local change into the resilient-storage outbox for later replay. */
export function queueRbacSync(
  kind: 'role_change' | 'appeal_override',
  payload: Record<string, unknown>,
  storage?: StorageLike | null,
): { queued: boolean; taskId: string | null } {
  const store = createRbacStorage(storage);
  const task = store.queueOutbox(kind, { ...payload, queuedAt: nowIso() });
  return { queued: true, taskId: task.id };
}

export function pendingRbacTasks(storage?: StorageLike | null): number {
  return createRbacStorage(storage).outbox().filter(task => task.kind === 'role_change' || task.kind === 'appeal_override').length;
}

export type AdminLevel = 'owner' | 'admin' | 'sub_admin' | 'member' | null;
export type SubAdminPermission =
  | 'can_review_appeals'
  | 'can_restrict_or_unban_users'
  | 'can_manage_debates'
  | 'can_view_audit_logs'
  | 'can_invite_members'
  | 'can_create_multiple_accounts';

export const SUB_ADMIN_PERMISSIONS: readonly SubAdminPermission[];

export function parsePermissions(value: unknown): SubAdminPermission[];
export function normalizeAdminRole(value: unknown): AdminLevel;
export function adminLevelFor(input: { userId?: string; userEmail?: string; ownerUserId?: string; ownerEmail?: string; grantedRole?: string }): AdminLevel;
export function hasPermission(input: { level: AdminLevel; permissions?: SubAdminPermission[]; permission: SubAdminPermission }): boolean;
export function canManageTarget(input: { actorLevel: AdminLevel; actorId?: string; targetLevel: AdminLevel; targetId?: string; action?: 'role_change' | 'restrict' }): { allowed: boolean; reason: string };

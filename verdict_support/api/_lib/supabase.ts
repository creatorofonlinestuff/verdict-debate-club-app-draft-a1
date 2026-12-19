import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { adminLevelFor, parsePermissions, type AdminLevel, type SubAdminPermission } from '../../shared/rbac.js';
import { envValue, type Env } from './core.js';

// Supabase plumbing for the serverless API. User-scoped reads go through the
// caller's JWT so row level security applies; privileged writes (guest
// creation, counters, RBAC, audit) use the service role, which never reaches
// the browser.

export type CloudConfig = { url: string; anonKey: string; serviceKey: string };

export function readCloudConfig(env: Env): CloudConfig | null {
  const url = envValue(env, 'VITE_SUPABASE_URL') || envValue(env, 'SUPABASE_URL');
  const anonKey = envValue(env, 'VITE_SUPABASE_ANON_KEY') || envValue(env, 'SUPABASE_ANON_KEY');
  if (!url || !anonKey) return null;
  return { url: url.replace(/\/$/, ''), anonKey, serviceKey: envValue(env, 'SUPABASE_SERVICE_ROLE_KEY') };
}

export function userClient(config: CloudConfig, token: string): SupabaseClient {
  return createClient(config.url, config.anonKey, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: token ? { headers: { Authorization: `Bearer ${token}` } } : {},
  });
}

export function serviceClient(config: CloudConfig): SupabaseClient | null {
  return config.serviceKey
    ? createClient(config.url, config.serviceKey, { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false } })
    : null;
}

export type AuthUser = { id: string; email: string };

export async function verifyToken(config: CloudConfig, token: string): Promise<AuthUser | null> {
  if (!token || token.length > 4096) return null;
  try {
    const response = await fetch(`${config.url}/auth/v1/user`, {
      headers: { apikey: config.anonKey, authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(8000),
    });
    if (!response.ok) return null;
    const user = await response.json() as { id?: unknown; email?: unknown };
    return typeof user.id === 'string' ? { id: user.id, email: typeof user.email === 'string' ? user.email : '' } : null;
  } catch {
    return null;
  }
}

export type AdminContext = { level: AdminLevel; permissions: SubAdminPermission[]; storedRole: string };

export async function adminContextFor(client: SupabaseClient, user: AuthUser, env: Env): Promise<AdminContext> {
  const { data } = await client.from('admin_roles').select('role,permissions').eq('user_id', user.id).maybeSingle();
  const level = adminLevelFor({
    userId: user.id,
    userEmail: user.email,
    ownerUserId: envValue(env, 'OWNER_USER_ID'),
    ownerEmail: envValue(env, 'OWNER_EMAIL'),
    grantedRole: data?.role ?? '',
  });
  const raw = Array.isArray(data?.permissions) ? data!.permissions : parsePermissions(data?.permissions);
  const permissions = level === 'sub_admin' ? parsePermissions(raw) : level ? parsePermissions(['can_review_appeals', 'can_restrict_or_unban_users', 'can_manage_debates', 'can_view_audit_logs', 'can_invite_members', 'can_create_multiple_accounts']) : [];
  return { level, permissions, storedRole: data?.role ?? 'member' };
}

export type GuestState = { id: string; status: 'active' | 'restricted'; reason: string } | null;

export async function guestStateFor(client: SupabaseClient, userId: string): Promise<GuestState> {
  const { data } = await client.from('guest_sessions').select('id,status,restricted_reason').eq('user_id', userId).maybeSingle();
  return data ? { id: String(data.id), status: data.status === 'restricted' ? 'restricted' : 'active', reason: String(data.restricted_reason ?? '') } : null;
}

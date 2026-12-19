-- Verdict core for the serverless deployment: persistent guest identities,
-- abuse counters, restriction appeals, RBAC and audit logs.
-- Idempotent: safe to re-run. Depends on 202611200001_initial_foundation.sql
-- (public.profiles and helpers). The local SQLite server keeps its own copies
-- in server.mjs; this file is the cloud equivalent.
--
-- Privileged writes (guest creation, counters, role changes, audit) are done by
-- the serverless API with the Supabase service role. Client policies below only
-- ever grant a signed-in user read/inspect access to their own rows.

-- 1. Guest identities (no email required) ------------------------------------
create table if not exists public.guest_sessions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null unique references public.profiles(id) on delete cascade,
  secret_hash text not null,
  ip_hash text not null,
  device_hash text not null,
  status text not null default 'active' check (status in ('active', 'restricted')),
  restricted_reason text,
  created_at timestamptz not null default now(),
  last_seen_at timestamptz
);
create index if not exists guest_sessions_ip_idx on public.guest_sessions(ip_hash);
create index if not exists guest_sessions_device_idx on public.guest_sessions(device_hash);

-- 2. Abuse / rate-limit counters (service role only) ---------------------------
create table if not exists public.abuse_counters (
  id uuid primary key default gen_random_uuid(),
  signal_kind text not null check (signal_kind in ('ip', 'device')),
  signal_hash text not null,
  action text not null default 'guest_created',
  count integer not null default 1 check (count >= 0),
  window_started_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (signal_kind, signal_hash, action, window_started_at)
);
create index if not exists abuse_counters_signal_idx
  on public.abuse_counters(signal_kind, signal_hash, window_started_at desc);

-- 3. Firewall event log (service role only) ------------------------------------
create table if not exists public.access_events (
  id uuid primary key default gen_random_uuid(),
  ip_hash text not null,
  fingerprint_hash text not null,
  action text not null,
  detail text,
  created_at timestamptz not null default now()
);
create index if not exists access_events_ip_idx on public.access_events(ip_hash, created_at desc);

-- 4. Restriction appeals ------------------------------------------------------
create table if not exists public.restriction_appeals (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  justification text not null check (char_length(justification) between 20 and 2000),
  decision jsonb not null default '{}'::jsonb,
  approved boolean not null default false,
  reviewed_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now()
);
create index if not exists restriction_appeals_user_idx on public.restriction_appeals(user_id, created_at desc);

-- 5. Hierarchical RBAC ---------------------------------------------------------
create table if not exists public.admin_roles (
  user_id uuid primary key references public.profiles(id) on delete cascade,
  role text not null check (role in ('admin', 'sub_admin')),
  permissions text[] not null default '{}',
  granted_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- 6. Audit trail (service role only) -------------------------------------------
create table if not exists public.admin_audit_logs (
  id uuid primary key default gen_random_uuid(),
  actor_id uuid,
  target_user_id uuid,
  action text not null,
  detail text,
  created_at timestamptz not null default now()
);
create index if not exists admin_audit_created_idx on public.admin_audit_logs(created_at desc);

-- 7. Single-use admin invites --------------------------------------------------
create table if not exists public.admin_invites (
  id uuid primary key default gen_random_uuid(),
  code_hash text not null unique,
  created_by uuid not null references public.profiles(id) on delete cascade,
  created_at timestamptz not null default now(),
  used_at timestamptz,
  used_by uuid
);

-- Row level security -----------------------------------------------------------
alter table public.guest_sessions enable row level security;
alter table public.abuse_counters enable row level security;
alter table public.access_events enable row level security;
alter table public.restriction_appeals enable row level security;
alter table public.admin_roles enable row level security;
alter table public.admin_audit_logs enable row level security;
alter table public.admin_invites enable row level security;

drop policy if exists "Guests read their own session" on public.guest_sessions;
create policy "Guests read their own session" on public.guest_sessions
  for select to authenticated using (user_id = auth.uid());

drop policy if exists "Users read own appeals" on public.restriction_appeals;
create policy "Users read own appeals" on public.restriction_appeals
  for select to authenticated using (user_id = auth.uid());

drop policy if exists "Users submit own appeals" on public.restriction_appeals;
create policy "Users submit own appeals" on public.restriction_appeals
  for insert to authenticated with check (user_id = auth.uid());

drop policy if exists "Users read own admin role" on public.admin_roles;
create policy "Users read own admin role" on public.admin_roles
  for select to authenticated using (user_id = auth.uid());

-- abuse_counters, access_events, admin_audit_logs and admin_invites stay
-- policy-free on purpose: only the service role (the serverless API) may touch
-- them, and RLS denies every client request when no policy matches.

drop trigger if exists admin_roles_updated_at on public.admin_roles;
create trigger admin_roles_updated_at before update on public.admin_roles
  for each row execute function public.set_updated_at();

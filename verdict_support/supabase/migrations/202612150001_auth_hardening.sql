-- Verdict Support auth hardening: Firebase linkage, self-healing profiles.
--
-- Apply after 202611200001_initial_foundation.sql. Safe to run once on an
-- existing project (columns/RPC are idempotent via IF NOT EXISTS / OR REPLACE;
-- the trigger function is replaced wholesale).
--
-- What changes and why:
--   * profiles.email / firebase_uid / auth_providers — bookkeeping columns so
--     a Firebase social identity (see FIREBASE_SUPABASE_AUTH.md) can be linked
--     to the canonical Supabase profile, and so support/debug queries do not
--     need to join auth.users. Email is denormalised read-model data only;
--     auth.users remains the identity source of truth.
--   * handle_new_user() now populates email + providers from the auth record
--     and accepts a firebase_uid supplied in user_metadata (first bridge).
--   * ensure_my_profile() RPC lets an authenticated user create *only their
--     own* missing profile row (trigger missed it, legacy user, restored
--     backup). It cannot set a role — always 'student' — so it does not weaken
--     the "roles are administrator-provisioned" rule in the foundation schema.
--   * protect_profile_role() is unchanged: clients still cannot self-promote.

alter table public.profiles
  add column if not exists email text,
  add column if not exists firebase_uid text,
  add column if not exists auth_providers text[] not null default '{}';

-- One Firebase identity links to at most one Supabase profile.
create unique index if not exists profiles_firebase_uid_idx
  on public.profiles (firebase_uid) where firebase_uid is not null;
create index if not exists profiles_email_idx
  on public.profiles (lower(email)) where email is not null;

-- Backfill denormalised email / provider info for existing users.
update public.profiles p
set email = u.email,
    auth_providers = coalesce(
      (select array_agg(distinct provider) from auth.identities i where i.user_id = u.id),
      p.auth_providers)
from auth.users u
where u.id = p.id;

create or replace function public.handle_new_user()
returns trigger language plpgsql security definer set search_path = public
as $$ begin
  insert into public.profiles(id, display_name, role, email, firebase_uid, auth_providers)
  values(
    new.id,
    coalesce(
      nullif(trim(new.raw_user_meta_data->>'display_name'), ''),
      nullif(trim(new.raw_user_meta_data->>'full_name'), ''),
      nullif(trim(new.raw_user_meta_data->>'name'), ''),
      split_part(new.email, '@', 1)
    ),
    'student',
    lower(new.email),
    nullif(trim(new.raw_user_meta_data->>'firebase_uid'), ''),
    coalesce(
      (select array_agg(distinct provider) from auth.identities i where i.user_id = new.id),
      array[new.raw_app_meta_data->>'provider']
    )
  )
  on conflict (id) do nothing;
  return new;
end; $$;
-- Trigger `on_auth_user_created` from the foundation migration already calls
-- this function; replacing the function body is sufficient.

-- Self-healing profile provisioning for the signed-in user only.
create or replace function public.ensure_my_profile()
returns public.profiles language plpgsql security definer set search_path = public
as $$
declare
  caller uuid := auth.uid();
  caller_email text;
  caller_meta jsonb;
  result_row public.profiles;
begin
  if caller is null then
    raise exception 'ensure_my_profile requires an authenticated caller.';
  end if;

  select email, raw_user_meta_data into caller_email, caller_meta
  from auth.users where id = caller;

  insert into public.profiles(id, display_name, role, email, firebase_uid, auth_providers)
  values(
    caller,
    coalesce(
      nullif(trim(caller_meta->>'display_name'), ''),
      nullif(trim(caller_meta->>'full_name'), ''),
      nullif(trim(caller_meta->>'name'), ''),
      split_part(caller_email, '@', 1)
    ),
    'student',
    lower(caller_email),
    nullif(trim(caller_meta->>'firebase_uid'), ''),
    '{}'
  )
  on conflict (id) do nothing;

  -- Keep the denormalised email current if the auth record changed.
  update public.profiles
  set email = lower(caller_email)
  where id = caller and email is distinct from lower(caller_email);

  select * into result_row from public.profiles where id = caller;
  return result_row;
end; $$;

revoke all on function public.ensure_my_profile() from public;
grant execute on function public.ensure_my_profile() to authenticated;

-- Users may record (never change away from) their own Firebase linkage.
-- firebase_uid is written only by the bridge code path in lib/auth.ts; the
-- protect_profile_role trigger still blocks any role change by clients.
comment on column public.profiles.firebase_uid is
  'Firebase Auth uid linked via the social bridge (FIREBASE_SUPABASE_AUTH.md). Bookkeeping only; Supabase auth.users owns identity.';
comment on column public.profiles.email is
  'Denormalised copy of auth.users.email for support queries. Never use as an authentication check.';

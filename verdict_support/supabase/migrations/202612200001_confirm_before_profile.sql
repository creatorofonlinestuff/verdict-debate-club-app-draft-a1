-- Materialise a profile only once the identity is confirmed.
--
-- Before this migration the auth.users INSERT trigger created a
-- public.profiles row the moment someone typed an email - before they had
-- proved they own it. Abandoned or mistyped sign-ups therefore looked like
-- real accounts, and a stranger could occupy a display name.
--
-- The trigger now:
--   * skips unconfirmed email/password identities on INSERT, and
--   * runs again when auth.users.email_confirmed_at is set, so the profile is
--     created exactly once, at confirmation.
-- OAuth identities arrive already verified, so they keep provisioning on the
-- first insert. Rows created by the old trigger are left untouched.

create or replace function public.handle_new_user()
returns trigger language plpgsql security definer set search_path = public
as $$ begin
  if new.email is not null
     and new.email_confirmed_at is null
     and coalesce(new.raw_app_meta_data->>'provider', 'email') = 'email' then
    return new;
  end if;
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

drop trigger if exists on_auth_user_confirmed on auth.users;
create trigger on_auth_user_confirmed
after update of email_confirmed_at on auth.users
for each row
when (old.email_confirmed_at is null and new.email_confirmed_at is not null)
execute procedure public.handle_new_user();

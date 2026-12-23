-- Defence in depth for the sealed-ballot evidence chain.
--
-- The previous migration made released ballots immutable and appended every
-- submission/release to the audit ledger. Two operational gaps remained:
--
--   1. Teardown was impossible: a cascaded room delete tripped the ballot
--      guard, so ephemeral RLS fixtures could never be cleaned up.
--   2. Only RLS protected the audit ledger. A service-role route (or any
--      role that bypasses RLS) could still rewrite or erase history.
--
-- This migration keeps evidence immutable for every request path while
-- letting the service role perform an explicit teardown, and adds a guard on
-- the ledger itself so history is append-only even for bypassing roles.

-- 1. Who is asking? -----------------------------------------------------------
-- PostgREST sets `role` (and the JWT claim) for the request. Both are checked
-- so the predicate is correct inside SECURITY DEFINER trigger functions too.
create or replace function public.is_service_role()
returns boolean
language sql stable
as $$
  select coalesce(current_setting('role', true), '') = 'service_role'
      or coalesce(current_setting('request.jwt.claim.role', true), '') = 'service_role';
$$;

revoke all on function public.is_service_role() from public, anon, authenticated;

-- 2. Ballot teardown ----------------------------------------------------------
-- Everything stays immutable except DELETE by the service role. That is the
-- only path used by sandbox cleanup; a chair or judge still cannot delete.
create or replace function public.protect_club_ballot()
returns trigger
language plpgsql
security definer set search_path = public
as $$
begin
  if tg_op = 'DELETE' then
    if public.is_service_role() then
      return old;
    end if;
    raise exception 'Club ballots are immutable.';
  end if;
  if tg_op = 'INSERT' then
    -- A ballot is always born sealed; release is a separate, audited step.
    new.ballot_released = false;
    new.released_by = null;
    new.released_at = null;
    new.updated_at = now();
    return new;
  end if;
  if old.ballot_released then
    raise exception 'Released club ballots are immutable.';
  end if;
  -- A chair who is not the author may only release, never rewrite the draft.
  if auth.uid() is distinct from old.judge_id
    and (new.ballot is distinct from old.ballot
      or new.speaker_scores is distinct from old.speaker_scores
      or new.panel_notes is distinct from old.panel_notes
      or new.judge_id is distinct from old.judge_id)
  then
    raise exception 'The chair may only release a judge ballot, not rewrite it.';
  end if;
  if new.ballot_released and not old.ballot_released then
    if not public.is_round_chair(old.round_id) then
      raise exception 'Only the chair can release a ballot.';
    end if;
    new.released_by = auth.uid();
    new.released_at = now();
  elsif new.ballot_released is distinct from old.ballot_released then
    raise exception 'Ballot release cannot be reversed.';
  end if;
  new.updated_at = now();
  return new;
end;
$$;

-- 3. The audit ledger is append-only even for bypassing roles ----------------
create or replace function public.protect_debate_audit()
returns trigger
language plpgsql
security definer set search_path = public
as $$
begin
  if tg_op = 'UPDATE' then
    raise exception 'The debate audit ledger is append-only.';
  end if;
  -- DELETE is allowed only for service-role teardown (a room cascade).
  if not public.is_service_role() then
    raise exception 'The debate audit ledger is append-only.';
  end if;
  return old;
end;
$$;

drop trigger if exists debate_audit_immutable on public.debate_audit_events;
create trigger debate_audit_immutable
  before update or delete on public.debate_audit_events
  for each row execute function public.protect_debate_audit();

-- 4. One chair per round ------------------------------------------------------
-- `is_round_chair` trusts the chair seat marker, so a second chair seat would
-- silently widen release authority. Enforced with a trigger instead of a
-- unique index so a legacy duplicate cannot block the migration.
create or replace function public.enforce_single_chair()
returns trigger
language plpgsql
security definer set search_path = public
as $$
begin
  if new.role = 'judge' and coalesce(new.metadata->>'seat_role', '') = 'chair' then
    if exists (
      select 1 from public.round_participants
      where round_id = new.round_id
        and role = 'judge'
        and coalesce(metadata->>'seat_role', '') = 'chair'
        and seat <> new.seat
    ) then
      raise exception 'This round already has a chair.';
    end if;
  end if;
  return new;
end;
$$;

drop trigger if exists round_participants_single_chair on public.round_participants;
create trigger round_participants_single_chair
  before insert or update of role, metadata on public.round_participants
  for each row execute function public.enforce_single_chair();

-- 5. Seat role markers stay inside the known vocabulary ----------------------
alter table public.round_participants
  drop constraint if exists round_participants_seat_role_check;
alter table public.round_participants
  add constraint round_participants_seat_role_check
  check (
    metadata->>'seat_role' is null
    or metadata->>'seat_role' in ('chair', 'wing', 'panel', 'trainee')
  ) not valid;

comment on function public.is_service_role() is 'True only for a PostgREST request authenticated with the service role; used to scope teardown deletes.';
comment on trigger debate_audit_immutable on public.debate_audit_events is 'The adjudication ledger can never be rewritten; service-role teardown may delete.';

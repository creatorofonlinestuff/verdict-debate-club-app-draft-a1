-- Club security: sealed judge ballots, seat/role constraints and an append-only
-- audit ledger. Idempotent and additive: it never drops debate data.
--
-- Threat model: a debater or spectator opens DevTools and talks to PostgREST or
-- supabase_realtime directly. Client-side masking is not a defence. A sealed
-- ballot must therefore return zero rows from Postgres itself until the chair
-- performs a validated release transition.

-- 1. Helpers -----------------------------------------------------------------
-- Security definer with a pinned search path: policies never re-enter RLS on
-- another table and the checks stay fast.

create or replace function public.is_round_chair(target_round uuid)
returns boolean
language sql stable security definer set search_path = public
as $$
  select exists (
    select 1 from public.debate_rounds r
    where r.id = target_round and r.created_by = auth.uid()
  ) or exists (
    select 1 from public.round_participants p
    where p.round_id = target_round
      and p.user_id = auth.uid()
      and p.role = 'judge'
      and coalesce(p.metadata->>'seat_role', '') = 'chair'
  );
$$;

-- A spectator (or a seat-less lurker) is not a contributor. Used by the flow
-- insert policy so an observer can never mutate the flow at the database layer.
create or replace function public.is_round_contributor(target_round uuid)
returns boolean
language sql stable security definer set search_path = public
as $$
  select exists (
    select 1 from public.round_participants p
    where p.round_id = target_round
      and p.user_id = auth.uid()
      and p.role in ('speaker', 'judge', 'coach')
  );
$$;

revoke all on function public.is_round_chair(uuid) from public;
revoke all on function public.is_round_contributor(uuid) from public;
grant execute on function public.is_round_chair(uuid) to authenticated;
grant execute on function public.is_round_contributor(uuid) to authenticated;

-- 2. Sealed ballots -----------------------------------------------------------
create table if not exists public.club_ballots (
  id uuid primary key default gen_random_uuid(),
  round_id uuid not null references public.debate_rounds(id) on delete cascade,
  judge_id uuid not null references public.profiles(id) on delete cascade,
  -- Full ballot payload: winner, margin, rfd, voting issues.
  ballot jsonb not null default '{}'::jsonb check (jsonb_typeof(ballot) = 'object'),
  -- [{ segmentIndex, speaker, points, scale }]
  speaker_scores jsonb not null default '[]'::jsonb check (jsonb_typeof(speaker_scores) = 'array'),
  panel_notes text not null default '' check (length(panel_notes) <= 20000),
  ballot_released boolean not null default false,
  released_by uuid references public.profiles(id) on delete set null,
  released_at timestamptz,
  submitted_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (round_id, judge_id)
);

create index if not exists club_ballots_round_idx on public.club_ballots(round_id, ballot_released);
create index if not exists club_ballots_judge_idx on public.club_ballots(judge_id);

alter table public.club_ballots enable row level security;

-- Read: the submitting judge always; the chair/manager always; everyone else
-- only after release. An unreleased row is invisible to a debater/spectator.
drop policy if exists "Read sealed club ballots" on public.club_ballots;
create policy "Read sealed club ballots" on public.club_ballots
  for select to authenticated
  using (
    judge_id = auth.uid()
    or public.is_round_chair(round_id)
    or public.can_manage_round(round_id)
    or (ballot_released and public.can_view_round(round_id))
  );

drop policy if exists "Judges submit own club ballots" on public.club_ballots;
create policy "Judges submit own club ballots" on public.club_ballots
  for insert to authenticated
  with check (
    judge_id = auth.uid()
    and public.is_round_judge(round_id)
    and public.can_view_round(round_id)
  );

-- A judge edits only their own draft; the chair may edit any draft to release it.
drop policy if exists "Judges edit own draft ballots" on public.club_ballots;
create policy "Judges edit own draft ballots" on public.club_ballots
  for update to authenticated
  using (judge_id = auth.uid() and not ballot_released)
  with check (judge_id = auth.uid());

drop policy if exists "Chair releases panel ballots" on public.club_ballots;
create policy "Chair releases panel ballots" on public.club_ballots
  for update to authenticated
  using (public.is_round_chair(round_id))
  with check (public.is_round_chair(round_id));

-- No delete policy: a ballot is evidence and stays.

-- 3. Release + immutability trigger -------------------------------------------
create or replace function public.protect_club_ballot()
returns trigger
language plpgsql
security definer set search_path = public
as $$
begin
  if tg_op = 'DELETE' then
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

drop trigger if exists club_ballots_guard on public.club_ballots;
create trigger club_ballots_guard
  before insert or update or delete on public.club_ballots
  for each row execute function public.protect_club_ballot();

-- 4. Append-only audit ledger ------------------------------------------------
create table if not exists public.debate_audit_events (
  id uuid primary key default gen_random_uuid(),
  round_id uuid references public.debate_rounds(id) on delete cascade,
  actor_id uuid references public.profiles(id) on delete set null,
  action text not null check (action in (
    'BALLOT_SUBMITTED', 'BALLOT_RELEASED', 'SEAT_OVERRIDDEN', 'ROUND_PAIRED',
    'RESULT_OVERRIDDEN', 'TIMER_DISPUTE'
  )),
  detail jsonb not null default '{}'::jsonb check (jsonb_typeof(detail) = 'object'),
  created_at timestamptz not null default now()
);

create index if not exists debate_audit_round_idx on public.debate_audit_events(round_id, created_at desc);

alter table public.debate_audit_events enable row level security;

drop policy if exists "Managers read debate audit" on public.debate_audit_events;
create policy "Managers read debate audit" on public.debate_audit_events
  for select to authenticated
  using (public.can_manage_round(round_id) or public.is_round_chair(round_id));

drop policy if exists "Judges append debate audit" on public.debate_audit_events;
create policy "Judges append debate audit" on public.debate_audit_events
  for insert to authenticated
  with check (
    actor_id = auth.uid()
    and (public.can_manage_round(round_id) or public.is_round_judge(round_id))
  );

-- No update/delete policy: the ledger is append-only.

create or replace function public.audit_club_ballot()
returns trigger
language plpgsql
security definer set search_path = public
as $$
begin
  if tg_op = 'INSERT' then
    insert into public.debate_audit_events(round_id, actor_id, action, detail)
    values (new.round_id, new.judge_id, 'BALLOT_SUBMITTED', jsonb_build_object('ballot', new.id, 'judge', new.judge_id));
  elsif tg_op = 'UPDATE' and new.ballot_released and not old.ballot_released then
    insert into public.debate_audit_events(round_id, actor_id, action, detail)
    values (new.round_id, auth.uid(), 'BALLOT_RELEASED', jsonb_build_object('ballot', new.id, 'judge', new.judge_id, 'releasedBy', new.released_by));
  end if;
  return new;
end;
$$;

drop trigger if exists club_ballots_audit on public.club_ballots;
create trigger club_ballots_audit
  after insert or update on public.club_ballots
  for each row execute function public.audit_club_ballot();

-- 5. Seat and role constraints ------------------------------------------------
-- One seat per user per round: no Prop + Judge double-dipping.
create unique index if not exists round_participants_one_seat_per_user
  on public.round_participants(round_id, user_id)
  where user_id is not null;

create or replace function public.enforce_round_seat_capacity()
returns trigger
language plpgsql
security definer set search_path = public
as $$
declare
  slug text;
  speaker_cap integer;
  speakers integer;
  judges integer;
  observers integer;
begin
  select coalesce(format_slug, 'wsdc') into slug from public.debate_rounds where id = new.round_id;
  speaker_cap := case slug when 'bp' then 8 when 'wsdc' then 6 when 'pf' then 4 when 'ld' then 2 else 8 end;

  if new.role = 'speaker' then
    select count(*) into speakers from public.round_participants
      where round_id = new.round_id and role = 'speaker' and seat <> new.seat;
    if speakers >= speaker_cap then raise exception 'This round already has its % speakers.', speaker_cap; end if;
  elsif new.role = 'judge' then
    select count(*) into judges from public.round_participants
      where round_id = new.round_id and role = 'judge' and seat <> new.seat;
    if judges >= 5 then raise exception 'This round already has its judge panel.'; end if;
  else
    select count(*) into observers from public.round_participants
      where round_id = new.round_id and role in ('coach', 'observer') and seat <> new.seat;
    if observers >= 10 then raise exception 'This round already has its spectator limit.'; end if;
  end if;
  return new;
end;
$$;

drop trigger if exists round_participants_capacity on public.round_participants;
create trigger round_participants_capacity
  before insert or update of role, round_id on public.round_participants
  for each row execute function public.enforce_round_seat_capacity();

-- 6. Spectators cannot write the flow ---------------------------------------
-- The reconciled production schema keeps Papertrail's debate_flow_nodes.
drop policy if exists "Participants add flow" on public.debate_flow_nodes;
create policy "Participants add flow" on public.debate_flow_nodes
  for insert to authenticated
  with check (
    author_id = auth.uid()
    and public.can_contribute_round(round_id)
    and public.is_round_contributor(round_id)
  );

-- 7. Grants ------------------------------------------------------------------
grant select, insert, update on public.club_ballots to authenticated;
grant select, insert on public.debate_audit_events to authenticated;

comment on table public.club_ballots is 'Sealed judge ballots; invisible to debaters and spectators until the chair releases them.';
comment on table public.debate_audit_events is 'Append-only adjudication ledger with server timestamps.';

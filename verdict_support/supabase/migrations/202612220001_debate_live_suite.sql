-- Debate club & live adjudication suite. Every round-shaped concept lives in
-- JSONB so a school can invent a format, rubric or ballot field without a
-- migration: formats hold their speech line-up, rounds hold the timer / POI
-- queue snapshot, flow nodes hold the card, telemetry holds pacing metrics and
-- ballots hold the RFD, speaker scores and clash summary.
--
-- Idempotent: safe to re-run. Depends on 202611200001_initial_foundation.sql
-- (public.profiles and public.is_assigned_mentor).

-- 1. Formats ------------------------------------------------------------------
create table if not exists public.debate_formats (
  id uuid primary key default gen_random_uuid(),
  slug text not null unique check (slug ~ '^[a-z0-9][a-z0-9-]{1,60}$'),
  name text not null check (length(trim(name)) between 2 and 120),
  description text not null default '',
  is_system boolean not null default false,
  created_by uuid references public.profiles(id) on delete cascade,
  config jsonb not null default '{}'::jsonb check (jsonb_typeof(config) = 'object'),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (is_system or created_by is not null)
);

-- 2. Clubs and membership -----------------------------------------------------
create table if not exists public.debate_clubs (
  id uuid primary key default gen_random_uuid(),
  name text not null check (length(trim(name)) between 2 and 120),
  owner_id uuid not null references public.profiles(id) on delete cascade,
  join_code_hash text,
  settings jsonb not null default '{}'::jsonb check (jsonb_typeof(settings) = 'object'),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.debate_club_members (
  club_id uuid not null references public.debate_clubs(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade,
  role text not null default 'speaker' check (role in ('coach', 'speaker', 'judge')),
  joined_at timestamptz not null default now(),
  primary key (club_id, user_id)
);

-- Formats can be shared with a club after the clubs table exists.
alter table public.debate_formats add column if not exists club_id uuid references public.debate_clubs(id) on delete set null;

-- 3. Rounds -------------------------------------------------------------------
create table if not exists public.debate_rounds (
  id uuid primary key default gen_random_uuid(),
  club_id uuid references public.debate_clubs(id) on delete set null,
  format_id uuid references public.debate_formats(id) on delete set null,
  format_slug text not null default 'wsdc',
  motion text not null check (length(trim(motion)) between 3 and 500),
  round_label text not null default '',
  status text not null default 'draft' check (status in ('draft', 'live', 'completed', 'void')),
  -- Snapshot of the format at round start, so editing a format never rewrites history.
  format_config jsonb not null default '{}'::jsonb check (jsonb_typeof(format_config) = 'object'),
  -- Teacher controls: attempt limits, mastery thresholds, AI hint visibility, stakes.
  settings jsonb not null default '{}'::jsonb check (jsonb_typeof(settings) = 'object'),
  -- Live snapshot: timer, prep clock, current segment, POI queue counters.
  state jsonb not null default '{}'::jsonb check (jsonb_typeof(state) = 'object'),
  board_id uuid references public.boards(id) on delete set null,
  created_by uuid not null references public.profiles(id) on delete cascade,
  started_at timestamptz,
  ended_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.round_participants (
  round_id uuid not null references public.debate_rounds(id) on delete cascade,
  seat integer not null check (seat >= 0),
  user_id uuid references public.profiles(id) on delete set null,
  display_name text not null default '' check (length(display_name) <= 120),
  side text not null default 'neutral' check (side in ('proposition', 'opposition', 'neutral')),
  role text not null default 'speaker' check (role in ('speaker', 'judge', 'coach', 'observer')),
  metadata jsonb not null default '{}'::jsonb check (jsonb_typeof(metadata) = 'object'),
  primary key (round_id, seat)
);

-- 4. Digital flow nodes (drag-and-drop board) ---------------------------------
create table if not exists public.flow_nodes (
  id uuid primary key default gen_random_uuid(),
  round_id uuid not null references public.debate_rounds(id) on delete cascade,
  segment_index integer not null check (segment_index >= 0),
  position integer not null default 0 check (position >= 0),
  side text not null default 'neutral' check (side in ('proposition', 'opposition', 'neutral')),
  kind text not null default 'argument' check (kind in ('argument', 'rebuttal', 'extension', 'poi', 'weighing')),
  parent_id uuid references public.flow_nodes(id) on delete set null,
  thread_id text,
  -- { claim, warrant, impact, source, status, createdAt }
  card jsonb not null default '{}'::jsonb check (jsonb_typeof(card) = 'object'),
  author_id uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- 5. Speech telemetry ---------------------------------------------------------
create table if not exists public.speech_telemetry (
  id uuid primary key default gen_random_uuid(),
  round_id uuid not null references public.debate_rounds(id) on delete cascade,
  segment_index integer not null check (segment_index >= 0),
  speaker_label text not null default '',
  source text not null default 'browser' check (source in ('browser', 'cloud', 'manual')),
  transcript text not null default '' check (length(transcript) <= 200000),
  -- { words, wordsPerMinute, fillers, hedges, pace, chunks, speakerTimeline }
  metrics jsonb not null default '{}'::jsonb check (jsonb_typeof(metrics) = 'object'),
  created_by uuid references public.profiles(id) on delete set null,
  captured_at timestamptz not null default now()
);

-- 6. POI events ---------------------------------------------------------------
create table if not exists public.poi_events (
  id uuid primary key default gen_random_uuid(),
  round_id uuid not null references public.debate_rounds(id) on delete cascade,
  segment_index integer not null check (segment_index >= 0),
  from_side text not null check (from_side in ('proposition', 'opposition')),
  from_label text not null default '',
  status text not null default 'pending' check (status in ('pending', 'accepted', 'declined', 'expired', 'withdrawn')),
  offered_at timestamptz not null default now(),
  resolved_at timestamptz,
  payload jsonb not null default '{}'::jsonb check (jsonb_typeof(payload) = 'object')
);

-- 7. Ballots ------------------------------------------------------------------
create table if not exists public.round_ballots (
  id uuid primary key default gen_random_uuid(),
  round_id uuid not null references public.debate_rounds(id) on delete cascade,
  judge_label text not null default '',
  winner text not null default 'tie' check (winner in ('proposition', 'opposition', 'tie')),
  decision_margin numeric(8,3) not null default 0 check (decision_margin >= 0),
  rfd text not null default '' check (length(rfd) <= 50000),
  -- [{ segmentIndex, speaker, points, scale, rubric }]
  speaker_scores jsonb not null default '[]'::jsonb check (jsonb_typeof(speaker_scores) = 'array'),
  -- { propositionSurviving, oppositionSurviving, dropped }
  clash jsonb not null default '{}'::jsonb check (jsonb_typeof(clash) = 'object'),
  fallacy_alerts jsonb not null default '[]'::jsonb check (jsonb_typeof(fallacy_alerts) = 'array'),
  sealed boolean not null default false,
  sealed_at timestamptz,
  created_by uuid not null references public.profiles(id) on delete cascade,
  created_at timestamptz not null default now(),
  unique (round_id, created_by)
);

-- 8. Debate-specific rubric boards -------------------------------------------
create table if not exists public.debate_rubrics (
  id uuid primary key default gen_random_uuid(),
  name text not null check (length(trim(name)) between 2 and 120),
  format_slug text not null default 'wsdc',
  is_system boolean not null default false,
  created_by uuid references public.profiles(id) on delete cascade,
  club_id uuid references public.debate_clubs(id) on delete set null,
  -- [{ id, label, weight, descriptors: { 1: '...', 2: '...' } }]
  criteria jsonb not null default '[]'::jsonb check (jsonb_typeof(criteria) = 'array'),
  -- { min, max, band, scale: 'wsdc' | 'bp' | 'points' }
  scale jsonb not null default '{"min":60,"max":80,"scale":"wsdc"}'::jsonb check (jsonb_typeof(scale) = 'object'),
  aggregation jsonb not null default '{"method":"weighted_mean"}'::jsonb check (jsonb_typeof(aggregation) = 'object'),
  created_at timestamptz not null default now(),
  check (is_system or created_by is not null)
);

-- 9. Prep room locks ----------------------------------------------------------
create table if not exists public.prep_room_locks (
  round_id uuid primary key references public.debate_rounds(id) on delete cascade,
  locked boolean not null default true,
  locked_at timestamptz not null default now(),
  locked_by uuid references public.profiles(id) on delete set null,
  outline jsonb not null default '{}'::jsonb check (jsonb_typeof(outline) = 'object')
);

-- Indexes ---------------------------------------------------------------------
create index if not exists debate_formats_owner_idx on public.debate_formats(created_by);
create index if not exists debate_formats_club_idx on public.debate_formats(club_id);
create index if not exists debate_clubs_owner_idx on public.debate_clubs(owner_id);
create index if not exists debate_club_members_user_idx on public.debate_club_members(user_id);
create index if not exists debate_rounds_club_idx on public.debate_rounds(club_id, created_at desc);
create index if not exists debate_rounds_owner_idx on public.debate_rounds(created_by, created_at desc);
create index if not exists debate_rounds_status_idx on public.debate_rounds(status);
create index if not exists debate_rounds_state_gin on public.debate_rounds using gin (state jsonb_path_ops);
create index if not exists round_participants_user_idx on public.round_participants(user_id);
create index if not exists flow_nodes_round_idx on public.flow_nodes(round_id, segment_index, position);
create index if not exists flow_nodes_parent_idx on public.flow_nodes(parent_id);
create index if not exists flow_nodes_card_gin on public.flow_nodes using gin (card jsonb_path_ops);
create index if not exists speech_telemetry_round_idx on public.speech_telemetry(round_id, segment_index, captured_at desc);
create index if not exists speech_telemetry_metrics_gin on public.speech_telemetry using gin (metrics jsonb_path_ops);
create index if not exists poi_events_round_idx on public.poi_events(round_id, segment_index, offered_at);
create index if not exists round_ballots_round_idx on public.round_ballots(round_id, created_at desc);
create index if not exists debate_rubrics_owner_idx on public.debate_rubrics(created_by);
create index if not exists debate_rubrics_club_idx on public.debate_rubrics(club_id);

-- Re-runs on a database that already has the table still get the seal column.
alter table public.round_ballots add column if not exists sealed_at timestamptz;

-- Access helpers --------------------------------------------------------------
-- Security definer so a policy never re-enters RLS on another table (which can
-- recurse: clubs -> members -> clubs) and so the checks stay fast. The search
-- path is pinned, and execute is limited to signed-in users below.
create or replace function public.is_club_member(target_club uuid)
returns boolean
language sql stable security definer set search_path = public
as $$
  select exists (
    select 1 from public.debate_club_members m
    where m.club_id = target_club and m.user_id = auth.uid()
  );
$$;

create or replace function public.is_club_admin(target_club uuid)
returns boolean
language sql stable security definer set search_path = public
as $$
  select exists (
    select 1 from public.debate_clubs c
    where c.id = target_club and c.owner_id = auth.uid()
  ) or exists (
    select 1 from public.debate_club_members m
    where m.club_id = target_club and m.user_id = auth.uid() and m.role = 'coach'
  );
$$;

create or replace function public.can_view_round(target_round uuid)
returns boolean
language sql stable security definer set search_path = public
as $$
  select exists (
    select 1 from public.debate_rounds r
    where r.id = target_round
      and (
        r.created_by = auth.uid()
        or public.is_assigned_mentor(r.created_by)
        or exists (select 1 from public.round_participants p where p.round_id = r.id and p.user_id = auth.uid())
        or (r.club_id is not null and public.is_club_member(r.club_id))
      )
  );
$$;

create or replace function public.can_manage_round(target_round uuid)
returns boolean
language sql stable security definer set search_path = public
as $$
  select exists (
    select 1 from public.debate_rounds r
    where r.id = target_round
      and (
        r.created_by = auth.uid()
        or (r.club_id is not null and public.is_club_admin(r.club_id))
      )
  );
$$;

create or replace function public.is_round_judge(target_round uuid)
returns boolean
language sql stable security definer set search_path = public
as $$
  select exists (
    select 1 from public.round_participants p
    where p.round_id = target_round and p.user_id = auth.uid() and p.role = 'judge'
  );
$$;

create or replace function public.is_round_speaker(target_round uuid, target_side text default null)
returns boolean
language sql stable security definer set search_path = public
as $$
  select exists (
    select 1 from public.round_participants p
    where p.round_id = target_round
      and p.user_id = auth.uid()
      and p.role = 'speaker'
      and (target_side is null or p.side = target_side)
  );
$$;

-- A round is writable by participants only while it is live.
create or replace function public.can_contribute_round(target_round uuid)
returns boolean
language sql stable security definer set search_path = public
as $$
  select exists (select 1 from public.debate_rounds r where r.id = target_round and r.status = 'live')
    and public.can_view_round(target_round);
$$;

revoke all on function public.is_club_member(uuid) from public;
revoke all on function public.is_club_admin(uuid) from public;
revoke all on function public.can_view_round(uuid) from public;
revoke all on function public.can_manage_round(uuid) from public;
revoke all on function public.is_round_judge(uuid) from public;
revoke all on function public.is_round_speaker(uuid, text) from public;
revoke all on function public.can_contribute_round(uuid) from public;
grant execute on function public.is_club_member(uuid) to authenticated;
grant execute on function public.is_club_admin(uuid) to authenticated;
grant execute on function public.can_view_round(uuid) to authenticated;
grant execute on function public.can_manage_round(uuid) to authenticated;
grant execute on function public.is_round_judge(uuid) to authenticated;
grant execute on function public.is_round_speaker(uuid, text) to authenticated;
grant execute on function public.can_contribute_round(uuid) to authenticated;

-- Row level security ----------------------------------------------------------
alter table public.debate_formats enable row level security;
alter table public.debate_clubs enable row level security;
alter table public.debate_club_members enable row level security;
alter table public.debate_rounds enable row level security;
alter table public.round_participants enable row level security;
alter table public.flow_nodes enable row level security;
alter table public.speech_telemetry enable row level security;
alter table public.poi_events enable row level security;
alter table public.round_ballots enable row level security;
alter table public.debate_rubrics enable row level security;
alter table public.prep_room_locks enable row level security;

-- Formats: the system catalogue is public to signed-in users; custom formats are personal.
drop policy if exists "Read system and own debate formats" on public.debate_formats;
create policy "Read system and own debate formats" on public.debate_formats
  for select to authenticated
  using (is_system or created_by = auth.uid() or public.is_assigned_mentor(created_by) or (club_id is not null and public.is_club_member(club_id)));
drop policy if exists "Create own debate formats" on public.debate_formats;
create policy "Create own debate formats" on public.debate_formats
  for insert to authenticated
  with check (created_by = auth.uid() and not is_system and (club_id is null or public.is_club_member(club_id)));
drop policy if exists "Update own debate formats" on public.debate_formats;
create policy "Update own debate formats" on public.debate_formats
  for update to authenticated
  using (created_by = auth.uid() or (club_id is not null and public.is_club_admin(club_id)))
  with check (created_by = auth.uid() or (club_id is not null and public.is_club_admin(club_id)));
drop policy if exists "Delete own debate formats" on public.debate_formats;
create policy "Delete own debate formats" on public.debate_formats
  for delete to authenticated
  using (created_by = auth.uid() or (club_id is not null and public.is_club_admin(club_id)));

-- Clubs: members can read; the owner manages.
drop policy if exists "Members read clubs" on public.debate_clubs;
create policy "Members read clubs" on public.debate_clubs
  for select to authenticated
  using (owner_id = auth.uid() or public.is_club_member(id));
drop policy if exists "Owners create clubs" on public.debate_clubs;
create policy "Owners create clubs" on public.debate_clubs
  for insert to authenticated
  with check (owner_id = auth.uid());
drop policy if exists "Owners update clubs" on public.debate_clubs;
create policy "Owners update clubs" on public.debate_clubs
  for update to authenticated using (owner_id = auth.uid()) with check (owner_id = auth.uid());
drop policy if exists "Owners delete clubs" on public.debate_clubs;
create policy "Owners delete clubs" on public.debate_clubs
  for delete to authenticated using (owner_id = auth.uid());

drop policy if exists "Read own membership or as coach" on public.debate_club_members;
create policy "Read own membership or as coach" on public.debate_club_members
  for select to authenticated
  using (user_id = auth.uid() or public.is_club_admin(club_id));
drop policy if exists "Owners manage club membership" on public.debate_club_members;
create policy "Owners manage club membership" on public.debate_club_members
  for all to authenticated
  using (public.is_club_admin(club_id))
  with check (public.is_club_admin(club_id));

-- Rounds: owner, assigned mentor and seated participants can read.
drop policy if exists "Read visible rounds" on public.debate_rounds;
create policy "Read visible rounds" on public.debate_rounds
  for select to authenticated
  using (public.can_view_round(id));
drop policy if exists "Create own rounds" on public.debate_rounds;
create policy "Create own rounds" on public.debate_rounds
  for insert to authenticated
  with check (created_by = auth.uid() and (club_id is null or public.is_club_member(club_id)));
drop policy if exists "Manage own rounds" on public.debate_rounds;
create policy "Manage own rounds" on public.debate_rounds
  for update to authenticated
  using (public.can_manage_round(id))
  with check (public.can_manage_round(id));
drop policy if exists "Delete own rounds" on public.debate_rounds;
create policy "Delete own rounds" on public.debate_rounds
  for delete to authenticated using (public.can_manage_round(id));

drop policy if exists "Read round participants" on public.round_participants;
create policy "Read round participants" on public.round_participants
  for select to authenticated
  using (user_id = auth.uid() or public.can_view_round(round_id));
drop policy if exists "Manage round participants" on public.round_participants;
create policy "Manage round participants" on public.round_participants
  for all to authenticated
  using (public.can_manage_round(round_id))
  with check (public.can_manage_round(round_id));

-- Shared round-child policy: anyone who can see the round can contribute to the flow.
do $$
declare
  table_name text;
begin
  foreach table_name in array array['flow_nodes', 'speech_telemetry', 'poi_events', 'prep_room_locks'] loop
    execute format('drop policy if exists "Read round children" on public.%I', table_name);
    execute format($policy$
      create policy "Read round children" on public.%I
        for select to authenticated
        using (public.can_view_round(round_id))
    $policy$, table_name);
    execute format('drop policy if exists "Write round children" on public.%I', table_name);
    execute format($policy$
      create policy "Write round children" on public.%I
        for all to authenticated
        using (public.can_manage_round(round_id))
        with check (public.can_manage_round(round_id))
    $policy$, table_name);
  end loop;
end
$$;

-- Participants may add their own flow cards and telemetry while the round is live.
drop policy if exists "Participants add flow" on public.flow_nodes;
create policy "Participants add flow" on public.flow_nodes
  for insert to authenticated
  with check (author_id = auth.uid() and public.can_contribute_round(round_id));
drop policy if exists "Participants add telemetry" on public.speech_telemetry;
create policy "Participants add telemetry" on public.speech_telemetry
  for insert to authenticated
  with check (created_by = auth.uid() and public.can_contribute_round(round_id));
-- A POI can only be offered by a seated speaker of the side it claims to be from.
drop policy if exists "Participants offer POIs" on public.poi_events;
create policy "Participants offer POIs" on public.poi_events
  for insert to authenticated
  with check (
    public.can_contribute_round(round_id)
    and public.is_round_speaker(round_id, from_side)
  );

-- Ballots: readable with the round; written by judges or the organiser.
drop policy if exists "Read round ballots" on public.round_ballots;
create policy "Read round ballots" on public.round_ballots
  for select to authenticated
  using (public.can_view_round(round_id));
drop policy if exists "Judges write ballots" on public.round_ballots;
create policy "Judges write ballots" on public.round_ballots
  for insert to authenticated
  with check (
    created_by = auth.uid()
    and (public.can_manage_round(round_id) or public.is_round_judge(round_id))
  );
drop policy if exists "Judges update own ballots" on public.round_ballots;
create policy "Judges update own ballots" on public.round_ballots
  for update to authenticated
  using (created_by = auth.uid() and not sealed)
  with check (created_by = auth.uid());

-- Rubrics follow the boards pattern.
drop policy if exists "Read system and own debate rubrics" on public.debate_rubrics;
create policy "Read system and own debate rubrics" on public.debate_rubrics
  for select to authenticated
  using (is_system or created_by = auth.uid() or public.is_assigned_mentor(created_by) or (club_id is not null and public.is_club_member(club_id)));
drop policy if exists "Create own debate rubrics" on public.debate_rubrics;
create policy "Create own debate rubrics" on public.debate_rubrics
  for insert to authenticated
  with check (created_by = auth.uid() and not is_system and (club_id is null or public.is_club_member(club_id)));
drop policy if exists "Update own debate rubrics" on public.debate_rubrics;
create policy "Update own debate rubrics" on public.debate_rubrics
  for update to authenticated
  using (created_by = auth.uid() or (club_id is not null and public.is_club_admin(club_id)))
  with check (created_by = auth.uid() or (club_id is not null and public.is_club_admin(club_id)));
drop policy if exists "Delete own debate rubrics" on public.debate_rubrics;
create policy "Delete own debate rubrics" on public.debate_rubrics
  for delete to authenticated
  using (created_by = auth.uid() or (club_id is not null and public.is_club_admin(club_id)));

-- updated_at triggers ---------------------------------------------------------
create or replace function public.touch_debate_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

do $$
declare
  table_name text;
begin
  foreach table_name in array array['debate_formats', 'debate_clubs', 'debate_rounds', 'flow_nodes'] loop
    execute format('drop trigger if exists %I on public.%I', table_name || '_touch', table_name);
    execute format('create trigger %I before update on public.%I for each row execute function public.touch_debate_updated_at()', table_name || '_touch', table_name);
  end loop;
end
$$;

-- Integrity triggers ----------------------------------------------------------
-- A clash parent must be a flow node in the same round, and the parent chain
-- must stay acyclic. This is defence in depth behind the RLS policy.
create or replace function public.enforce_flow_node_round()
returns trigger
language plpgsql
as $$
begin
  if new.parent_id is null then return new; end if;
  if new.parent_id = new.id then raise exception 'A flow node cannot answer itself.'; end if;
  if not exists (select 1 from public.flow_nodes p where p.id = new.parent_id and p.round_id = new.round_id) then
    raise exception 'The parent flow node must belong to the same round.';
  end if;
  if exists (
    with recursive chain as (
      select f.id, f.parent_id from public.flow_nodes f where f.id = new.parent_id
      union
      select f.id, f.parent_id from public.flow_nodes f join chain c on f.id = c.parent_id
    )
    select 1 from chain where id = new.id
  ) then
    raise exception 'That clash link would create a cycle.';
  end if;
  return new;
end;
$$;

drop trigger if exists flow_nodes_same_round on public.flow_nodes;
create trigger flow_nodes_same_round
  before insert or update of parent_id, round_id on public.flow_nodes
  for each row execute function public.enforce_flow_node_round();

-- A sealed ballot is immutable: no update, no unseal, no delete.
create or replace function public.protect_sealed_ballot()
returns trigger
language plpgsql
as $$
begin
  if tg_op = 'DELETE' then
    if old.sealed then raise exception 'Sealed ballots cannot be deleted.'; end if;
    return old;
  end if;
  if tg_op = 'INSERT' then
    new.sealed_at = case when new.sealed then now() else null end;
    return new;
  end if;
  if old.sealed then raise exception 'Sealed ballots are immutable.'; end if;
  new.sealed_at = case when new.sealed then now() else null end;
  return new;
end;
$$;

drop trigger if exists round_ballots_sealed on public.round_ballots;
create trigger round_ballots_sealed
  before insert or update or delete on public.round_ballots
  for each row execute function public.protect_sealed_ballot();

-- Once prep is locked, only a round manager can change the outline or unlock it.
create or replace function public.protect_locked_prep()
returns trigger
language plpgsql
as $$
begin
  if old.locked
    and auth.uid() is not null
    and not public.can_manage_round(old.round_id)
    and (new.locked is distinct from old.locked or new.outline is distinct from old.outline)
  then
    raise exception 'Prep is locked for this round.';
  end if;
  return new;
end;
$$;

drop trigger if exists prep_room_locks_guard on public.prep_room_locks;
create trigger prep_room_locks_guard
  before update on public.prep_room_locks
  for each row execute function public.protect_locked_prep();

-- Realtime: the live flow, POIs and round state stream to clients. Supabase
-- Realtime still applies the RLS policies above to every subscribed row, so a
-- member of club A never receives a row from club B.
do $$
declare
  table_name text;
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    foreach table_name in array array['debate_rounds', 'flow_nodes', 'poi_events', 'round_ballots', 'prep_room_locks', 'speech_telemetry'] loop
      begin
        execute format('alter publication supabase_realtime add table public.%I', table_name);
      exception when duplicate_object then null;
      end;
    end loop;
  end if;
end
$$;

comment on table public.debate_rounds is 'A live or historical debate round; state holds the timer/POI snapshot and settings holds teacher controls.';
comment on table public.flow_nodes is 'Digital flow cards with explicit clash parents; position drives the drag-and-drop board order.';
comment on table public.speech_telemetry is 'Raw Web Speech transcript plus pacing metrics; never overwritten with a calculated grade.';
comment on table public.round_ballots is 'Adjudicator RFD, speaker points and fallacy review. Sealed ballots are immutable.';
comment on table public.debate_rubrics is 'Debate speaker rubrics expressed entirely in JSONB criteria and scale.';

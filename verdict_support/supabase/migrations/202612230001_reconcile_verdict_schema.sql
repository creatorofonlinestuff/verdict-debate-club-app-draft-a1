-- Reconcile the Verdict application schema with the existing Papertrail database
-- at lxrrvbdrhpfikbhmickj without dropping, truncating or rewriting a single row.
--
-- The remote project predates the Verdict migration history and already owns
-- Papertrail tables such as public.users, public.debate_rounds,
-- public.debate_flow_nodes, public.debate_ballots, public.competency_nodes and
-- public.admin_invites. Those tables are preserved. This migration:
--   * creates the Verdict tables that are genuinely missing (profiles was
--     created by the earlier foundation migrations; boards, clubs, telemetry,
--     POIs, ballots and rubric boards are added here),
--   * adds only missing columns/defaults to the pre-existing debate tables,
--   * installs RLS policies and integrity triggers,
--   * recreates ensure_my_profile() against the reconciled profiles table.
--
-- Idempotent: every statement is guarded so a re-run is a no-op.

create extension if not exists pgcrypto;

-- 1. Boards ---------------------------------------------------------------
create table if not exists public.boards (
  id uuid primary key default gen_random_uuid(),
  name text not null check (length(trim(name)) between 2 and 120),
  version text not null default '1.0',
  is_experimental boolean not null default false,
  created_by uuid references public.profiles(id) on delete cascade,
  terminology jsonb not null default '{"assessment":"Assessment","criterion":"Criterion","term":"Term","grade":"Level"}'::jsonb,
  scale_config jsonb not null default '{}'::jsonb,
  aggregation_rules jsonb not null default '{"method":"weighted_mean"}'::jsonb,
  ai_directive text not null default '' check (length(ai_directive) <= 2000),
  created_at timestamptz not null default now()
);

-- Papertrail already has competency_nodes, keyed by framework version. Verdict's
-- board studio keys nodes by board; add the column and relax the unrelated
-- version requirement without touching existing rows.
alter table public.competency_nodes add column if not exists board_id uuid references public.boards(id) on delete cascade;
alter table public.competency_nodes alter column version_id drop not null;
create index if not exists competency_nodes_board_idx on public.competency_nodes(board_id);

alter table public.assessment_telemetry
  add column if not exists student_id uuid references public.profiles(id) on delete cascade,
  add column if not exists assessment_id text,
  add column if not exists max_possible_score double precision;
comment on table public.assessment_telemetry is
  'Preserved Papertrail telemetry shape. Verdict board telemetry runs through the local server and speech_telemetry; the shared columns above let the board studio read without destroying existing rows.';

-- 2. Formats and clubs -----------------------------------------------------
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

create table if not exists public.debate_clubs (
  id uuid primary key default gen_random_uuid(),
  name text not null check (length(trim(name)) between 2 and 120),
  owner_id uuid not null references public.profiles(id) on delete cascade,
  join_code_hash text,
  settings jsonb not null default '{}'::jsonb check (jsonb_typeof(settings) = 'object'),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table public.debate_formats add column if not exists club_id uuid references public.debate_clubs(id) on delete set null;

create table if not exists public.debate_club_members (
  club_id uuid not null references public.debate_clubs(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade,
  role text not null default 'speaker' check (role in ('coach', 'speaker', 'judge')),
  joined_at timestamptz not null default now(),
  primary key (club_id, user_id)
);

-- 3. Rounds: extend the existing Papertrail table --------------------------
alter table public.debate_rounds
  add column if not exists club_id uuid references public.debate_clubs(id) on delete set null,
  add column if not exists format_slug text not null default 'wsdc',
  add column if not exists round_label text not null default '',
  add column if not exists format_config jsonb not null default '{}'::jsonb,
  add column if not exists settings jsonb not null default '{}'::jsonb,
  add column if not exists state jsonb not null default '{}'::jsonb,
  add column if not exists board_id uuid references public.boards(id) on delete set null,
  add column if not exists created_by uuid references public.profiles(id) on delete cascade,
  add column if not exists started_at timestamptz,
  add column if not exists ended_at timestamptz;
alter table public.debate_rounds alter column owner_uid set default (auth.uid())::text;
alter table public.debate_rounds alter column created_by set default auth.uid();
update public.debate_rounds
  set created_by = owner_uid::uuid
  where created_by is null and owner_uid ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';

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

-- 4. Flow nodes: extend the existing Papertrail table ----------------------
alter table public.debate_flow_nodes
  add column if not exists segment_index integer not null default 0,
  add column if not exists position integer not null default 0,
  add column if not exists card jsonb not null default '{}'::jsonb,
  add column if not exists thread_id text,
  add column if not exists author_id uuid references public.profiles(id) on delete set null,
  add column if not exists updated_at timestamptz not null default now();
alter table public.debate_flow_nodes alter column speech_key set default '';
alter table public.debate_flow_nodes alter column speech_order set default 0;
alter table public.debate_flow_nodes alter column team_id set default '';
alter table public.debate_flow_nodes alter column side set default 'proposition';
alter table public.debate_flow_nodes alter column kind set default 'claim';
alter table public.debate_flow_nodes alter column text set default '';

-- 5. Ballots: extend the existing Papertrail table -------------------------
alter table public.debate_ballots
  add column if not exists judge_label text not null default '',
  add column if not exists winner text not null default 'tie',
  add column if not exists decision_margin numeric(8,3) not null default 0,
  add column if not exists rfd text not null default '',
  add column if not exists speaker_scores jsonb not null default '[]'::jsonb,
  add column if not exists clash jsonb not null default '{}'::jsonb,
  add column if not exists fallacy_alerts jsonb not null default '[]'::jsonb,
  add column if not exists sealed boolean not null default false,
  add column if not exists sealed_at timestamptz,
  add column if not exists created_by uuid references public.profiles(id) default auth.uid();
alter table public.debate_ballots alter column judge_uid set default '';
alter table public.debate_ballots alter column scores_json set default '[]'::jsonb;
alter table public.debate_ballots alter column verdict_json set default '{}'::jsonb;

-- 6. New live-suite tables -------------------------------------------------
create table if not exists public.speech_telemetry (
  id uuid primary key default gen_random_uuid(),
  round_id uuid not null references public.debate_rounds(id) on delete cascade,
  segment_index integer not null default 0 check (segment_index >= 0),
  speaker_label text not null default '',
  source text not null default 'browser' check (source in ('browser', 'cloud', 'manual')),
  transcript text not null default '' check (length(transcript) <= 200000),
  metrics jsonb not null default '{}'::jsonb check (jsonb_typeof(metrics) = 'object'),
  created_by uuid references public.profiles(id) on delete set null,
  captured_at timestamptz not null default now()
);

create table if not exists public.poi_events (
  id uuid primary key default gen_random_uuid(),
  round_id uuid not null references public.debate_rounds(id) on delete cascade,
  segment_index integer not null default 0 check (segment_index >= 0),
  from_side text not null check (from_side in ('proposition', 'opposition')),
  from_label text not null default '',
  status text not null default 'pending' check (status in ('pending', 'accepted', 'declined', 'expired', 'withdrawn')),
  offered_at timestamptz not null default now(),
  resolved_at timestamptz,
  payload jsonb not null default '{}'::jsonb check (jsonb_typeof(payload) = 'object')
);

create table if not exists public.round_ballots (
  id uuid primary key default gen_random_uuid(),
  round_id uuid not null references public.debate_rounds(id) on delete cascade,
  judge_label text not null default '',
  winner text not null default 'tie' check (winner in ('proposition', 'opposition', 'tie')),
  decision_margin numeric(8,3) not null default 0 check (decision_margin >= 0),
  rfd text not null default '' check (length(rfd) <= 50000),
  speaker_scores jsonb not null default '[]'::jsonb check (jsonb_typeof(speaker_scores) = 'array'),
  clash jsonb not null default '{}'::jsonb check (jsonb_typeof(clash) = 'object'),
  fallacy_alerts jsonb not null default '[]'::jsonb check (jsonb_typeof(fallacy_alerts) = 'array'),
  sealed boolean not null default false,
  sealed_at timestamptz,
  created_by uuid not null references public.profiles(id) on delete cascade,
  created_at timestamptz not null default now(),
  unique (round_id, created_by)
);

create table if not exists public.debate_rubrics (
  id uuid primary key default gen_random_uuid(),
  name text not null check (length(trim(name)) between 2 and 120),
  format_slug text not null default 'wsdc',
  is_system boolean not null default false,
  created_by uuid references public.profiles(id) on delete cascade,
  club_id uuid references public.debate_clubs(id) on delete set null,
  criteria jsonb not null default '[]'::jsonb check (jsonb_typeof(criteria) = 'array'),
  scale jsonb not null default '{"min":60,"max":80,"scale":"wsdc"}'::jsonb check (jsonb_typeof(scale) = 'object'),
  aggregation jsonb not null default '{"method":"weighted_mean"}'::jsonb check (jsonb_typeof(aggregation) = 'object'),
  created_at timestamptz not null default now(),
  check (is_system or created_by is not null)
);

create table if not exists public.prep_room_locks (
  round_id uuid primary key references public.debate_rounds(id) on delete cascade,
  locked boolean not null default true,
  locked_at timestamptz not null default now(),
  locked_by uuid references public.profiles(id) on delete set null,
  outline jsonb not null default '{}'::jsonb check (jsonb_typeof(outline) = 'object')
);

-- 7. Verdict core tables that are missing from Papertrail ------------------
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
create index if not exists abuse_counters_signal_idx on public.abuse_counters(signal_kind, signal_hash, window_started_at desc);

create table if not exists public.access_events (
  id uuid primary key default gen_random_uuid(),
  ip_hash text not null,
  fingerprint_hash text not null,
  action text not null,
  detail text,
  created_at timestamptz not null default now()
);
create index if not exists access_events_ip_idx on public.access_events(ip_hash, created_at desc);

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

create table if not exists public.admin_roles (
  user_id uuid primary key references public.profiles(id) on delete cascade,
  role text not null check (role in ('admin', 'sub_admin')),
  permissions text[] not null default '{}',
  granted_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- 8. Indexes ---------------------------------------------------------------
create index if not exists debate_formats_owner_idx on public.debate_formats(created_by);
create index if not exists debate_formats_club_idx on public.debate_formats(club_id);
create index if not exists debate_clubs_owner_idx on public.debate_clubs(owner_id);
create index if not exists debate_club_members_user_idx on public.debate_club_members(user_id);
create index if not exists debate_rounds_club_idx on public.debate_rounds(club_id, created_at desc);
create index if not exists debate_rounds_owner_idx on public.debate_rounds(created_by, created_at desc);
create index if not exists debate_rounds_state_gin on public.debate_rounds using gin (state jsonb_path_ops);
create index if not exists round_participants_user_idx on public.round_participants(user_id);
create index if not exists debate_flow_nodes_round_idx on public.debate_flow_nodes(round_id, segment_index, position);
create index if not exists debate_flow_nodes_parent_idx on public.debate_flow_nodes(parent_id);
create index if not exists debate_flow_nodes_card_gin on public.debate_flow_nodes using gin (card jsonb_path_ops);
create index if not exists speech_telemetry_round_idx on public.speech_telemetry(round_id, segment_index, captured_at desc);
create index if not exists speech_telemetry_metrics_gin on public.speech_telemetry using gin (metrics jsonb_path_ops);
create index if not exists poi_events_round_idx on public.poi_events(round_id, segment_index, offered_at);
create index if not exists round_ballots_round_idx on public.round_ballots(round_id, created_at desc);
create index if not exists debate_rubrics_owner_idx on public.debate_rubrics(created_by);
create index if not exists debate_rubrics_club_idx on public.debate_rubrics(club_id);

-- 9. Access helpers --------------------------------------------------------
create or replace function public.is_club_member(target_club uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.debate_club_members m where m.club_id = target_club and m.user_id = auth.uid());
$$;

create or replace function public.is_club_admin(target_club uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.debate_clubs c where c.id = target_club and c.owner_id = auth.uid())
    or exists (select 1 from public.debate_club_members m where m.club_id = target_club and m.user_id = auth.uid() and m.role = 'coach');
$$;

create or replace function public.can_view_round(target_round uuid)
returns boolean language sql stable security definer set search_path = public as $$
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
returns boolean language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.debate_rounds r
    where r.id = target_round
      and (r.created_by = auth.uid() or (r.club_id is not null and public.is_club_admin(r.club_id)))
  );
$$;

create or replace function public.is_round_judge(target_round uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.round_participants p where p.round_id = target_round and p.user_id = auth.uid() and p.role = 'judge');
$$;

create or replace function public.is_round_speaker(target_round uuid, target_side text default null)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.round_participants p
    where p.round_id = target_round and p.user_id = auth.uid() and p.role = 'speaker'
      and (target_side is null or p.side = target_side)
  );
$$;

create or replace function public.can_contribute_round(target_round uuid)
returns boolean language sql stable security definer set search_path = public as $$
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

-- 10. RLS ------------------------------------------------------------------
alter table public.boards enable row level security;
alter table public.debate_formats enable row level security;
alter table public.debate_clubs enable row level security;
alter table public.debate_club_members enable row level security;
alter table public.debate_rounds enable row level security;
alter table public.round_participants enable row level security;
alter table public.debate_flow_nodes enable row level security;
alter table public.debate_ballots enable row level security;
alter table public.speech_telemetry enable row level security;
alter table public.poi_events enable row level security;
alter table public.round_ballots enable row level security;
alter table public.debate_rubrics enable row level security;
alter table public.prep_room_locks enable row level security;
alter table public.guest_sessions enable row level security;
alter table public.abuse_counters enable row level security;
alter table public.access_events enable row level security;
alter table public.restriction_appeals enable row level security;
alter table public.admin_roles enable row level security;

-- Boards
drop policy if exists "Read system and own boards" on public.boards;
create policy "Read system and own boards" on public.boards for select to authenticated
  using (created_by is null or created_by = auth.uid() or public.is_assigned_mentor(created_by));
drop policy if exists "Create own boards" on public.boards;
create policy "Create own boards" on public.boards for insert to authenticated with check (created_by = auth.uid());
drop policy if exists "Update own boards" on public.boards;
create policy "Update own boards" on public.boards for update to authenticated using (created_by = auth.uid()) with check (created_by = auth.uid());
drop policy if exists "Delete own boards" on public.boards;
create policy "Delete own boards" on public.boards for delete to authenticated using (created_by = auth.uid());
drop policy if exists "Read nodes of visible boards" on public.competency_nodes;
create policy "Read nodes of visible boards" on public.competency_nodes for select to authenticated
  using (board_id is not null and exists (select 1 from public.boards b where b.id = board_id));
drop policy if exists "Manage nodes of own boards" on public.competency_nodes;
create policy "Manage nodes of own boards" on public.competency_nodes for all to authenticated
  using (exists (select 1 from public.boards b where b.id = board_id and b.created_by = auth.uid()))
  with check (exists (select 1 from public.boards b where b.id = board_id and b.created_by = auth.uid()));

-- Formats, clubs and membership
drop policy if exists "Read system and own debate formats" on public.debate_formats;
create policy "Read system and own debate formats" on public.debate_formats for select to authenticated
  using (is_system or created_by = auth.uid() or public.is_assigned_mentor(created_by) or (club_id is not null and public.is_club_member(club_id)));
drop policy if exists "Create own debate formats" on public.debate_formats;
create policy "Create own debate formats" on public.debate_formats for insert to authenticated
  with check (created_by = auth.uid() and not is_system and (club_id is null or public.is_club_member(club_id)));
drop policy if exists "Update own debate formats" on public.debate_formats;
create policy "Update own debate formats" on public.debate_formats for update to authenticated
  using (created_by = auth.uid() or (club_id is not null and public.is_club_admin(club_id)))
  with check (created_by = auth.uid() or (club_id is not null and public.is_club_admin(club_id)));
drop policy if exists "Delete own debate formats" on public.debate_formats;
create policy "Delete own debate formats" on public.debate_formats for delete to authenticated
  using (created_by = auth.uid() or (club_id is not null and public.is_club_admin(club_id)));

drop policy if exists "Members read clubs" on public.debate_clubs;
create policy "Members read clubs" on public.debate_clubs for select to authenticated
  using (owner_id = auth.uid() or public.is_club_member(id));
drop policy if exists "Owners create clubs" on public.debate_clubs;
create policy "Owners create clubs" on public.debate_clubs for insert to authenticated with check (owner_id = auth.uid());
drop policy if exists "Owners update clubs" on public.debate_clubs;
create policy "Owners update clubs" on public.debate_clubs for update to authenticated using (owner_id = auth.uid()) with check (owner_id = auth.uid());
drop policy if exists "Owners delete clubs" on public.debate_clubs;
create policy "Owners delete clubs" on public.debate_clubs for delete to authenticated using (owner_id = auth.uid());

drop policy if exists "Read own membership or as coach" on public.debate_club_members;
create policy "Read own membership or as coach" on public.debate_club_members for select to authenticated
  using (user_id = auth.uid() or public.is_club_admin(club_id));
drop policy if exists "Owners manage club membership" on public.debate_club_members;
create policy "Owners manage club membership" on public.debate_club_members for all to authenticated
  using (public.is_club_admin(club_id)) with check (public.is_club_admin(club_id));

-- Rounds and participants
drop policy if exists "Read visible rounds" on public.debate_rounds;
create policy "Read visible rounds" on public.debate_rounds for select to authenticated using (public.can_view_round(id));
drop policy if exists "Create own rounds" on public.debate_rounds;
create policy "Create own rounds" on public.debate_rounds for insert to authenticated
  with check (created_by = auth.uid() and (club_id is null or public.is_club_member(club_id)));
drop policy if exists "Manage own rounds" on public.debate_rounds;
create policy "Manage own rounds" on public.debate_rounds for update to authenticated
  using (public.can_manage_round(id)) with check (public.can_manage_round(id));
drop policy if exists "Delete own rounds" on public.debate_rounds;
create policy "Delete own rounds" on public.debate_rounds for delete to authenticated using (public.can_manage_round(id));

drop policy if exists "Read round participants" on public.round_participants;
create policy "Read round participants" on public.round_participants for select to authenticated
  using (user_id = auth.uid() or public.can_view_round(round_id));
drop policy if exists "Manage round participants" on public.round_participants;
create policy "Manage round participants" on public.round_participants for all to authenticated
  using (public.can_manage_round(round_id)) with check (public.can_manage_round(round_id));

-- Flow, telemetry, POIs and prep
drop policy if exists "Read verdict flow" on public.debate_flow_nodes;
create policy "Read verdict flow" on public.debate_flow_nodes for select to authenticated using (public.can_view_round(round_id));
drop policy if exists "Manage verdict flow" on public.debate_flow_nodes;
create policy "Manage verdict flow" on public.debate_flow_nodes for all to authenticated
  using (public.can_manage_round(round_id)) with check (public.can_manage_round(round_id));
drop policy if exists "Participants add flow" on public.debate_flow_nodes;
create policy "Participants add flow" on public.debate_flow_nodes for insert to authenticated
  with check (author_id = auth.uid() and public.can_contribute_round(round_id));

drop policy if exists "Read speech telemetry" on public.speech_telemetry;
create policy "Read speech telemetry" on public.speech_telemetry for select to authenticated using (public.can_view_round(round_id));
drop policy if exists "Manage speech telemetry" on public.speech_telemetry;
create policy "Manage speech telemetry" on public.speech_telemetry for all to authenticated
  using (public.can_manage_round(round_id)) with check (public.can_manage_round(round_id));
drop policy if exists "Participants add telemetry" on public.speech_telemetry;
create policy "Participants add telemetry" on public.speech_telemetry for insert to authenticated
  with check (created_by = auth.uid() and public.can_contribute_round(round_id));

drop policy if exists "Read POI events" on public.poi_events;
create policy "Read POI events" on public.poi_events for select to authenticated using (public.can_view_round(round_id));
drop policy if exists "Manage POI events" on public.poi_events;
create policy "Manage POI events" on public.poi_events for all to authenticated
  using (public.can_manage_round(round_id)) with check (public.can_manage_round(round_id));
drop policy if exists "Participants offer POIs" on public.poi_events;
create policy "Participants offer POIs" on public.poi_events for insert to authenticated
  with check (public.can_contribute_round(round_id) and public.is_round_speaker(round_id, from_side));

drop policy if exists "Read prep locks" on public.prep_room_locks;
create policy "Read prep locks" on public.prep_room_locks for select to authenticated using (public.can_view_round(round_id));
drop policy if exists "Manage prep locks" on public.prep_room_locks;
create policy "Manage prep locks" on public.prep_room_locks for all to authenticated
  using (public.can_manage_round(round_id)) with check (public.can_manage_round(round_id));

-- Ballots: both the legacy Papertrail table and the new sealed Verdict table.
drop policy if exists "Read verdict ballots" on public.debate_ballots;
create policy "Read verdict ballots" on public.debate_ballots for select to authenticated using (public.can_view_round(round_id));
drop policy if exists "Judges write verdict ballots" on public.debate_ballots;
create policy "Judges write verdict ballots" on public.debate_ballots for insert to authenticated
  with check (created_by = auth.uid() and (public.can_manage_round(round_id) or public.is_round_judge(round_id)));
drop policy if exists "Judges update own verdict ballots" on public.debate_ballots;
create policy "Judges update own verdict ballots" on public.debate_ballots for update to authenticated
  using (created_by = auth.uid() and published_at is null) with check (created_by = auth.uid());

drop policy if exists "Read round ballots" on public.round_ballots;
create policy "Read round ballots" on public.round_ballots for select to authenticated using (public.can_view_round(round_id));
drop policy if exists "Judges write ballots" on public.round_ballots;
create policy "Judges write ballots" on public.round_ballots for insert to authenticated
  with check (created_by = auth.uid() and (public.can_manage_round(round_id) or public.is_round_judge(round_id)));
drop policy if exists "Judges update own ballots" on public.round_ballots;
create policy "Judges update own ballots" on public.round_ballots for update to authenticated
  using (created_by = auth.uid() and not sealed) with check (created_by = auth.uid());

-- Rubrics
drop policy if exists "Read system and own debate rubrics" on public.debate_rubrics;
create policy "Read system and own debate rubrics" on public.debate_rubrics for select to authenticated
  using (is_system or created_by = auth.uid() or public.is_assigned_mentor(created_by) or (club_id is not null and public.is_club_member(club_id)));
drop policy if exists "Create own debate rubrics" on public.debate_rubrics;
create policy "Create own debate rubrics" on public.debate_rubrics for insert to authenticated
  with check (created_by = auth.uid() and not is_system and (club_id is null or public.is_club_member(club_id)));
drop policy if exists "Update own debate rubrics" on public.debate_rubrics;
create policy "Update own debate rubrics" on public.debate_rubrics for update to authenticated
  using (created_by = auth.uid() or (club_id is not null and public.is_club_admin(club_id)))
  with check (created_by = auth.uid() or (club_id is not null and public.is_club_admin(club_id)));
drop policy if exists "Delete own debate rubrics" on public.debate_rubrics;
create policy "Delete own debate rubrics" on public.debate_rubrics for delete to authenticated
  using (created_by = auth.uid() or (club_id is not null and public.is_club_admin(club_id)));

-- Auth-adjacent tables used by the serverless API
drop policy if exists "Guests read their own session" on public.guest_sessions;
create policy "Guests read their own session" on public.guest_sessions for select to authenticated using (user_id = auth.uid());
drop policy if exists "Users read own appeals" on public.restriction_appeals;
create policy "Users read own appeals" on public.restriction_appeals for select to authenticated using (user_id = auth.uid());
drop policy if exists "Users submit own appeals" on public.restriction_appeals;
create policy "Users submit own appeals" on public.restriction_appeals for insert to authenticated with check (user_id = auth.uid());
drop policy if exists "Users read own admin role" on public.admin_roles;
create policy "Users read own admin role" on public.admin_roles for select to authenticated using (user_id = auth.uid());

-- 11. Integrity triggers ---------------------------------------------------
create or replace function public.enforce_debate_flow_node_round()
returns trigger language plpgsql as $$
begin
  if new.parent_id is null then return new; end if;
  if new.parent_id = new.id then raise exception 'A flow node cannot answer itself.'; end if;
  if not exists (select 1 from public.debate_flow_nodes p where p.id = new.parent_id and p.round_id = new.round_id) then
    raise exception 'The parent flow node must belong to the same round.';
  end if;
  if exists (
    with recursive chain as (
      select f.id, f.parent_id from public.debate_flow_nodes f where f.id = new.parent_id
      union
      select f.id, f.parent_id from public.debate_flow_nodes f join chain c on f.id = c.parent_id
    ) select 1 from chain where id = new.id
  ) then
    raise exception 'That clash link would create a cycle.';
  end if;
  return new;
end;
$$;
drop trigger if exists debate_flow_nodes_same_round on public.debate_flow_nodes;
create trigger debate_flow_nodes_same_round before insert or update of parent_id, round_id on public.debate_flow_nodes
  for each row execute function public.enforce_debate_flow_node_round();

create or replace function public.protect_sealed_round_ballot()
returns trigger language plpgsql as $$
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
create trigger round_ballots_sealed before insert or update or delete on public.round_ballots
  for each row execute function public.protect_sealed_round_ballot();

create or replace function public.protect_locked_prep()
returns trigger language plpgsql as $$
begin
  if old.locked and auth.uid() is not null and not public.can_manage_round(old.round_id)
    and (new.locked is distinct from old.locked or new.outline is distinct from old.outline) then
    raise exception 'Prep is locked for this round.';
  end if;
  return new;
end;
$$;
drop trigger if exists prep_room_locks_guard on public.prep_room_locks;
create trigger prep_room_locks_guard before update on public.prep_room_locks
  for each row execute function public.protect_locked_prep();

create or replace function public.touch_debate_updated_at()
returns trigger language plpgsql as $$ begin new.updated_at = now(); return new; end; $$;
do $$
declare table_name text;
begin
  foreach table_name in array array['debate_formats', 'debate_clubs', 'debate_rounds', 'debate_flow_nodes'] loop
    execute format('drop trigger if exists %I on public.%I', table_name || '_touch', table_name);
    execute format('create trigger %I before update on public.%I for each row execute function public.touch_debate_updated_at()', table_name || '_touch', table_name);
  end loop;
end $$;

-- 12. Realtime publication -------------------------------------------------
do $$
declare table_name text;
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    foreach table_name in array array['debate_rounds', 'debate_flow_nodes', 'debate_ballots', 'speech_telemetry', 'poi_events', 'round_ballots', 'prep_room_locks'] loop
      begin
        execute format('alter publication supabase_realtime add table public.%I', table_name);
      exception when duplicate_object then null;
      end;
    end loop;
  end if;
end $$;

-- 13. Profile provisioning stays the single self-healing RPC ---------------
create or replace function public.ensure_my_profile()
returns public.profiles language plpgsql security definer set search_path = public
as $$
declare
  caller uuid := auth.uid();
  caller_email text;
  caller_meta jsonb;
  result_row public.profiles;
begin
  if caller is null then raise exception 'ensure_my_profile requires an authenticated caller.'; end if;
  select email, raw_user_meta_data into caller_email, caller_meta from auth.users where id = caller;
  insert into public.profiles(id, display_name, role, email, firebase_uid, auth_providers)
  values(
    caller,
    coalesce(
      nullif(trim(caller_meta->>'display_name'), ''),
      nullif(trim(caller_meta->>'full_name'), ''),
      nullif(trim(caller_meta->>'name'), ''),
      split_part(caller_email, '@', 1)
    ),
    'student', lower(caller_email), nullif(trim(caller_meta->>'firebase_uid'), ''), '{}'
  )
  on conflict (id) do nothing;
  update public.profiles set email = lower(caller_email) where id = caller and email is distinct from lower(caller_email);
  select * into result_row from public.profiles where id = caller;
  return result_row;
end; $$;
revoke all on function public.ensure_my_profile() from public;
grant execute on function public.ensure_my_profile() to authenticated;

comment on table public.boards is 'Framework-agnostic assessment boards; rules stay in JSONB.';
comment on table public.debate_rounds is 'Shared Papertrail/Verdict round table: Papertrail columns are preserved and Verdict live-state columns are added.';
comment on table public.debate_flow_nodes is 'Shared flow-node table: Papertrail speech columns are preserved and Verdict card/order/thread columns are added.';
comment on table public.round_ballots is 'Sealed Verdict adjudication ballots with RFD, speaker scores and clash summary.';

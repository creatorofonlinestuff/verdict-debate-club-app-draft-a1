-- Framework-agnostic assessment boards (standard and experimental) plus raw
-- telemetry. Mirrors the local SQLite tables in server.mjs. Rules live in
-- JSONB so a board can change without a migration; telemetry is never
-- overwritten with calculated grades, so the gradebook recalculates from the
-- rules instead of rewriting history.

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

create table if not exists public.competency_nodes (
  id uuid primary key default gen_random_uuid(),
  board_id uuid not null references public.boards(id) on delete cascade,
  parent_id uuid references public.competency_nodes(id) on delete cascade,
  code text not null check (length(trim(code)) between 1 and 40),
  title text not null check (length(trim(title)) between 2 and 255),
  depth_level int not null default 0,
  rubric_descriptors jsonb not null default '{}'::jsonb,
  weight_multiplier numeric(5,2) not null default 1 check (weight_multiplier > 0),
  unique (board_id, code)
);

create table if not exists public.question_competency_map (
  question_id uuid not null,
  node_id uuid not null references public.competency_nodes(id) on delete cascade,
  weight numeric(5,2) not null default 1 check (weight > 0),
  primary key (question_id, node_id)
);

create table if not exists public.assessment_telemetry (
  id uuid primary key default gen_random_uuid(),
  student_id uuid not null references public.profiles(id) on delete cascade,
  assessment_id text not null,
  question_id text not null,
  node_id uuid references public.competency_nodes(id) on delete set null,
  raw_score numeric(8,2) not null check (raw_score >= 0),
  max_possible_score numeric(8,2) not null check (max_possible_score > 0),
  ai_justification jsonb,
  recorded_at timestamptz not null default now(),
  check (raw_score <= max_possible_score)
);

create index if not exists boards_owner_idx on public.boards(created_by);
create index if not exists competency_nodes_board_idx on public.competency_nodes(board_id);
create index if not exists telemetry_student_idx on public.assessment_telemetry(student_id, recorded_at desc);
create index if not exists telemetry_node_idx on public.assessment_telemetry(node_id);

alter table public.boards enable row level security;
alter table public.competency_nodes enable row level security;
alter table public.question_competency_map enable row level security;
alter table public.assessment_telemetry enable row level security;

-- System boards (created_by is null) are a shared catalogue; personal boards
-- belong to their creator, and assigned mentors can read them.
create policy "Read system and own boards" on public.boards
  for select to authenticated
  using (created_by is null or created_by = auth.uid() or public.is_assigned_mentor(created_by));
create policy "Create own boards" on public.boards
  for insert to authenticated
  with check (created_by = auth.uid());
create policy "Update own boards" on public.boards
  for update to authenticated
  using (created_by = auth.uid())
  with check (created_by = auth.uid());
create policy "Delete own boards" on public.boards
  for delete to authenticated
  using (created_by = auth.uid());

-- Nodes inherit their board's visibility through the boards RLS policy.
create policy "Read nodes of visible boards" on public.competency_nodes
  for select to authenticated
  using (exists (select 1 from public.boards b where b.id = board_id));
create policy "Manage nodes of own boards" on public.competency_nodes
  for all to authenticated
  using (exists (select 1 from public.boards b where b.id = board_id and b.created_by = auth.uid()))
  with check (exists (select 1 from public.boards b where b.id = board_id and b.created_by = auth.uid()));

create policy "Read maps of visible nodes" on public.question_competency_map
  for select to authenticated
  using (exists (select 1 from public.competency_nodes n where n.id = node_id));
create policy "Manage maps of own nodes" on public.question_competency_map
  for all to authenticated
  using (exists (select 1 from public.competency_nodes n join public.boards b on b.id = n.board_id where n.id = node_id and b.created_by = auth.uid()))
  with check (exists (select 1 from public.competency_nodes n join public.boards b on b.id = n.board_id where n.id = node_id and b.created_by = auth.uid()));

-- Raw evidence: learners own their rows; mentors assigned to the learner can read.
create policy "Students read own telemetry" on public.assessment_telemetry
  for select to authenticated
  using (student_id = auth.uid() or public.is_assigned_mentor(student_id));
create policy "Students add own telemetry" on public.assessment_telemetry
  for insert to authenticated
  with check (student_id = auth.uid());
create policy "Students delete own telemetry" on public.assessment_telemetry
  for delete to authenticated
  using (student_id = auth.uid());

-- Verdict Support foundation: auth profiles, authorised relationships and
-- evidence records. No synthetic student records are inserted by this migration.
create extension if not exists pgcrypto;

create table public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  display_name text not null default '',
  role text not null default 'student' check (role in ('student','mentor','club_admin')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.clubs (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  created_at timestamptz not null default now()
);

create table public.club_memberships (
  id uuid primary key default gen_random_uuid(),
  club_id uuid not null references public.clubs(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade,
  status text not null default 'active' check (status in ('active','invited','inactive')),
  created_at timestamptz not null default now(),
  unique(club_id, user_id)
);

create table public.mentor_assignments (
  id uuid primary key default gen_random_uuid(),
  mentor_id uuid not null references public.profiles(id) on delete cascade,
  student_id uuid not null references public.profiles(id) on delete cascade,
  club_id uuid references public.clubs(id) on delete set null,
  status text not null default 'active' check (status in ('active','ended')),
  assigned_at timestamptz not null default now(),
  unique(mentor_id, student_id)
);
create index mentor_assignments_student_idx on public.mentor_assignments(student_id, status);
create index mentor_assignments_mentor_idx on public.mentor_assignments(mentor_id, status);

create or replace function public.is_assigned_mentor(target_student uuid)
returns boolean language sql stable security definer set search_path = public
as $$ select exists(select 1 from public.mentor_assignments ma where ma.mentor_id = auth.uid() and ma.student_id = target_student and ma.status = 'active') $$;

-- Authenticated sign-ups always become students. Mentor roles and assignments
-- are provisioned by a trusted administrator/service-side operation only.
create or replace function public.handle_new_user()
returns trigger language plpgsql security definer set search_path = public
as $$ begin
  insert into public.profiles(id, display_name, role)
  values(new.id, coalesce(nullif(trim(new.raw_user_meta_data->>'display_name'), ''), split_part(new.email, '@', 1)), 'student');
  return new;
end; $$;
create trigger on_auth_user_created after insert on auth.users
for each row execute procedure public.handle_new_user();

create table public.skills (
  id uuid primary key default gen_random_uuid(),
  name text not null unique,
  short_name text not null,
  description text not null,
  sort_order smallint not null unique check (sort_order between 1 and 10),
  rubric_version text not null default 'initial-1',
  created_at timestamptz not null default now()
);

insert into public.skills(name, short_name, description, sort_order) values
('Argument construction','Arguments','Build a clear claim with reasons and logical structure.',1),
('Evidence and research','Evidence','Find, assess and use relevant evidence responsibly.',2),
('Analysis and impact','Analysis','Explain causal links, impacts and why they matter.',3),
('Rebuttal','Rebuttal','Respond directly to the opposing case with reasons and support.',4),
('Clash and comparison','Clash','Compare competing arguments and identify the central disagreement.',5),
('Delivery','Delivery','Use voice, pace and presence to communicate clearly.',6),
('Listening and responsiveness','Listening','Listen closely and adapt to what others actually say.',7),
('Strategy and prioritisation','Strategy','Select and prioritise the most important issues.',8),
('Teamwork and collaboration','Teamwork','Coordinate roles and build a coherent team case.',9),
('Cross-examination and questioning','Questioning','Ask and answer purposeful questions that test reasoning.',10);

create table public.debates (
  id uuid primary key default gen_random_uuid(),
  student_id uuid not null references public.profiles(id) on delete cascade,
  recorded_by uuid not null references public.profiles(id),
  motion text not null check (length(trim(motion)) between 5 and 1200),
  debated_on date not null default current_date,
  format text,
  team_name text,
  side text check (side is null or side in ('proposition','opposition','affirmative','negative','other')),
  role_name text,
  context text,
  created_at timestamptz not null default now()
);
create index debates_student_date_idx on public.debates(student_id, debated_on desc);

create table public.skill_assessments (
  id uuid primary key default gen_random_uuid(),
  student_id uuid not null references public.profiles(id) on delete cascade,
  skill_id uuid not null references public.skills(id),
  debate_id uuid references public.debates(id) on delete set null,
  score smallint not null check (score between 1 and 5),
  source text not null check (source in ('mentor','student_self','structured_observation')),
  confidence numeric(3,2) not null default 0.65 check (confidence between 0.50 and 1.00),
  evidence text not null check (length(trim(evidence)) >= 8),
  assessor_id uuid not null references public.profiles(id),
  rubric_version text not null default 'initial-1',
  observed_at timestamptz not null default now(),
  created_at timestamptz not null default now()
);
create index skill_assessments_student_skill_date_idx on public.skill_assessments(student_id, skill_id, observed_at desc);

create table public.mentor_feedback (
  id uuid primary key default gen_random_uuid(),
  student_id uuid not null references public.profiles(id) on delete cascade,
  mentor_id uuid not null references public.profiles(id),
  debate_id uuid references public.debates(id) on delete set null,
  strength text not null check (length(trim(strength)) between 5 and 1200),
  development_area text not null check (length(trim(development_area)) between 5 and 1200),
  next_step text not null check (length(trim(next_step)) between 5 and 1200),
  shared_with_student boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index mentor_feedback_student_date_idx on public.mentor_feedback(student_id, created_at desc);

create table public.goals (
  id uuid primary key default gen_random_uuid(),
  student_id uuid not null references public.profiles(id) on delete cascade,
  skill_id uuid references public.skills(id),
  title text not null check (length(trim(title)) between 3 and 180),
  reason text,
  status text not null default 'active' check (status in ('active','completed','paused')),
  created_by uuid not null references public.profiles(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.self_reflections (
  id uuid primary key default gen_random_uuid(),
  student_id uuid not null references public.profiles(id) on delete cascade,
  debate_id uuid references public.debates(id) on delete set null,
  went_well text,
  difficult text,
  learned text,
  next_step text,
  confidence smallint check (confidence is null or confidence between 1 and 5),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.motions (
  id uuid primary key default gen_random_uuid(),
  wording text not null check (length(trim(wording)) between 10 and 1200),
  category text not null,
  format text,
  source_name text not null,
  source_url text,
  difficulty_factors jsonb not null default '{}'::jsonb,
  research_demand text not null check (research_demand in ('low','moderate','high')),
  background_context text not null,
  status text not null default 'published' check (status in ('draft','published','archived')),
  created_at timestamptz not null default now()
);

create table public.motion_skill_map (
  motion_id uuid not null references public.motions(id) on delete cascade,
  skill_id uuid not null references public.skills(id) on delete cascade,
  primary key (motion_id, skill_id)
);

create table public.motion_assignments (
  id uuid primary key default gen_random_uuid(),
  motion_id uuid not null references public.motions(id),
  student_id uuid not null references public.profiles(id) on delete cascade,
  assigned_by uuid not null references public.profiles(id),
  due_on date,
  status text not null default 'assigned' check (status in ('assigned','started','completed','withdrawn')),
  rationale text,
  created_at timestamptz not null default now()
);
create index motion_assignments_student_idx on public.motion_assignments(student_id, status, created_at desc);

-- Curated practice prompts, not records of real student activity. Difficulty
-- factor numbers use a 1-5 discussion rubric and are indicative, not validated.
insert into public.motions(wording, category, format, source_name, difficulty_factors, research_demand, background_context) values
('This House would make community service a required part of secondary education.','Education','World Schools','Verdict Support curated prompt','{"conceptual":2,"research":2,"argument":3,"stakeholders":3,"rebuttal":2,"context":2}','low','Consider civic responsibility, student choice, time, access and local community needs.'),
('This House believes schools should start later in the morning.','Education','World Schools','Verdict Support curated prompt','{"conceptual":2,"research":2,"argument":2,"stakeholders":3,"rebuttal":2,"context":2}','low','Explore sleep, transport, family routines, staff schedules and learning environments.'),
('This House would prioritise public transport over private cars in cities.','Environment','World Schools','Verdict Support curated prompt','{"conceptual":3,"research":4,"argument":4,"stakeholders":4,"rebuttal":4,"context":3}','high','Balance accessibility, emissions, cost, infrastructure and freedom of movement.'),
('This House believes homework should be optional.','Education','World Schools','Verdict Support curated prompt','{"conceptual":2,"research":2,"argument":2,"stakeholders":3,"rebuttal":2,"context":2}','low','Consider practice, wellbeing, equality, family context and learner responsibility.'),
('This House would regulate the use of AI tools in schools.','Technology','World Schools','Verdict Support curated prompt','{"conceptual":4,"research":4,"argument":4,"stakeholders":4,"rebuttal":4,"context":4}','high','Examine learning, fairness, privacy, access and responsible use.'),
('This House prefers local decision-making over national standardisation in education.','Governance','World Schools','Verdict Support curated prompt','{"conceptual":4,"research":4,"argument":4,"stakeholders":4,"rebuttal":4,"context":4}','high','Compare consistency, local needs, accountability and resource distribution.'),
('This House would require social media platforms to offer a chronological feed by default.','Technology','World Schools','Verdict Support curated prompt','{"conceptual":3,"research":3,"argument":3,"stakeholders":4,"rebuttal":3,"context":3}','moderate','Consider user choice, platform design, information discovery and wellbeing.'),
('This House believes public libraries should prioritise community spaces over physical book collections.','Culture and media','World Schools','Verdict Support curated prompt','{"conceptual":2,"research":2,"argument":3,"stakeholders":3,"rebuttal":2,"context":2}','low','Think about access to knowledge, quiet study, events, digital services and local needs.'),
('This House would ban targeted advertising to children.','Ethics','World Schools','Verdict Support curated prompt','{"conceptual":3,"research":3,"argument":3,"stakeholders":4,"rebuttal":3,"context":3}','moderate','Weigh child protection, family choice, business models and enforcement.'),
('This House believes cities should make more public space car-free.','Environment','World Schools','Verdict Support curated prompt','{"conceptual":3,"research":3,"argument":4,"stakeholders":4,"rebuttal":3,"context":3}','moderate','Consider mobility, safety, local business, accessibility and public space.'),
('This House would give students a formal role in school policy decisions.','Governance','World Schools','Verdict Support curated prompt','{"conceptual":2,"research":2,"argument":3,"stakeholders":3,"rebuttal":2,"context":2}','low','Explore representation, expertise, time, accountability and student agency.'),
('This House believes online platforms should label AI-generated political content.','Media literacy','World Schools','Verdict Support curated prompt','{"conceptual":4,"research":4,"argument":4,"stakeholders":4,"rebuttal":4,"context":4}','high','Balance transparency, expression, implementation, context and public trust.');

insert into public.motion_skill_map(motion_id, skill_id)
select m.id, s.id from public.motions m join public.skills s on
  (m.category = 'Education' and s.sort_order in (1,5,7)) or
  (m.category = 'Environment' and s.sort_order in (3,5,8)) or
  (m.category = 'Technology' and s.sort_order in (2,3,5)) or
  (m.category = 'Governance' and s.sort_order in (1,5,8)) or
  (m.category in ('Ethics','Media literacy','Culture and media') and s.sort_order in (2,3,5));

create or replace function public.set_updated_at()
returns trigger language plpgsql as $$ begin new.updated_at = now(); return new; end; $$;
create or replace function public.protect_profile_role()
returns trigger language plpgsql as $$ begin
  if new.role is distinct from old.role and auth.uid() is not null and auth.role() <> 'service_role' then
    raise exception 'Profile roles are managed by an authorised administrator.';
  end if;
  return new;
end; $$;
create trigger profiles_updated_at before update on public.profiles for each row execute procedure public.set_updated_at();
create trigger profiles_protect_role before update on public.profiles for each row execute procedure public.protect_profile_role();
create trigger goals_updated_at before update on public.goals for each row execute procedure public.set_updated_at();
create trigger reflections_updated_at before update on public.self_reflections for each row execute procedure public.set_updated_at();
create trigger mentor_feedback_updated_at before update on public.mentor_feedback for each row execute procedure public.set_updated_at();

alter table public.profiles enable row level security;
alter table public.clubs enable row level security;
alter table public.club_memberships enable row level security;
alter table public.mentor_assignments enable row level security;
alter table public.skills enable row level security;
alter table public.debates enable row level security;
alter table public.skill_assessments enable row level security;
alter table public.mentor_feedback enable row level security;
alter table public.goals enable row level security;
alter table public.self_reflections enable row level security;
alter table public.motions enable row level security;
alter table public.motion_skill_map enable row level security;
alter table public.motion_assignments enable row level security;

create policy "Users view own or assigned student profiles" on public.profiles for select to authenticated
using (id = auth.uid() or public.is_assigned_mentor(id));
create policy "Users update allowed profile fields" on public.profiles for update to authenticated
using (id = auth.uid()) with check (id = auth.uid());
-- No client insert policy for profiles: trigger creates student profiles; role changes are administrative.

create policy "Members view their own club membership" on public.club_memberships for select to authenticated
using (user_id = auth.uid() or public.is_assigned_mentor(user_id));
create policy "Assigned mentors view their assignment" on public.mentor_assignments for select to authenticated
using (mentor_id = auth.uid() or student_id = auth.uid());
create policy "Authenticated users read skill definitions" on public.skills for select to authenticated using (true);

create policy "Students and assigned mentors read debates" on public.debates for select to authenticated
using (student_id = auth.uid() or public.is_assigned_mentor(student_id));
create policy "Students record own debates" on public.debates for insert to authenticated
with check (student_id = auth.uid() and recorded_by = auth.uid());
create policy "Students update own debates" on public.debates for update to authenticated
using (student_id = auth.uid()) with check (student_id = auth.uid() and recorded_by = auth.uid());
create policy "Assigned mentors can record student debates" on public.debates for insert to authenticated
with check (public.is_assigned_mentor(student_id) and recorded_by = auth.uid());

create policy "Students and assigned mentors read skill observations" on public.skill_assessments for select to authenticated
using (student_id = auth.uid() or public.is_assigned_mentor(student_id));
create policy "Students insert only self observations" on public.skill_assessments for insert to authenticated
with check (student_id = auth.uid() and assessor_id = auth.uid() and source = 'student_self');
create policy "Assigned mentors add mentor observations" on public.skill_assessments for insert to authenticated
with check (public.is_assigned_mentor(student_id) and assessor_id = auth.uid() and source in ('mentor','structured_observation'));
-- Observations are append-only. Corrections create a new observation with context.

create policy "Mentors and students read permitted feedback" on public.mentor_feedback for select to authenticated
using ((mentor_id = auth.uid() and public.is_assigned_mentor(student_id)) or (student_id = auth.uid() and shared_with_student));
create policy "Assigned mentors create feedback" on public.mentor_feedback for insert to authenticated
with check (mentor_id = auth.uid() and public.is_assigned_mentor(student_id));
create policy "Assigned mentors edit feedback" on public.mentor_feedback for update to authenticated
using (mentor_id = auth.uid() and public.is_assigned_mentor(student_id))
with check (mentor_id = auth.uid() and public.is_assigned_mentor(student_id));

create policy "Students and assigned mentors read goals" on public.goals for select to authenticated
using (student_id = auth.uid() or public.is_assigned_mentor(student_id));
create policy "Students create own goals" on public.goals for insert to authenticated
with check (student_id = auth.uid() and created_by = auth.uid());
create policy "Students update own goals" on public.goals for update to authenticated
using (student_id = auth.uid()) with check (student_id = auth.uid());
create policy "Assigned mentors update goals" on public.goals for update to authenticated
using (public.is_assigned_mentor(student_id)) with check (public.is_assigned_mentor(student_id));

create policy "Students read own reflections" on public.self_reflections for select to authenticated
using (student_id = auth.uid() or public.is_assigned_mentor(student_id));
create policy "Students create own reflections" on public.self_reflections for insert to authenticated
with check (student_id = auth.uid());
create policy "Students update own reflections" on public.self_reflections for update to authenticated
using (student_id = auth.uid()) with check (student_id = auth.uid());

create policy "Authenticated users read published motions" on public.motions for select to authenticated using (status = 'published');
create policy "Authenticated users read motion skill mapping" on public.motion_skill_map for select to authenticated using (exists(select 1 from public.motions m where m.id = motion_id and m.status = 'published'));
create policy "Students and assigned mentors view motion assignments" on public.motion_assignments for select to authenticated
using (student_id = auth.uid() or public.is_assigned_mentor(student_id));
create policy "Assigned mentors create motion assignments" on public.motion_assignments for insert to authenticated
with check (public.is_assigned_mentor(student_id) and assigned_by = auth.uid());
create policy "Assigned mentors update motion assignments" on public.motion_assignments for update to authenticated
using (public.is_assigned_mentor(student_id)) with check (public.is_assigned_mentor(student_id));

-- Relationship, role and club provisioning intentionally has no client write policies.
-- Use a trusted admin workflow or server-side service role after verifying club authority.

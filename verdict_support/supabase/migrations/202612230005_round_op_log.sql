-- Durable operation log for club rounds.
--
-- Realtime broadcast is fire-and-forget. This append-only log gives every
-- operation a server-assigned sequence so a client that missed frames can
-- catch up with `GET /api/club/rounds/:roundId/ops?afterSeq=...` and replay in
-- order (see src/lib/club/resyncProtocol.ts).
--
-- The client opId is a string (e.g. "club-op-<uuid>"), not a uuid, so the
-- primary key is text with a length guard.

create table if not exists public.club_round_ops (
  op_id text primary key check (length(op_id) between 1 and 120),
  round_id uuid not null references public.debate_rounds(id) on delete cascade,
  seq bigint generated always as identity,
  actor_user_id uuid not null references public.profiles(id) on delete cascade,
  op_type text not null check (length(op_type) between 1 and 80),
  payload jsonb not null check (jsonb_typeof(payload) = 'object'),
  created_at timestamptz not null default now()
);

create index if not exists club_round_ops_round_seq_idx on public.club_round_ops(round_id, seq);
create index if not exists club_round_ops_actor_idx on public.club_round_ops(actor_user_id);

alter table public.club_round_ops enable row level security;

-- Read: anyone who can already view the round (judges, speakers, seated
-- spectators, managers). The op log carries the same material as the round.
drop policy if exists "Round viewers read op log" on public.club_round_ops;
create policy "Round viewers read op log" on public.club_round_ops
  for select to authenticated
  using (public.can_view_round(round_id));

-- Write: only a seated judge, speaker or the chair may append, and only as
-- themselves. Spectators and outsiders have no insert policy.
drop policy if exists "Seated participants append op log" on public.club_round_ops;
create policy "Seated participants append op log" on public.club_round_ops
  for insert to authenticated
  with check (
    actor_user_id = auth.uid()
    and (
      public.is_round_judge(round_id)
      or public.is_round_speaker(round_id)
      or public.is_round_chair(round_id)
    )
  );

-- No update/delete policies: the log is evidence. The trigger below keeps it
-- append-only even for roles that bypass RLS, with service-role teardown only.
create or replace function public.protect_round_op_log()
returns trigger
language plpgsql
security definer set search_path = public
as $$
begin
  if tg_op = 'UPDATE' then
    raise exception 'The round operation log is append-only.';
  end if;
  if not public.is_service_role() then
    raise exception 'The round operation log is append-only.';
  end if;
  return old;
end;
$$;

drop trigger if exists club_round_ops_append_only on public.club_round_ops;
create trigger club_round_ops_append_only
  before update or delete on public.club_round_ops
  for each row execute function public.protect_round_op_log();

grant select, insert on public.club_round_ops to authenticated;

comment on table public.club_round_ops is 'Append-only ordered operation log; powers ACK-based catch-up after a partition.';

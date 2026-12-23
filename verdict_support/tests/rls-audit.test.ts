import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Static audit of the debate_live_suite migration. A real RLS proof needs a
// Postgres instance, which this test environment does not have; this guards the
// policy shape so a future edit cannot quietly reintroduce cross-table recursion
// or an owner-only realtime feed.
const here = path.dirname(fileURLToPath(import.meta.url));
const sql = readFileSync(path.resolve(here, '../supabase/migrations/202612220001_debate_live_suite.sql'), 'utf8');
const security = readFileSync(path.resolve(here, '../supabase/migrations/202612230002_club_security_and_ballot_sealing.sql'), 'utf8');
const hardening = readFileSync(path.resolve(here, '../supabase/migrations/202612230003_ledger_and_teardown_hardening.sql'), 'utf8');
const realtimeAuth = readFileSync(path.resolve(here, '../supabase/migrations/202612230004_realtime_panel_authorization.sql'), 'utf8');
const opLog = readFileSync(path.resolve(here, '../supabase/migrations/202612230005_round_op_log.sql'), 'utf8');

test('access helpers are security definer with a pinned search path', () => {
  for (const name of ['is_club_member', 'is_club_admin', 'can_view_round', 'can_manage_round', 'is_round_judge', 'is_round_speaker', 'can_contribute_round']) {
    assert.match(sql, new RegExp(`create or replace function public\\.${name}\\(`), `${name} is missing`);
    assert.match(sql, new RegExp(`revoke all on function public\\.${name.replace(/[()]/g, '\\$&')}`), `${name} is not revoked from public`);
    assert.match(sql, new RegExp(`grant execute on function public\\.${name.replace(/[()]/g, '\\$&')}`), `${name} is not granted to authenticated`);
  }
  const definers = sql.match(/security definer set search_path = public/g) ?? [];
  assert.ok(definers.length >= 7, `expected at least 7 pinned definer helpers, found ${definers.length}`);
});

test('club policies use helpers instead of recursively selecting the other table', () => {
  assert.match(sql, /create policy "Members read clubs"[\s\S]{0,240}public\.is_club_member\(id\)/);
  assert.match(sql, /create policy "Read own membership or as coach"[\s\S]{0,240}public\.is_club_admin\(club_id\)/);
  assert.doesNotMatch(sql, /create policy "Members read clubs"[\s\S]{0,400}from public\.debate_club_members/);
  assert.doesNotMatch(sql, /create policy "Read own membership or as coach"[\s\S]{0,400}from public\.debate_clubs/);
  assert.match(sql, /Read system and own debate formats[\s\S]{0,400}public\.is_club_member\(club_id\)/);
  assert.match(sql, /Read system and own debate rubrics[\s\S]{0,400}public\.is_club_member\(club_id\)/);
});

test('round children inherit one audited access predicate', () => {
  assert.match(sql, /create policy "Read round children"[\s\S]{0,200}public\.can_view_round\(round_id\)/);
  assert.match(sql, /create policy "Write round children"[\s\S]{0,240}public\.can_manage_round\(round_id\)/);
  assert.match(sql, /create policy "Participants add flow"[\s\S]{0,240}public\.can_contribute_round\(round_id\)/);
  assert.match(sql, /create policy "Participants add telemetry"[\s\S]{0,240}public\.can_contribute_round\(round_id\)/);
  assert.match(sql, /create policy "Participants offer POIs"[\s\S]{0,300}public\.is_round_speaker\(round_id, from_side\)/);
});

test('participant reads never recurse into their own policy', () => {
  const policy = sql.match(/create policy "Read round participants"[\s\S]*?;/)?.[0] ?? '';
  assert.ok(policy.includes('public.can_view_round(round_id)'));
  assert.doesNotMatch(policy, /from public\.round_participants/);
});

test('ballots are judge-scoped, seal-aware and immutable once sealed', () => {
  assert.match(sql, /create policy "Read round ballots"[\s\S]{0,200}public\.can_view_round\(round_id\)/);
  assert.match(sql, /create policy "Judges write ballots"[\s\S]{0,300}public\.is_round_judge\(round_id\)/);
  assert.match(sql, /create policy "Judges update own ballots"[\s\S]{0,240}not sealed/);
  assert.match(sql, /create trigger round_ballots_sealed[\s\S]{0,180}protect_sealed_ballot/);
  assert.match(sql, /old\.sealed then raise exception 'Sealed ballots are immutable\.'/);
  assert.match(sql, /add column if not exists sealed_at/);
});

test('flow parents stay inside the round and prep locks are enforced', () => {
  assert.match(sql, /create trigger flow_nodes_same_round[\s\S]{0,180}enforce_flow_node_round/);
  assert.match(sql, /p\.round_id = new\.round_id/);
  assert.match(sql, /That clash link would create a cycle/);
  assert.match(sql, /create trigger prep_room_locks_guard[\s\S]{0,180}protect_locked_prep/);
  assert.match(sql, /Prep is locked for this round/);
});

test('realtime publishes the live tables so RLS can filter subscribers', () => {
  assert.match(sql, /pg_publication where pubname = 'supabase_realtime'/);
  for (const table of ['debate_rounds', 'flow_nodes', 'poi_events', 'round_ballots', 'prep_room_locks', 'speech_telemetry']) {
    assert.match(sql, new RegExp(`array\\[[^\\]]*'${table}'`), `${table} is not in the realtime publication list`);
  }
});

test('sealed club ballots are readable only by their judge, the chair, or after release', () => {
  assert.match(security, /create table if not exists public\.club_ballots/);
  assert.match(security, /alter table public\.club_ballots enable row level security/);
  const policy = security.match(/create policy "Read sealed club ballots"[\s\S]*?;/)?.[0] ?? '';
  assert.ok(policy);
  assert.match(policy, /judge_id = auth\.uid\(\)/);
  assert.match(policy, /public\.is_round_chair\(round_id\)/);
  assert.match(policy, /ballot_released and public\.can_view_round\(round_id\)/);
  assert.match(security, /create policy "Judges submit own club ballots"[\s\S]{0,300}public\.is_round_judge\(round_id\)/);
  assert.match(security, /create policy "Judges edit own draft ballots"[\s\S]{0,240}not ballot_released/);
  assert.match(security, /create policy "Chair releases panel ballots"[\s\S]{0,240}public\.is_round_chair\(round_id\)/);
  // No delete policy at all: ballots are evidence.
  assert.doesNotMatch(security, /create policy [^\n]* on public\.club_ballots[\s\S]{0,100}for delete/);
});

test('the ballot guard makes release chair-only, one-way and audit-visible', () => {
  assert.match(security, /create trigger club_ballots_guard[\s\S]{0,180}protect_club_ballot/);
  assert.match(security, /Only the chair can release a ballot/);
  assert.match(security, /Released club ballots are immutable/);
  assert.match(security, /The chair may only release a judge ballot, not rewrite it/);
  assert.match(security, /Ballot release cannot be reversed/);
  assert.match(security, /new\.ballot_released = false/);
  assert.match(security, /'BALLOT_SUBMITTED'/);
  assert.match(security, /'BALLOT_RELEASED'/);
  assert.match(security, /create trigger club_ballots_audit[\s\S]{0,140}audit_club_ballot/);
});

test('sealed ballots are never added to the realtime publication', () => {
  assert.doesNotMatch(security, /alter publication supabase_realtime[\s\S]{0,120}club_ballots/);
  assert.doesNotMatch(security, /add table public\.club_ballots/);
  assert.doesNotMatch(security, /array\[[^\]]*'club_ballots'/);
});

test('seat caps and one-seat-per-user are enforced in Postgres', () => {
  assert.match(security, /create unique index if not exists round_participants_one_seat_per_user[\s\S]{0,180}round_id, user_id/);
  assert.match(security, /create trigger round_participants_capacity[\s\S]{0,160}enforce_round_seat_capacity/);
  assert.match(security, /when 'bp' then 8 when 'wsdc' then 6 when 'pf' then 4 when 'ld' then 2/);
  assert.match(security, /judges >= 5/);
  assert.match(security, /observers >= 10/);
});

test('spectators cannot insert flow nodes at the database layer', () => {
  const policy = security.match(/create policy "Participants add flow"[\s\S]*?;/)?.[0] ?? '';
  assert.ok(policy);
  assert.match(policy, /on public\.debate_flow_nodes/);
  assert.match(policy, /public\.is_round_contributor\(round_id\)/);
  assert.match(security, /p\.role in \('speaker', 'judge', 'coach'\)/);
});

test('the audit ledger is append-only and manager-readable', () => {
  assert.match(security, /create table if not exists public\.debate_audit_events/);
  assert.match(security, /action text not null check \(action in \([\s\S]{0,300}'SEAT_OVERRIDDEN'[\s\S]{0,300}'TIMER_DISPUTE'/);
  assert.match(security, /create policy "Managers read debate audit"[\s\S]{0,200}public\.can_manage_round\(round_id\) or public\.is_round_chair\(round_id\)/);
  assert.doesNotMatch(security, /create policy [^\n]* on public\.debate_audit_events[\s\S]{0,80}for (update|delete)/);
  assert.match(security, /grant select, insert on public\.debate_audit_events to authenticated/);
});

test('only service-role teardown may delete evidence, and the ledger stays append-only', () => {
  assert.match(hardening, /create or replace function public\.is_service_role\(\)/);
  assert.match(hardening, /current_setting\('role', true\), ''\) = 'service_role'/);
  assert.match(hardening, /current_setting\('request\.jwt\.claim\.role', true\)/);
  assert.match(hardening, /if tg_op = 'DELETE' then[\s\S]{0,120}if public\.is_service_role\(\) then[\s\S]{0,80}return old;/);
  assert.match(hardening, /raise exception 'Club ballots are immutable\.'/);
  // A cascade during sandbox teardown must not be blocked, but a chair's
  // delete must still be rejected by the same trigger.
  assert.match(hardening, /create trigger debate_audit_immutable[\s\S]{0,140}protect_debate_audit/);
  assert.match(hardening, /if tg_op = 'UPDATE' then\s+raise exception 'The debate audit ledger is append-only\.'/);
  assert.match(hardening, /round_participants_single_chair/);
  assert.match(hardening, /This round already has a chair\./);
  assert.match(hardening, /round_participants_seat_role_check/);
});

test('the judge panel channel is private and authorized by round seats', () => {
  // The topic parser must never raise on a hostile string before RLS runs.
  assert.match(realtimeAuth, /create or replace function public\.club_panel_round\(topic text\)/);
  assert.match(realtimeAuth, /\^club-panel:\[0-9a-fA-F-\]\{36\}\$/);
  assert.match(realtimeAuth, /exception when others then\s+return null;/);
  // Policies are scoped to authenticated Realtime broadcast frames only.
  assert.match(realtimeAuth, /to_regclass\('realtime\.messages'\)/);
  assert.match(realtimeAuth, /create policy "Club panel judges receive"[\s\S]{0,400}for select[\s\S]{0,400}to authenticated/);
  assert.match(realtimeAuth, /create policy "Club panel judges send"[\s\S]{0,400}for insert[\s\S]{0,400}to authenticated/);
  assert.match(realtimeAuth, /realtime\.messages\.extension = 'broadcast'/);
  assert.match(realtimeAuth, /public\.is_round_judge\(public\.club_panel_round\(realtime\.topic\(\)\)\)/);
  assert.match(realtimeAuth, /public\.is_round_chair\(public\.club_panel_round\(realtime\.topic\(\)\)\)/);
  // No anonymous policy: a rogue client with only the room code gets nothing.
  assert.doesNotMatch(realtimeAuth, /to anon/);
});

test('the round operation log is participant-scoped and append-only', () => {
  assert.match(opLog, /create table if not exists public\.club_round_ops/);
  assert.match(opLog, /seq bigint generated always as identity/);
  assert.match(opLog, /alter table public\.club_round_ops enable row level security/);
  assert.match(opLog, /create policy "Round viewers read op log"[\s\S]{0,220}public\.can_view_round\(round_id\)/);
  assert.match(opLog, /create policy "Seated participants append op log"[\s\S]{0,320}actor_user_id = auth\.uid\(\)/);
  assert.match(opLog, /public\.is_round_judge\(round_id\)[\s\S]{0,180}public\.is_round_speaker\(round_id\)[\s\S]{0,180}public\.is_round_chair\(round_id\)/);
  assert.doesNotMatch(opLog, /create policy[^;]*for (update|delete)/i, 'no client may rewrite history');
  assert.match(opLog, /create trigger club_round_ops_append_only[\s\S]{0,140}protect_round_op_log/);
  assert.match(opLog, /if not public\.is_service_role\(\) then\s+raise exception/);
});

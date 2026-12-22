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

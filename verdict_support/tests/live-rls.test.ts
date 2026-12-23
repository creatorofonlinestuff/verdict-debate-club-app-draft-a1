// Live JWT-context RLS suite. Unlike tests/rls-audit.test.ts (which parses the
// SQL), this talks to a real Supabase project with real user JWTs minted by the
// gated POST /api/auth/test-session route.
//
// Opt in explicitly:
//   $env:VERDICT_LIVE_URL='https://verdict-debate-lab.vercel.app'
//   $env:VERDICT_TEST_AUTH_SECRET='<32+ char secret>'
//   $env:VITE_SUPABASE_URL='https://<project>.supabase.co'
//   $env:VITE_SUPABASE_ANON_KEY='<anon key>'
//   npx tsx --test tests/live-rls.test.ts
//
// Every round is created by the synthetic chair and removed in a finally block
// through the gated /api/tests/cleanup route (service role, test-owned rounds
// only), so a failing assertion cannot leave fixtures behind.

import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';

const BASE = process.env.VERDICT_LIVE_URL ?? '';
const SECRET = process.env.VERDICT_TEST_AUTH_SECRET ?? '';
const SUPABASE_URL = process.env.VITE_SUPABASE_URL ?? '';
const ANON = process.env.VITE_SUPABASE_ANON_KEY ?? '';
const LIVE = Boolean(BASE && SECRET.length >= 32 && SUPABASE_URL && ANON);
const SKIP = LIVE ? false : 'Set VERDICT_LIVE_URL, VERDICT_TEST_AUTH_SECRET, VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY to run the live RLS suite.';

type Identity = { label: string; userId: string; client: SupabaseClient };
const ids: Record<'chair' | 'wing1' | 'wing2' | 'prop' | 'opp' | 'spectator' | 'outsider', Identity> = {} as never;

const mint = async (label: string, role: string, email: string): Promise<Identity> => {
  const response = await fetch(`${BASE}/api/auth/test-session`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-verdict-test-secret': SECRET },
    body: JSON.stringify({ role, email, displayName: label }),
  });
  assert.equal(response.status, 200, `mint ${label} failed: ${response.status} ${await response.text()}`);
  const body = await response.json() as { session?: { access_token?: string; refresh_token?: string }; user?: { id?: string } };
  assert.ok(body.session?.access_token && body.user?.id, `mint ${label} returned no session`);
  const client = createClient(SUPABASE_URL, ANON, { auth: { persistSession: false, autoRefreshToken: false } });
  const { error } = await client.auth.setSession({ access_token: body.session.access_token, refresh_token: body.session.refresh_token ?? '' });
  assert.ifError(error);
  return { label, userId: body.user.id, client };
};

before(async () => {
  if (!LIVE) return;
  ids.chair = await mint('Chair', 'chair', 'chair@verdict.test');
  ids.wing1 = await mint('Wing 1', 'wing', 'wing1@verdict.test');
  ids.wing2 = await mint('Wing 2', 'wing', 'wing2@verdict.test');
  ids.prop = await mint('Prop', 'prop1', 'prop1@verdict.test');
  ids.opp = await mint('Opp', 'opp1', 'opp1@verdict.test');
  ids.spectator = await mint('Spectator', 'spectator', 'spectator@verdict.test');
  ids.outsider = await mint('Outsider', 'spectator', 'outsider@verdict.test');
});

/** Create a round as the chair and always tear it down through the gated route. */
async function withRound(format: string, run: (roundId: string) => Promise<void>): Promise<void> {
  const chair = ids.chair;
  const { data, error } = await chair.client.from('debate_rounds')
    .insert({ format_slug: format, motion: `Live RLS audit ${format} ${Date.now()}`, created_by: chair.userId, status: 'live' })
    .select('id').single();
  assert.ifError(error);
  const roundId = String(data?.id ?? '');
  assert.match(roundId, /^[0-9a-f-]{36}$/);
  try {
    await run(roundId);
  } finally {
    const response = await fetch(`${BASE}/api/tests/cleanup`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-verdict-test-secret': SECRET },
      body: JSON.stringify({ roundId }),
    });
    assert.equal(response.status, 200, `cleanup of ${roundId} failed: ${response.status} ${await response.text()}`);
  }
}

async function seatPanel(roundId: string, options: { prop?: boolean; opp?: boolean; spectator?: boolean } = {}): Promise<void> {
  const rows: Record<string, unknown>[] = [
    { round_id: roundId, seat: 0, user_id: ids.chair.userId, display_name: 'Chair', role: 'judge', metadata: { seat_role: 'chair' } },
    { round_id: roundId, seat: 1, user_id: ids.wing1.userId, display_name: 'Wing 1', role: 'judge', metadata: { seat_role: 'wing' } },
    { round_id: roundId, seat: 2, user_id: ids.wing2.userId, display_name: 'Wing 2', role: 'judge', metadata: { seat_role: 'wing' } },
  ];
  if (options.prop !== false) rows.push({ round_id: roundId, seat: 3, user_id: ids.prop.userId, display_name: 'Prop', role: 'speaker', side: 'proposition' });
  if (options.opp !== false) rows.push({ round_id: roundId, seat: 4, user_id: ids.opp.userId, display_name: 'Opp', role: 'speaker', side: 'opposition' });
  if (options.spectator !== false) rows.push({ round_id: roundId, seat: 5, user_id: ids.spectator.userId, display_name: 'Spec', role: 'observer' });
  const { error } = await ids.chair.client.from('round_participants').insert(rows);
  assert.ifError(error);
}

async function insertBallot(identity: Identity, roundId: string, notes: string): Promise<string> {
  const { data, error } = await identity.client.from('club_ballots').insert({
    round_id: roundId,
    judge_id: identity.userId,
    ballot: { winner: 'proposition', margin: 1 },
    speaker_scores: [{ segmentIndex: 0, speaker: 'Prop One', points: 75, scale: 'wsdc' }],
    panel_notes: notes,
  }).select('id').single();
  assert.ifError(error);
  return String(data?.id ?? '');
}

async function rejected(builder: PromiseLike<{ data: unknown; error: { message?: string; code?: string } | null }>, pattern?: RegExp): Promise<void> {
  const { data, error } = await builder;
  assert.ok(error, `expected a database rejection, got ${JSON.stringify(data)}`);
  if (pattern) assert.match(String(error?.message ?? ''), pattern);
}

/** RLS may filter a row silently: either an error or zero affected rows is a block. */
async function blocked(builder: PromiseLike<{ data: unknown; error: { message?: string } | null }>): Promise<void> {
  const { data, error } = await builder;
  if (error) return;
  assert.equal((data as unknown[] | null)?.length ?? 0, 0, 'expected no rows to change');
}

const rows = (result: { data: unknown[] | null; error: { message?: string } | null }): Record<string, unknown>[] => {
  assert.ifError(result.error);
  return (result.data ?? []) as Record<string, unknown>[];
};

test('live RLS: judges see only their own draft, the chair sees all, debaters see nothing until release', { skip: SKIP }, async () => {
  await withRound('bp', async roundId => {
    await seatPanel(roundId);
    await insertBallot(ids.chair, roundId, 'chair draft');
    const wing1Ballot = await insertBallot(ids.wing1, roundId, 'wing 1 draft');
    const wing2Ballot = await insertBallot(ids.wing2, roundId, 'wing 2 draft');

    const own = rows(await ids.wing1.client.from('club_ballots').select('id, judge_id'));
    assert.equal(own.length, 1, 'a wing judge sees exactly their own draft');
    assert.equal(own[0].judge_id, ids.wing1.userId);
    assert.equal(own.some(row => row.id === wing2Ballot), false, 'another wing draft is invisible');

    const chairView = rows(await ids.chair.client.from('club_ballots').select('id'));
    assert.equal(chairView.length, 3, 'the chair sees every panel draft');
    const propBefore = rows(await ids.prop.client.from('club_ballots').select('id'));
    assert.equal(propBefore.length, 0, 'a debater sees zero rows before release');
    assert.equal(rows(await ids.spectator.client.from('club_ballots').select('id')).length, 0);
    assert.equal(rows(await ids.outsider.client.from('club_ballots').select('id')).length, 0);

    // The chair may not rewrite another judge's numbers or notes.
    await rejected(ids.chair.client.from('club_ballots').update({ panel_notes: 'rewritten' }).eq('id', wing1Ballot).select('id'), /may only release/i);

    // Exactly one release transition is allowed.
    const released = await ids.chair.client.from('club_ballots').update({ ballot_released: true }).eq('id', wing1Ballot).select('id, ballot_released');
    assert.ifError(released.error);
    assert.equal(released.data?.length, 1);
    await rejected(ids.chair.client.from('club_ballots').update({ ballot_released: true }).eq('id', wing1Ballot), /immutable/i);
    await blocked(ids.wing1.client.from('club_ballots').update({ panel_notes: 'after release' }).eq('id', wing1Ballot).select('id'));
    await blocked(ids.wing1.client.from('club_ballots').delete().eq('id', wing1Ballot).select('id'));

    // Post-release: visible read-only rows, unreleased drafts still sealed.
    assert.equal(rows(await ids.prop.client.from('club_ballots').select('id')).length, 1);
    assert.equal(rows(await ids.spectator.client.from('club_ballots').select('id')).length, 1);
    assert.equal(rows(await ids.outsider.client.from('club_ballots').select('id')).length, 0);
    const afterRelease = rows(await ids.prop.client.from('club_ballots').select('id, judge_id'));
    assert.equal(afterRelease[0].id, wing1Ballot);
    assert.equal(afterRelease.some(row => row.id === wing2Ballot), false, 'unreleased drafts stay sealed');
    await blocked(ids.prop.client.from('club_ballots').update({ panel_notes: 'hijack' }).eq('id', wing1Ballot).select('id'));
    await blocked(ids.prop.client.from('club_ballots').delete().eq('id', wing1Ballot).select('id'));
  });
});

test('live RLS: seat caps, double seating and spectator writes are rejected by Postgres', { skip: SKIP }, async () => {
  await withRound('bp', async roundId => {
    await seatPanel(roundId);
    // BP allows eight speakers; two are seated, add six anonymous seats.
    const extra = Array.from({ length: 6 }, (_, index) => ({ round_id: roundId, seat: 10 + index, user_id: null, display_name: `Fill ${index}`, role: 'speaker' }));
    assert.ifError((await ids.chair.client.from('round_participants').insert(extra)).error);
    await rejected(ids.chair.client.from('round_participants').insert({ round_id: roundId, seat: 20, user_id: null, display_name: 'Ninth', role: 'speaker' }), /already has its 8 speakers/i);

    // One user cannot hold two seats in the same round.
    await rejected(ids.chair.client.from('round_participants').insert({ round_id: roundId, seat: 21, user_id: ids.wing1.userId, display_name: 'Wing 1 again', role: 'judge' }), /duplicate|unique/i);

    // A spectator cannot write the flow.
    await rejected(ids.spectator.client.from('debate_flow_nodes').insert({ round_id: roundId, author_id: ids.spectator.userId, segment_index: 0, position: 0, side: 'proposition', kind: 'argument', card: { claim: 'hijack' } }));

    // The audit ledger accepts an authenticated append but never a rewrite.
    const appended = await ids.chair.client.from('debate_audit_events').insert({ round_id: roundId, actor_id: ids.chair.userId, action: 'SEAT_OVERRIDDEN', detail: { seat: 10 } }).select('id').single();
    assert.ifError(appended.error);
    const eventId = String(appended.data?.id ?? '');
    await blocked(ids.chair.client.from('debate_audit_events').update({ action: 'RESULT_OVERRIDDEN' }).eq('id', eventId).select('id'));
    await blocked(ids.chair.client.from('debate_audit_events').delete().eq('id', eventId).select('id'));
    await rejected(ids.spectator.client.from('debate_audit_events').insert({ round_id: roundId, actor_id: ids.spectator.userId, action: 'TIMER_DISPUTE', detail: {} }));
  });
});

test('live RLS: every format enforces its own speaker cap', { skip: SKIP }, async () => {
  for (const [format, cap] of [['bp', 8], ['wsdc', 6], ['pf', 4], ['ld', 2]] as const) {
    await withRound(format, async roundId => {
      await seatPanel(roundId, { prop: false, opp: false, spectator: false });
      const speakers = Array.from({ length: cap }, (_, index) => ({ round_id: roundId, seat: 10 + index, user_id: null, display_name: `Speaker ${index}`, role: 'speaker' }));
      assert.ifError((await ids.chair.client.from('round_participants').insert(speakers)).error);
      await rejected(ids.chair.client.from('round_participants').insert({ round_id: roundId, seat: 30, user_id: null, display_name: 'Overflow', role: 'speaker' }), new RegExp(`already has its ${cap} speakers`, 'i'));
    });
  }
});

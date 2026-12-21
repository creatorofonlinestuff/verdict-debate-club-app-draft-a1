import assert from 'node:assert/strict';
import { test } from 'node:test';
import { sha256Hex } from '../src/lib/math/sha256.ts';
import {
  createBlindRound, leaksIdentity, lockRound, unmaskRound, verifyBlindBallot,
  type BlindRoundInput,
} from '../src/lib/math/blindBallot.ts';

const people = [
  { id: 'p1', name: 'Aarav Mehta', school: 'Cathedral', wins: 7, losses: 0, teamId: 't1' },
  { id: 'p2', name: 'Sofia Okafor', school: 'Riverside', wins: 5, losses: 2, teamId: 't1' },
  { id: 'p3', name: 'Léa Nguyen', school: 'Hillview', wins: 3, losses: 4, teamId: 't2' },
];

function roundInput(overrides: Partial<BlindRoundInput> = {}): BlindRoundInput {
  return {
    roundId: 'R3',
    secret: 'organiser-secret-2026',
    teams: [
      { id: 't1', name: 'Cathedral A', side: 'prop' },
      { id: 't2', name: 'Hillview B', side: 'opp' },
    ],
    participants: people,
    ...overrides,
  };
}

test('SHA-256 matches the FIPS 180-4 vectors', () => {
  assert.equal(sha256Hex(''), 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
  assert.equal(sha256Hex('abc'), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  assert.equal(sha256Hex('The quick brown fox jumps over the lazy dog'), 'd7a8fbb307d7809469ca9abcb0082e4f8d5651e46d3cdb762d02d0bf37c9e592');
});

test('the public round carries aliases but no names, schools or records', () => {
  const round = createBlindRound(roundInput());
  assert.deepEqual(leaksIdentity(round, people.flatMap(person => [person.name, person.school])), []);
  assert.equal(round.cards.length, 3);
  for (const card of round.cards) assert.match(card.alias, /^Debater-[A-HJ-NP-Z][2-9]$/);
  const teamAliases = round.teamCards.map(card => card.alias);
  assert.equal(new Set(teamAliases).size, teamAliases.length, 'team aliases must be unique');
  assert.ok(round.teamCards.some(card => /^Prop-/.test(card.alias)));
  assert.ok(round.teamCards.some(card => /^Opp-/.test(card.alias)));
  assert.equal(new Set(round.cards.map(card => card.alias)).size, round.cards.length, 'aliases must be unique');
  assert.match(round.commitment, /^[0-9a-f]{64}$/);
  assert.match(round.sealed, /^[0-9a-f]+$/);
});

test('aliases are deterministic per round and change with the salt', () => {
  const first = createBlindRound(roundInput());
  const again = createBlindRound(roundInput());
  const nextRound = createBlindRound(roundInput({ roundId: 'R4' }));
  const otherSecret = createBlindRound(roundInput({ secret: 'different-secret-2026' }));
  assert.deepEqual(first.cards, again.cards);
  assert.notDeepEqual(first.cards, nextRound.cards);
  assert.notDeepEqual(first.cards, otherSecret.cards);
});

test('unmasking is refused before the ballots lock', () => {
  const round = createBlindRound(roundInput());
  assert.throws(() => unmaskRound(round, 'organiser-secret-2026'), /lock/i);
});

test('locked ballots unmask with the right secret and fail with the wrong one', () => {
  const round = createBlindRound(roundInput());
  const aliases = round.cards.map(card => card.alias);
  const locked = lockRound(round, [
    { judge: 'J1', rankings: aliases, speakerPoints: { [aliases[0]]: 78 } },
    { judge: 'J2', rankings: [...aliases].reverse() },
  ], new Date('2026-03-01T10:00:00Z'));
  assert.equal(locked.locked, true);
  assert.equal(locked.ballots.length, 2);
  assert.ok(locked.ballots.every(ballot => verifyBlindBallot(locked, ballot)));
  const revealed = unmaskRound(locked, 'organiser-secret-2026', new Date('2026-03-01T11:00:00Z'));
  assert.deepEqual(revealed.participants.map(row => row.name).sort(), people.map(person => person.name).sort());
  assert.deepEqual(revealed.ballotCommitments, locked.ballots.map(ballot => ballot.commitment));
  assert.throws(() => unmaskRound(locked, 'wrong-secret-2026'), /secret/i);
});

test('a tampered ballot fails its commitment', () => {
  const round = createBlindRound(roundInput());
  const alias = round.cards[0].alias;
  const locked = lockRound(round, [{ judge: 'J1', rankings: [alias] }]);
  const ballot = locked.ballots[0];
  assert.equal(verifyBlindBallot(locked, ballot), true);
  assert.equal(verifyBlindBallot(locked, { ...ballot, rankings: [...ballot.rankings, 'Debater-Z9'] }), false);
});

test('locking rejects unknown aliases, duplicate judges, empty ballots and relocking', () => {
  const round = createBlindRound(roundInput());
  const alias = round.cards[0].alias;
  assert.throws(() => lockRound(round, [{ judge: 'J1', rankings: ['Debater-Z9'] }]), /unknown/i);
  assert.throws(() => lockRound(round, [{ judge: 'J1', rankings: [alias] }, { judge: 'J1', rankings: [alias] }]), /already/i);
  assert.throws(() => lockRound(round, []), /at least one/i);
  const locked = lockRound(round, [{ judge: 'J1', rankings: [alias] }]);
  assert.throws(() => lockRound(locked, [{ judge: 'J2', rankings: [alias] }]), /already locked/i);
});

test('non-ASCII names survive the seal round trip', () => {
  const input = roundInput({
    participants: [
      { id: 'x1', name: 'José Álvarez', school: 'Escuela', teamId: 't1' },
      { id: 'x2', name: '李小龙', school: '北京', teamId: 't2' },
    ],
  });
  const round = createBlindRound(input);
  const locked = lockRound(round, [{ judge: 'J1', rankings: round.cards.map(card => card.alias) }]);
  const revealed = unmaskRound(locked, input.secret);
  assert.deepEqual(revealed.participants.map(row => row.name).sort(), ['José Álvarez', '李小龙'].sort());
});

test('the seal is a required secret: short secrets are rejected', () => {
  assert.throws(() => createBlindRound(roundInput({ secret: 'short' })), /at least 8/i);
});

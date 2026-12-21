import assert from 'node:assert/strict';
import { test } from 'node:test';
import { encodeRoomQr, hydrateRoom, normalizeRoomQr, parseRoomQr } from '../src/lib/qr.ts';

const card = {
  v: 1 as const,
  code: 'AB12-CD',
  role: 'judge' as const,
  roundId: 'R3',
  motion: 'TH bans single-use plastics',
  timer: { formatId: 'bp', segmentIndex: 2, endsAt: 1_700_000_000_000 },
  aliases: ['Debater-A1', 'Debater-B2'],
};

test('a room card round-trips through the deep link', () => {
  const encoded = encodeRoomQr(card);
  assert.match(encoded, /^verdict:\/\/room\/AB12-CD\?d=/);
  assert.deepEqual(parseRoomQr(encoded), card);
});

test('the web arena link and the legacy deep link both join the room', () => {
  const web = `https://verdict-debate-lab.vercel.app/arena/${card.code}?d=${encodeURIComponent(JSON.stringify({ motion: card.motion, roundId: card.roundId }))}`;
  const parsed = parseRoomQr(web);
  assert.equal(parsed?.code, card.code);
  assert.equal(parsed?.motion, card.motion);
  assert.equal(parsed?.roundId, card.roundId);
  assert.equal(parseRoomQr('verdictsupport://arena/AB12-CD')?.code, card.code);
});

test('a bare code and a plain motion query are accepted', () => {
  assert.deepEqual(parseRoomQr('ab12-cd'), { v: 1, code: 'AB12-CD' });
  const withMotion = parseRoomQr('verdict://room/AB12-CD?motion=THW%20reform&round=R2&role=debater');
  assert.equal(withMotion?.motion, 'THW reform');
  assert.equal(withMotion?.roundId, 'R2');
  assert.equal(withMotion?.role, 'debater');
});

test('a corrupt data blob still yields the joinable code', () => {
  const parsed = parseRoomQr('verdict://room/AB12-CD?d=%7Bnot-json');
  assert.deepEqual(parsed, { v: 1, code: 'AB12-CD' });
});

test('untrusted payload fields are validated and clamped', () => {
  const normalized = normalizeRoomQr({ v: 1, code: 'x!y z', role: 'hacker', motion: 42, aliases: ['a', '', 7], timer: { endsAt: 'later', segmentIndex: -3 } });
  assert.equal(normalized?.code, 'XYZ');
  assert.equal(normalized?.role, undefined);
  assert.equal(normalized?.motion, '42');
  assert.deepEqual(normalized?.aliases, ['a', '7']);
  assert.deepEqual(normalized?.timer, { segmentIndex: 0 });
});

test('nothing joinable parses to null', () => {
  assert.equal(parseRoomQr(''), null);
  assert.equal(parseRoomQr('https://example.com/not-a-room'), null);
  assert.equal(parseRoomQr('{broken'), null);
});

test('hydration fills round and timer defaults for the join screen', () => {
  const hydrated = hydrateRoom(parseRoomQr(encodeRoomQr(card)), 'debater');
  assert.equal(hydrated.code, card.code);
  assert.equal(hydrated.role, 'judge');
  assert.equal(hydrated.roundId, 'R3');
  assert.equal(hydrated.motion, card.motion);
  assert.equal(hydrated.timer?.formatId, 'bp');
  const empty = hydrateRoom(null);
  assert.equal(empty.code, '');
  assert.equal(empty.role, 'judge');
});

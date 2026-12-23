# Live club rooms (real-time multiplayer)

A club round is one shared, versioned state object: seats, timer, POI queue,
flow cards and judge ballots. `src/lib/liveClub.ts` owns the pure reducer,
validation and both transports; `src/components/ClubRoom.tsx` is the UI at
`/club` and `/club/:code`.

## Room codes and roles

- Six characters from `A–Z` (no I/O) and `2–9` (no 0/1), generated with
  `crypto.getRandomValues` when available. Codes are normalised to upper case and
  rejected unless every character is in the alphabet.
- Roles: Proposition speaker, Opposition speaker, Chair judge, Wing judge,
  Spectator. Each maps to a bench side; judges are neutral.
- Format: British Parliamentary, World Schools, Public Forum or
  Lincoln-Douglas (`shared/debate-formats.js` supplies the speech line-up).

## Event model

`reduceClubEvent(state, event, actorId, nowMonoMs?)` is immutable and returns the same
object when an action is illegal. Events: `join`, `leave`, `role`, `motion`,
`format`, `phase`, `timer` (start/pause/reset/next/previous), `poi-offer`,
`poi-resolve`, `flow-add`, `flow-node-upsert`, `flow-edge-link`, `flow-status`,
`flow-remove`, `new-matter-flag`, `heartbeat`, `host-transfer`, `ballot`.

Guards worth knowing:

- Only the host, chair or wing can change motion/format/phase/timer or submit a ballot.
- A POI needs a seated actor, a live round, at most two pending offers and no
  duplicate pending offer from the same seat. With an anchored timer it must
  also fall outside protected time.
- Flow cards are capped at 200 and flow edges at 400; incoming snapshots are
  capped and validated by `sanitizeClubState` (room code, seats, statuses,
  score ranges, timer anchor, bounded host epoch).

## Host lease and epoch fencing

`hostEpoch` only grows, and only through a validated `host-transfer` event:
the claimant must be seated and non-spectator, Chair priority then the lowest
active seat, `nextEpoch === hostEpoch + 1`, and either the 6-second monotonic
lease expired or the host explicitly handed off / left. `lastHostHeartbeatMonoMs`
is local receipt time (`performance.now()`), never replicated - a snapshot resets
it. Heartbeats carry a Merkle-bucketed digest (`snapshotHeartbeat.ts`); a frame
from an older epoch is ignored, and a mutation stamped with an older epoch is
rejected with `stale-host` for host-owned state.

## Anchored timer and POI window

`ClubTimer.anchor` is optional: legacy rooms keep `startedAtMs`/`elapsedMs`,
while new rooms store `{ anchorServerMs, elapsedAtAnchorMs, running, speakerId,
maxSeconds }` from `club/timerSync.ts`. Every client maps its monotonic clock
onto server time (RTT-compensated samples from `/api/health?time=1`) and renders
the same second. `poiWindow`/`isPoiOpen` derive protected-time gating locally;
an accepted POI opens a bounded 15-second sub-timer.

## Speech-to-flow and private notes

`speechToFlow.ts` is the deterministic transcript kernel: claim/warrant/impact/
rebuttal/POI/weighing units, ordinal and lexical clash links, dropped and
conceded points. Units are upserted by content-addressed id through
`flow-node-upsert` and linked with `flow-edge-link`. An optional
`/api/flow/refine` AI pass may only reword existing ids; a timeout or provider
error returns the deterministic baseline.

Per-seat notes live in `debateMath/seatNotesSlice.ts` and browser storage only.
They are selected by the requesting seat, never enter shared room state or a
broadcast, and reach the flow only when the author clicks "Promote to shared
flow".

## Transports

| Condition | Transport | Sync scope |
| --- | --- | --- |
| Signed in + Supabase configured | `createSupabaseClubTransport` | Every device in the round, via one Realtime broadcast channel `club-room:<code>` |
| No session / no Supabase | `createLocalClubTransport` | Every tab in the same browser via `BroadcastChannel`, with a storage-event fallback |

Both transports carry the same `ClubMessage` envelope (`schema`, `roomCode`,
`kind: event|operation|snapshot|ack|heartbeat|sync-request`, `senderId`, `sentAtMs`).
A snapshot replaces local state only when its epoch, `revision` (or
`updatedAtMs` on a tie) is newer, so two tabs cannot rewrite each other backwards.

The subscription is closed in the React effect cleanup. Realtime still applies
the RLS policies from `202612220001_debate_live_suite.sql`, and that migration
already adds `debate_rounds`, `flow_nodes`, `poi_events`, `round_ballots`,
`prep_room_locks` and `speech_telemetry` to the `supabase_realtime` publication.
**No new migration is needed for this feature**, so there is no schema drift to
push.

## Persistence and the write-through queue

Every accepted state change goes through `saveClubRound` into
`ResilientStorage` (`verdict-club:room:<CODE>`). If the transport is not
connected, `dispatch` calls `queueClubEvent` instead; `drainClubEvents` replays
the queued events through the same `ResilientStorage` outbox when the channel
returns. Reconnect backoff is exponential with jitter, capped at 15 seconds.

## Causal ordering and idempotency

Every mutation is a `ClubOperation`: `{ opId, clientId, seq, lamport, event }`.
`applyClubOperation` rejects a packet before the reducer runs when:

- the `opId` is already in the bounded `seenOps` ledger (outbox replay),
- `seq` is not newer than that client's last sequence (out-of-order packet),
- the Lamport clock loses the per-key LWW race `(lamport, clientId)` (a
  reconnecting client cannot clobber a newer flow card, timer action or ballot),
- a POI transition tries to leave a terminal state
  (`OFFERED -> ACCEPTED | DECLINED -> COMPLETED`).

The outbox stores the whole operation, so draining it after a reconnect is
deduplicated rather than duplicating flow cards or double-counting POIs.

## Ballot privacy

- Judge drafts live only in `club_ballots` (Postgres RLS) and on the
  `club-room:<code>:panel` broadcast channel. Debaters and spectators never
  subscribe to that channel, so a wing draft physically never reaches their tab.
- Only the chair or host can put a ballot into shared room state (`ballot` /
  `ballot-release`). Released ballots are immutable and audited.
- `redactClubStateFor` strips any unreleased legacy ballot from non-panel views
  as defence in depth.

## Capacity, expiry and abuse limits

- Speakers/judges/spectators per format: BP 8/5/10, WSDC 6/5/10, PF 4/5/10,
  LD 2/5/10. Over-cap joins are rejected by both the reducer and a Postgres
  trigger.
- A room expires after four hours without activity; `loadClubRound` removes an
  expired room and `pruneExpiredRooms` sweeps local storage.
- Room creation (5/min) and join attempts (20/min) are token-bucketed in the
  browser, and the test-session endpoint is rate-limited server-side.

## Swiss tabulation

`shared/tabulation-engine.mjs` powers the in-room tab panel: Swiss
power-pairing (exact min-cost pairing for two-team formats, bracket grouping for
BP), strict tie-breakers (points, adjusted speaks, raw speaks, head-to-head,
margin, seed, team id), and fold-seeded break brackets. `ClubTabulation.tsx`
records ranks and speaker points per room and persists the tournament locally.

## UI spec (Figma MCP skipped: Starter quota exhausted)

- Header: brand, room code chip with copy, transport badge
  (`Supabase Realtime` / `Local room · same browser` / `Offline · queued locally`),
  presence count, Home.
- Landing: name + role, then two cards - host a room (motion, format) or join
  with a 6-character code.
- Lobby: seat editor, shared motion/format controls, participant chips, start.
- Live console: timer (clock, progress, POI window, start/pause/prev/next/reset),
  POI queue (offer/accept/decline/withdraw), live flow (add card, status, remove)
  and the judge ballot (deterministic RFD + the shared four-tab drawer).
- Responsive: two columns at ≥980 px, one column below; no fixed-width child, so
  390×844 has no horizontal overflow.

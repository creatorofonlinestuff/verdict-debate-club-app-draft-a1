import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BELL_CUES } from '../src/lib/chime.ts';
import type { BellKind } from '../src/lib/timer.ts';

const KINDS: BellKind[] = ['protected-end', 'one-minute', 'time', 'grace', 'poi-open', 'poi-closed'];

test('every bell threshold has a chime cue', () => {
  for (const kind of KINDS) {
    const cue = BELL_CUES[kind];
    assert.ok(cue, kind);
    assert.ok(cue.repeats >= 1, kind);
    assert.ok(cue.durationMs > 0, kind);
    assert.ok(cue.frequency > 0, kind);
    assert.ok(cue.label.length > 0, kind);
  }
});

test('POI open, POI close, one minute, time and grace are distinguishable', () => {
  const signatures = KINDS.map(kind => `${BELL_CUES[kind].repeats}:${BELL_CUES[kind].frequency}`);
  assert.equal(new Set(signatures).size, KINDS.length);
});

test('the end-of-time cue is the most insistent', () => {
  assert.ok(BELL_CUES.time.repeats >= BELL_CUES['one-minute'].repeats);
  assert.ok(BELL_CUES.time.repeats > BELL_CUES['poi-open'].repeats);
  assert.ok(BELL_CUES.grace.durationMs >= BELL_CUES['poi-closed'].durationMs);
});

import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  CHAMBER_STORAGE_KEY, CHAMBER_THEMES, chamberCssVars, chamberForRole, nextChamberRole,
  normalizeWipeOrigin, readChamberRole, roleLabel, wipeOriginFromPoint, writeChamberRole,
} from '../src/lib/chamber-theme.ts';

test('each role maps to its debate chamber and palette', () => {
  assert.equal(chamberForRole('student').id, 'constructive');
  assert.equal(chamberForRole('mentor').id, 'rebuttal');
  assert.equal(chamberForRole('club_admin').id, 'adjudication');
  assert.equal(chamberForRole('student').color, '#18392B');
  assert.equal(chamberForRole('mentor').color, '#111315');
  assert.equal(chamberForRole('club_admin').color, '#5C1D24');
});

test('chamber badges name the phase and role', () => {
  assert.equal(chamberForRole('student').badge, 'CONSTRUCTIVE · STUDENT');
  assert.equal(chamberForRole('mentor').badge, 'REBUTTAL · MENTOR');
  assert.equal(chamberForRole('club_admin').badge, 'ADJUDICATION · ORGANISER');
  assert.equal(roleLabel('club_admin'), 'Club organiser');
});

test('an unknown role falls back to the student chamber', () => {
  assert.equal(chamberForRole(null).role, 'student');
  assert.equal(chamberForRole('judge').role, 'student');
  assert.equal(CHAMBER_THEMES.student.phase, 'Constructive proposition');
});

test('the automatic cadence cycles through every chamber', () => {
  assert.equal(nextChamberRole('student'), 'mentor');
  assert.equal(nextChamberRole('mentor'), 'club_admin');
  assert.equal(nextChamberRole('club_admin'), 'student');
  assert.equal(nextChamberRole('unknown'), 'mentor');
});

test('wipe origins clamp to the panel and round predictably', () => {
  assert.deepEqual(normalizeWipeOrigin(12.345, 98.765), { x: 12.35, y: 98.77 });
  assert.deepEqual(normalizeWipeOrigin(-20, 140), { x: 0, y: 100 });
});

test('wipe origins fall back calmly when values are missing', () => {
  assert.deepEqual(normalizeWipeOrigin(undefined, Number.NaN), { x: 50, y: 38 });
  assert.deepEqual(normalizeWipeOrigin('no', {}), { x: 50, y: 38 });
});

test('pointer coordinates become a panel-relative origin', () => {
  assert.deepEqual(wipeOriginFromPoint({ x: 360, y: 180 }, { width: 1440, height: 900 }), { x: 25, y: 20 });
  assert.deepEqual(wipeOriginFromPoint({ x: -10, y: 2000 }, { width: 390, height: 844 }), { x: 0, y: 100 });
  // The editorial panel starts at the viewport origin but is narrower than it:
  // a click on the sign-in card still lands inside the panel's coordinate space.
  assert.deepEqual(wipeOriginFromPoint({ x: 600, y: 450 }, { width: 720, height: 900, left: 0, top: 0 }), { x: 83.33, y: 50 });
  assert.deepEqual(wipeOriginFromPoint({ x: 300, y: 200 }, { width: 600, height: 400, left: 100, top: 100 }), { x: 33.33, y: 25 });
});

test('a degenerate viewport never produces an invalid origin', () => {
  assert.deepEqual(wipeOriginFromPoint({ x: 10, y: 10 }, { width: 0, height: 0 }), { x: 50, y: 38 });
  assert.deepEqual(wipeOriginFromPoint({ x: 10, y: 10 }, { width: 'wide', height: 900 }), { x: 50, y: 38 });
});

test('theme variables expose the chamber palette and nothing secret', () => {
  const vars = chamberCssVars(chamberForRole('mentor'));
  assert.deepEqual(Object.keys(vars).sort(), ['--chamber-accent', '--chamber-color', '--chamber-ink']);
  assert.equal(vars['--chamber-color'], '#111315');
  assert.doesNotMatch(JSON.stringify(vars), /key|secret|token/i);
});

test('role storage round-trips and tolerates blocked storage', () => {
  const values = new Map<string, string>();
  const storage = {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value); },
  };
  writeChamberRole(storage, 'mentor');
  assert.equal(values.get(CHAMBER_STORAGE_KEY), 'mentor');
  assert.equal(readChamberRole(storage), 'mentor');
  values.set(CHAMBER_STORAGE_KEY, 'not-a-role');
  assert.equal(readChamberRole(storage), 'student');
  assert.equal(readChamberRole({ getItem: () => { throw new Error('blocked'); } }), 'student');
});

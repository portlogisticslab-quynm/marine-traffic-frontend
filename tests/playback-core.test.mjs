// Unit tests for js/playback-core.js. Run: node --test tests/
import assert from 'node:assert/strict';
import test from 'node:test';

import {
  arrowLengthPx,
  bisectRight,
  firstDataTime,
  formatAge,
  lerpAngle,
  localDate,
  localIso,
  stateAt,
  trailRange,
  typeGroup,
} from '../js/playback-core.js';

const vessel = {
  t: Float64Array.from([0, 10, 20, 1000]),
  lat: Float64Array.from([10.0, 10.001, 10.002, 10.01]),
  lon: Float64Array.from([107.0, 107.0, 107.0, 107.0]),
  sog: [10, 12, null, 0],
  cog: [0, 0, 0, null],
  hdg: [350, 10, 511, null],
};

test('bisectRight finds the last index <= x', () => {
  const a = [1, 2, 2, 5];
  assert.equal(bisectRight(a, 0), -1);
  assert.equal(bisectRight(a, 2), 2);
  assert.equal(bisectRight(a, 4.9), 2);
  assert.equal(bisectRight(a, 9), 3);
});

test('lerpAngle takes the short way round north', () => {
  assert.equal(lerpAngle(350, 10, 0.5), 0);
  assert.equal(lerpAngle(10, 350, 0.25), 5);
  assert.equal(lerpAngle(90, 270, 0), 90);
});

test('stateAt interpolates position, speed and heading', () => {
  const s = stateAt(vessel, 5);
  assert.ok(Math.abs(s.lat - 10.0005) < 1e-9);
  assert.equal(s.sog, 11);
  assert.equal(s.course, 0); // 350 -> 10 halfway
  assert.equal(s.age, 5);
  // heading 511 (not available) falls back to COG
  assert.equal(stateAt(vessel, 20).course, 0);
});

test('stateAt does not interpolate across long gaps and hides stale vessels', () => {
  const held = stateAt(vessel, 100); // gap 20 -> 1000 s is longer than 600 s
  assert.equal(held.lat, 10.002);
  assert.equal(stateAt(vessel, 20 + 181), null);
  assert.equal(stateAt(vessel, -1), null);
});

test('trailRange covers the last 10 minutes', () => {
  assert.deepEqual(trailRange(vessel, 15, 600), [0, 1]);
  assert.deepEqual(trailRange(vessel, 1500, 600), [3, 3]);
});

test('ship type colours', () => {
  assert.equal(typeGroup(70).key, 'cargo');
  assert.equal(typeGroup(84).key, 'tanker');
  assert.equal(typeGroup(52).key, 'tug');
  assert.equal(typeGroup(null).key, 'other');
  assert.equal(typeGroup(99).key, 'other');
});

test('arrow length is true scale when zoomed in, symbolic when zoomed out', () => {
  // zoom 17 at 10.5 N: about 1.17 m/px, so a 300 m ship is about 256 px
  assert.ok(Math.abs(arrowLengthPx(300, 10.5, 17) - 256) < 3);
  assert.ok(arrowLengthPx(300, 10.5, 10) > arrowLengthPx(100, 10.5, 10));
  assert.ok(arrowLengthPx(null, 10.5, 10) >= 12);
});

test('local Vietnam time conversions', () => {
  assert.equal(localIso('2026-12-14', 0), '2026-12-13T17:00:00Z');
  assert.equal(localIso('2026-12-14', 24), '2026-12-14T17:00:00Z');
  assert.equal(localDate(Date.parse('2026-12-14T17:30:00Z') / 1000), '2026-12-15');
  assert.equal(localDate(new Date('2026-12-14T16:59:00Z')), '2026-12-14');
});

test('formatAge', () => {
  assert.equal(formatAge(45), '45 s');
  assert.equal(formatAge(600), '10 phút');
  assert.equal(formatAge(7560), '2,1 giờ');
});

test('firstDataTime: playhead jumps to the earliest report inside the window', () => {
  const a = { t: Float64Array.from([100, 200, 300]) };
  const b = { t: Float64Array.from([250, 400]) };
  assert.equal(firstDataTime([a, b], 0, 1000), 100);
  assert.equal(firstDataTime([a, b], 150, 1000), 200);
  assert.equal(firstDataTime([a, b], 200, 1000), 200); // report exactly at start
  assert.equal(firstDataTime([a, b], 500, 1000), 500); // nothing inside: keep start
  assert.equal(firstDataTime([], 0, 1000), 0);
});

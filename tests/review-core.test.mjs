import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  chartMaxY,
  chartModel,
  encounterQuery,
  formatMeters,
  formatSeconds,
  labelForHotkey,
  labelName,
  levelRank,
  nextIndex,
  playbackWindow,
  predicted,
  sampleIndex,
} from '../js/review-core.js';

const samples = {
  t: [1000, 1010, 1020, 1030],
  dist_m: [900, 600, 300, 120],
  std_dcpa_m: [50, 40, 30, 20],
  std_tcpa_s: [90, 80, -5, null],
  route_dmeet_m: [150, 140, 130, 120],
  route_tmeet_s: [100, 2000, 70, 60],
};

test('encounter query spans local days in UTC', () => {
  const q = encounterQuery({ date: '2026-12-14', days: 2, level: 'medium', unlabelled: true });
  assert.equal(q.start, '2026-12-13T17:00:00Z');
  assert.equal(q.end, '2026-12-15T17:00:00Z');
  assert.equal(q.level, 'medium');
  assert.equal(q.labelled, 'false');
  assert.equal(q.type, undefined);
  // Month rollover.
  assert.equal(encounterQuery({ date: '2026-12-31' }).end, '2026-12-31T17:00:00Z');
});

test('sampleIndex clamps and bisects', () => {
  assert.equal(sampleIndex(samples, 0), 0);
  assert.equal(sampleIndex(samples, 1015), 1);
  assert.equal(sampleIndex(samples, 5000), 3);
  assert.equal(sampleIndex({ t: [] }, 5), -1);
});

test('predictions only inside (0, horizon]', () => {
  assert.equal(predicted(samples, 'std_dcpa_m', 'std_tcpa_s', 0), 50);
  assert.equal(predicted(samples, 'std_dcpa_m', 'std_tcpa_s', 2), null); // TCPA < 0
  assert.equal(predicted(samples, 'std_dcpa_m', 'std_tcpa_s', 3), null); // no TCPA
  assert.equal(predicted(samples, 'route_dmeet_m', 'route_tmeet_s', 1), null); // beyond horizon
  assert.equal(predicted(samples, 'dist_m', undefined, 2), 300);
});

test('chart paths break where a method makes no prediction', () => {
  const m = chartModel(samples, { width: 640, height: 190, maxY: 1000 });
  assert.equal((m.paths.dist_m.match(/M/g) || []).length, 1);
  assert.equal((m.paths.dist_m.match(/L/g) || []).length, 3);
  assert.equal((m.paths.std_dcpa_m.match(/M/g) || []).length, 1); // samples 0-1 only
  assert.equal((m.paths.route_dmeet_m.match(/M/g) || []).length, 2); // gap at sample 1
  assert.ok(m.x(1000) < m.x(1030));
  assert.ok(m.y(0) > m.y(500)); // SVG y grows downwards
  assert.equal(m.y(5000), m.y(1000)); // clipped
  assert.deepEqual(
    m.ticks.map((t) => t.v),
    [0, 200, 400, 600, 800, 1000],
  );
});

test('chart ceiling follows the minimum distance', () => {
  assert.equal(chartMaxY(samples), 500);
  assert.equal(chartMaxY({ dist_m: [900, 450] }), 2000);
  assert.equal(chartMaxY({ dist_m: [900, 250] }), 1000);
});

test('formatting', () => {
  assert.equal(formatMeters(85.4), '85 m');
  assert.equal(formatMeters(1234), '1,2 km');
  assert.equal(formatMeters(null), '–');
  assert.equal(formatSeconds(45), '45 s');
  assert.equal(formatSeconds(390), '6,5 phút');
  assert.equal(labelName('dangerous'), 'Nguy hiểm');
  assert.equal(labelForHotkey('2'), 'attention');
  assert.equal(labelForHotkey('x'), null);
  assert.equal(levelRank('high'), 3);
  assert.equal(levelRank('bogus'), 0);
});

test('nextIndex wraps and skips labelled items', () => {
  const items = [{ label: 'safe' }, {}, { label: 'safe' }, {}];
  assert.equal(nextIndex(items, 1, (x) => !x.label), 3);
  assert.equal(nextIndex(items, 3, (x) => !x.label), 1);
  assert.equal(nextIndex([{ label: 'x' }], 0, (x) => !x.label), -1);
});

test('playback window pads the encounter', () => {
  const [a, b] = playbackWindow({
    t_start: '2026-12-14T01:00:00+00:00',
    t_end: '2026-12-14T01:10:00Z',
  });
  assert.equal(b - a, 600 + 240);
});

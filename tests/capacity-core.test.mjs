import assert from 'node:assert/strict';
import test from 'node:test';

import {
  baseId,
  errorBars,
  fmtCi,
  frontierSeries,
  progressText,
  scenarioGroups,
  validationRows,
} from '../js/capacity-core.js';

test('confidence interval formatting', () => {
  assert.equal(fmtCi(null), '–');
  assert.equal(fmtCi({ mean: 2.5, ci_low: 1.25, ci_high: 3.75 }, 2), '2,50 [1,25; 3,75]');
  assert.equal(fmtCi({ mean: 1, ci_low: null }, 1), '1,0');
});

test('asymmetric error bars from CI', () => {
  const e = errorBars([{ mean: 10, ci_low: 8, ci_high: 13 }, null]);
  assert.deepEqual(e.array, [3, 0]);
  assert.deepEqual(e.arrayminus, [2, 0]);
});

test('scenario groups keep file order and skip unknown ids', () => {
  const g = scenarioGroups({
    groups: { S1: ['S1'], S2: ['S2a', 'S2b', 'S2x'] },
    scenarios: [
      { id: 'S2b', name: 'b' },
      { id: 'S1', name: 'base', latest_run_id: 'r1' },
      { id: 'S2a', name: 'a' },
    ],
  });
  assert.deepEqual(g.map((x) => x.group), ['S1', 'S2']);
  assert.deepEqual(g[1].items.map((x) => x.id), ['S2a', 'S2b']);
  assert.equal(g[0].items[0].latest, 'r1');
});

test('frontier series: Pareto line sorted by throughput, sweep points keep their base', () => {
  const fr = {
    metric: 'per_day',
    frontier: ['b', 'a'],
    points: [
      { run_id: 'a', scenario: 'S1', throughput: 10, per_day: 1, per_day_ci: [0.8, 1.2] },
      { run_id: 'b', scenario: 'S1@x1.4', throughput: 14, per_day: 2, per_day_ci: [1.5, 2.5] },
      { run_id: 'c', scenario: 'S6', throughput: 9, per_day: 1.5, per_day_ci: [1, 2] },
    ],
  };
  const s = frontierSeries(fr);
  assert.deepEqual(s.line.x, [10, 14]);
  assert.deepEqual(s.line.text, ['S1', 'S1@x1.4']);
  assert.equal(s.points[1].base, 'S1');
  assert.equal(s.points[2].onFrontier, false);
  assert.equal(s.points[0].hi, 1.2);
  assert.equal(baseId('S4a@x2'), 'S4a');
});

test('progress text', () => {
  assert.equal(progressText({ status: 'running', progress: [3, 30] }), 'Đang chạy: lần lặp 3/30');
  assert.equal(progressText({ status: 'running' }), 'Đang chạy…');
  assert.equal(progressText({ status: 'completed' }), 'Hoàn thành');
  assert.match(progressText({ status: 'failed', error: 'x' }), /Lỗi: x/);
});

test('validation rows', () => {
  const r = validationRows({ rows: [{ metric: 'wait_p50_h', simulated: 1, observed: 1.1, error_pct: -9, ok: true, extra: 1 }] });
  assert.deepEqual(Object.keys(r[0]), ['metric', 'simulated', 'observed', 'error_pct', 'ok']);
  assert.deepEqual(validationRows(undefined), []);
});

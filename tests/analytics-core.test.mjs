import assert from 'node:assert/strict';
import test from 'node:test';

import {
  ENTRY_GATE,
  SERIES_COLORS,
  ageText,
  colorFor,
  dailySeries,
  headwayBars,
  hourProfile,
  kpis,
  localLabel,
  localWindow,
  occupancySeries,
  plotlyLocal,
  sizeMix,
  toCsv,
} from '../js/analytics-core.js';

test('local window is UTC+7 midnight to midnight', () => {
  const w = localWindow('2026-11-01', 30);
  assert.equal(w.start, '2026-10-31T17:00:00.000Z');
  assert.equal(w.end, '2026-11-30T17:00:00.000Z');
  assert.equal(localLabel(w.start), '2026-11-01 00:00');
  assert.equal(plotlyLocal('2026-11-01T01:30:00Z'), '2026-11-01T08:30:00');
});

test('colour follows the entity, not its rank', () => {
  const keys = ['S1', 'S2', 'S3', 'S4'];
  assert.equal(colorFor('S3', keys), SERIES_COLORS[2]);
  assert.equal(colorFor('S3', keys), colorFor('S3', keys.slice()));
  assert.equal(ENTRY_GATE.S3, 'G2');
});

test('csv quoting', () => {
  const csv = toCsv([{ a: 1, b: 'x,y' }, { a: null, b: 'say "hi"' }]);
  assert.equal(csv, 'a,b\n1,"x,y"\n,"say ""hi"""');
  assert.equal(toCsv([]), '');
});

test('volume helpers', () => {
  const vol = {
    hour_of_day: { S1: [{ hour: 3, mean_transits: 1.5 }] },
    series: { S1: [{ period_start: '2026-10-31T17:00:00Z', n_transits: 27 }] },
    totals: { S1: 54, S3: 30 },
  };
  const h = hourProfile(vol, 'S1');
  assert.equal(h.length, 24);
  assert.equal(h[3], 1.5);
  assert.deepEqual(dailySeries(vol, 'S1'), { x: ['2026-11-01'], y: [27] });
  const mix = sizeMix(
    [
      { segment: 'S2', size_class: 'large', n: 4 },
      { segment: 'S1', size_class: 'small', n: 2 },
    ],
    ['small', 'large'],
  );
  assert.deepEqual(mix.segments, ['S1', 'S2']);
  assert.deepEqual(mix.counts.large, [0, 4]);
  const k = kpis(vol, { all: { n: 3, p50_h: 2, p95_h: 9 } },
    { summary: [{ segment: 'S3', mean_uic406_pct: 25, max_uic406_pct: 40 },
                { segment: 'S4', mean_uic406_pct: 5, max_uic406_pct: 9 }] }, 2);
  assert.equal(k.busiestSegment, 'S1');
  assert.equal(k.busiestPerDay, 27);
  assert.equal(k.worstBlock, 'S3');
});

test('headway and occupancy series', () => {
  const hw = { items: [{ gate: 'G2', direction: 'inbound', histogram: [
    { from: 0, to: 5, count: 1 }, { from: 5, to: null, count: 2 }] }] };
  const b = headwayBars(hw, 'G2', 'inbound');
  assert.deepEqual(b.labels, ['0–5', '≥5']);
  assert.deepEqual(b.counts, [1, 2]);
  assert.equal(headwayBars(hw, 'G2', 'outbound'), null);
  const occ = occupancySeries({ items: [{ segment: 'S3', date: '2026-11-01',
    uic406_occupancy_pct: 30, observed_occupancy_ratio: 0.2345, n_blocking: 12 }] });
  assert.deepEqual(occ.S3, { x: ['2026-11-01'], y: [30], observed: [23.5], n: [12] });
  assert.equal(ageText(90), '2 phút');
  assert.equal(ageText(3 * 86400), '3 ngày');
});

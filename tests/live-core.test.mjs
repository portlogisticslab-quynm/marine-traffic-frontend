// Unit tests for js/live-core.js. Run: node --test tests/
import assert from 'node:assert/strict';
import test from 'node:test';

import {
  LiveStore,
  ageStyle,
  alertMatches,
  backoffS,
  bboxParam,
  compareAlerts,
  drawCourse,
  formatMeet,
  pointInGeometry,
  segmentOf,
  stationText,
  vesselMatches,
} from '../js/live-core.js';

const iso = (s) => new Date(s * 1000).toISOString();

test('ageStyle fades, greys after 3 min, hides or crosses after 10 min', () => {
  assert.equal(ageStyle(0).alpha, 1);
  assert.equal(ageStyle(90).state, 'fresh');
  assert.ok(ageStyle(90).alpha < 1 && ageStyle(90).alpha > 0.5);
  assert.deepEqual(
    [ageStyle(200).state, ageStyle(200).grey, ageStyle(200).visible],
    ['stale', true, true],
  );
  assert.equal(ageStyle(700).visible, false);
  const crossed = ageStyle(700, 180, 600, true);
  assert.ok(crossed.visible && crossed.crossed);
});

test('drawCourse prefers heading, then COG; 511/360 mean unavailable', () => {
  assert.equal(drawCourse({ heading_deg: 10, cog_deg: 20 }), 10);
  assert.equal(drawCourse({ heading_deg: 511, cog_deg: 20 }), 20);
  assert.equal(drawCourse({ heading_deg: null, cog_deg: 360 }), null);
});

test('formatMeet', () => {
  assert.equal(formatMeet(45.4, 200), 'D_meet 45 m · t_meet 3:20');
  assert.equal(formatMeet(null, -5), 'D_meet – · t_meet -0:05');
});

test('point in polygon and segment lookup', () => {
  const sq = { type: 'Polygon', coordinates: [[[0, 0], [2, 0], [2, 2], [0, 2], [0, 0]], [[0.5, 0.5], [1, 0.5], [1, 1], [0.5, 1], [0.5, 0.5]]] };
  assert.ok(pointInGeometry(1.5, 1.5, sq));
  assert.ok(!pointInGeometry(0.7, 0.7, sq)); // in the hole
  assert.ok(!pointInGeometry(3, 1, sq));
  const segs = [{ code: 'S1', geometry: sq }, { code: 'S2', geometry: { type: 'MultiPolygon', coordinates: [[[[5, 5], [6, 5], [6, 6], [5, 5]]]] } }];
  assert.equal(segmentOf(1.5, 1.5, segs), 'S1');
  assert.equal(segmentOf(5.8, 5.2, segs), 'S2');
  assert.equal(segmentOf(9, 9, segs), null);
});

test('vessel filter: type, length, segment', () => {
  const cargo = { ship_type: 70, length_m: 200 };
  const unknown = { ship_type: null, length_m: null };
  const all = { types: new Set(), minLength: null, maxLength: null, segment: '' };
  assert.ok(vesselMatches(cargo, all, null));
  assert.ok(vesselMatches(unknown, all, null));
  assert.ok(!vesselMatches(cargo, { ...all, types: new Set(['tanker']) }, null));
  assert.ok(vesselMatches(cargo, { ...all, types: new Set(['cargo']) }, null));
  assert.ok(!vesselMatches(cargo, { ...all, minLength: 250 }, null));
  assert.ok(!vesselMatches(unknown, { ...all, minLength: 10 }, null));
  assert.ok(vesselMatches(cargo, { ...all, maxLength: 250 }, 'S2'));
  assert.ok(!vesselMatches(cargo, { ...all, segment: 'S3' }, 'S2'));
});

test('alert filter and ordering', () => {
  const a = { status: 'open', level: 'high', t_meet_s: 100, segment: 'S1' };
  const b = { status: 'open', level: 'medium', t_meet_s: 50, segment: 'S2' };
  const c = { status: 'closed', level: 'high', t_meet_s: 10, segment: 'S1' };
  const d = { status: 'open', level: 'high', t_meet_s: 20, segment: 'S1' };
  assert.deepEqual([b, c, a, d].sort(compareAlerts), [d, a, b, c]);
  assert.ok(alertMatches(a, { minLevel: 'high' }));
  assert.ok(!alertMatches(b, { minLevel: 'high' }));
  assert.ok(!alertMatches(a, { segment: 'S2' }));
});

test('store: newer positions win, deltas are idempotent, gaps are detected', () => {
  const s = new LiveStore();
  s.resetSeq();
  assert.equal(s.apply({ type: 'hello', seq: 1 }).gap, false);
  s.apply({ type: 'delta', seq: 2, vessels: [{ vessel_id: 1, pos_time: iso(100), lon: 1 }], alerts: [] });
  // Older position (e.g. a REST snapshot taken earlier) does not overwrite.
  assert.equal(s.upsertVessel({ vessel_id: 1, pos_time: iso(90), lon: 0 }), false);
  assert.equal(s.vessels.get(1).lon, 1);
  const r = s.apply({ type: 'delta', seq: 3, vessels: [{ vessel_id: 1, pos_time: iso(110), lon: 2 }], alerts: [{ alert_id: 9, seq: 50, status: 'open' }] });
  assert.deepEqual(r, { gap: false, changed: true });
  assert.equal(s.vessels.get(1).lon, 2);
  assert.equal(s.upsertAlert({ alert_id: 9, seq: 40, status: 'closed' }), false);
  assert.equal(s.apply({ type: 'delta', seq: 5, vessels: [], alerts: [] }).gap, true);
  s.apply({ type: 'snapshot', seq: 6, vessels: [{ vessel_id: 3, pos_time: iso(5) }] });
  assert.deepEqual([...s.vessels.keys()], [3]);
});

test('store: server clock offset, ages and pruning', () => {
  const s = new LiveStore({ keepClosedS: 60 });
  s.observeServerTime(iso(1000), 990); // server is 10 s ahead of the browser
  assert.equal(s.serverNow(995), 1005);
  s.replaceVessels([{ vessel_id: 1, pos_time: iso(900) }, { vessel_id: 2, pos_time: iso(100) }]);
  assert.equal(s.ageOf(s.vessels.get(1), 1000), 100);
  s.replaceAlerts([{ alert_id: 1, status: 'closed', closed_at: iso(800) }, { alert_id: 2, status: 'open' }]);
  s.prune(600, 1000);
  assert.deepEqual([...s.vessels.keys()], [1]);
  assert.deepEqual([...s.alerts.keys()], [2]);
});

test('backoff, bbox and station text', () => {
  assert.equal(backoffS(0, () => 0.5), 1);
  assert.equal(backoffS(3, () => 0.5), 8);
  assert.equal(backoffS(10, () => 0.5), 30);
  assert.equal(bboxParam(10.4, 106.9, 10.7, 107.1, 0), '106.9,10.4,107.1,10.7');
  assert.equal(stationText({ state: 'live', messages_per_min: 118.4, data_age_s: 2 }), 'Trạm thu: 118 bản tin/phút · bản tin cuối 2 s trước');
  assert.equal(stationText({ state: 'no_data' }), 'Trạm thu: chưa có dữ liệu');
});

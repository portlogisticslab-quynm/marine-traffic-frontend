// Pure helpers for the live map (no DOM, no Leaflet) so they can be unit-tested with node --test.

import { LEGEND, typeGroup } from './playback-core.js';

export const LEVELS = ['none', 'low', 'medium', 'high'];
export const LEVEL_RANK = Object.fromEntries(LEVELS.map((l, i) => [l, i]));
export const LEVEL_COLOR = { none: '#7f7f7f', low: '#e6b800', medium: '#f28c28', high: '#d62728' };
export const LEVEL_LABEL = { none: 'Không', low: 'Thấp', medium: 'Trung bình', high: 'Cao' };
export const STALE_COLOR = '#9e9e9e';
export const TYPE_LEGEND = LEGEND;
export { typeGroup };

/** Epoch seconds of an ISO time string (null-safe). */
export function epoch(iso) {
  if (!iso) return null;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms / 1000 : null;
}

/**
 * Display state from the data age: fresh vessels fade from opacity 1 to 0.5 over
 * ``staleAfter`` seconds, then turn grey ("stale"); beyond ``hideAfter`` they are hidden, or
 * crossed out when the user asks to see old vessels.
 */
export function ageStyle(ageS, staleAfter = 180, hideAfter = 600, showOld = false) {
  const age = Math.max(0, ageS ?? Infinity);
  if (age > hideAfter) {
    return showOld
      ? { state: 'old', visible: true, alpha: 0.35, grey: true, crossed: true }
      : { state: 'old', visible: false, alpha: 0, grey: true, crossed: false };
  }
  if (age > staleAfter) return { state: 'stale', visible: true, alpha: 0.5, grey: true, crossed: false };
  return { state: 'fresh', visible: true, alpha: 1 - 0.5 * (age / staleAfter), grey: false, crossed: false };
}

/** Course for drawing: true heading, else COG, else null. */
export function drawCourse(v) {
  if (v.heading_deg != null && v.heading_deg < 360) return v.heading_deg;
  if (v.cog_deg != null && v.cog_deg < 360) return v.cog_deg;
  return null;
}

/** "D_meet 45 m · t_meet 3:20" (t_meet in m:ss; negative = already passed). */
export function formatMeet(dMeet, tMeet) {
  const d = dMeet == null ? '–' : `${Math.round(dMeet)} m`;
  let t = '–';
  if (tMeet != null && Number.isFinite(tMeet)) {
    const s = Math.round(tMeet);
    const sign = s < 0 ? '-' : '';
    const a = Math.abs(s);
    t = `${sign}${Math.floor(a / 60)}:${String(a % 60).padStart(2, '0')}`;
  }
  return `D_meet ${d} · t_meet ${t}`;
}

/** Rough distance in metres between two lat/lon points (equirectangular, fine below 50 km). */
export function distanceM(lat1, lon1, lat2, lon2) {
  const r = Math.PI / 180;
  const x = (lon2 - lon1) * r * Math.cos(((lat1 + lat2) / 2) * r);
  const y = (lat2 - lat1) * r;
  return Math.hypot(x, y) * 6371008.8;
}

/** Point-in-polygon for a GeoJSON Polygon or MultiPolygon geometry ([lon, lat]). */
export function pointInGeometry(lon, lat, geom) {
  if (!geom) return false;
  const polys = geom.type === 'Polygon' ? [geom.coordinates] : geom.type === 'MultiPolygon' ? geom.coordinates : [];
  return polys.some((rings) => {
    if (!ringContains(rings[0], lon, lat)) return false;
    return !rings.slice(1).some((hole) => ringContains(hole, lon, lat));
  });
}

function ringContains(ring, x, y) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/** Segment code of a point, from [{code, geometry}] corridors; null outside. */
export function segmentOf(lon, lat, segments) {
  for (const s of segments) if (pointInGeometry(lon, lat, s.geometry)) return s.code;
  return null;
}

/**
 * Filter predicate for vessels. ``f``: {types: Set of type keys (empty = all), minLength,
 * maxLength (null = no limit; vessels of unknown length pass only without a length filter),
 * segment (code or '' for all)}. ``segmentCode`` is the vessel's segment (precomputed).
 */
export function vesselMatches(v, f, segmentCode) {
  if (f.types && f.types.size && !f.types.has(typeGroup(v.ship_type).key)) return false;
  const hasLen = f.minLength != null || f.maxLength != null;
  if (hasLen) {
    if (v.length_m == null) return false;
    if (f.minLength != null && v.length_m < f.minLength) return false;
    if (f.maxLength != null && v.length_m > f.maxLength) return false;
  }
  if (f.segment && segmentCode !== f.segment) return false;
  return true;
}

/** Alert filter: minimum current level and segment. */
export function alertMatches(a, f) {
  if (f.minLevel && LEVEL_RANK[a.level] < LEVEL_RANK[f.minLevel] && LEVEL_RANK[a.max_level ?? a.level] < LEVEL_RANK[f.minLevel]) return false;
  if (f.segment && a.segment && a.segment !== f.segment) return false;
  return true;
}

/** Sort: open first, then current level (high first), then soonest meeting. */
export function compareAlerts(a, b) {
  if (a.status !== b.status) return a.status === 'open' ? -1 : 1;
  const l = LEVEL_RANK[b.level] - LEVEL_RANK[a.level];
  if (l) return l;
  const ta = a.t_meet_s ?? Infinity;
  const tb = b.t_meet_s ?? Infinity;
  return ta - tb;
}

/**
 * Client-side live state: vessels and alerts merged idempotently from REST snapshots and
 * WebSocket deltas, per-connection message sequence check, and server clock offset.
 */
export class LiveStore {
  constructor({ keepClosedS = 600 } = {}) {
    this.vessels = new Map(); // vessel_id -> vessel
    this.alerts = new Map(); // alert_id -> alert
    this.keepClosedS = keepClosedS;
    this.lastSeq = 0;
    this.offsetS = 0; // server time - local time
  }

  /** Track server time to compute data ages with the server's clock. */
  observeServerTime(iso, localNowS = Date.now() / 1000) {
    const t = epoch(iso);
    if (t != null) this.offsetS = t - localNowS;
  }

  serverNow(localNowS = Date.now() / 1000) {
    return localNowS + this.offsetS;
  }

  /** New connection: the next message must have seq 1. */
  resetSeq() {
    this.lastSeq = 0;
  }

  /** True when ``seq`` follows the previous one; false means a gap (resync needed). */
  acceptSeq(seq) {
    const ok = seq === this.lastSeq + 1;
    this.lastSeq = seq;
    return ok;
  }

  /** Replace or add a vessel when its position is newer. Returns true if stored. */
  upsertVessel(v) {
    const cur = this.vessels.get(v.vessel_id);
    if (cur && epoch(cur.pos_time) >= epoch(v.pos_time)) return false;
    this.vessels.set(v.vessel_id, v);
    return true;
  }

  /** Full vessel list (REST resync or delayed snapshot). */
  replaceVessels(list) {
    this.vessels = new Map(list.map((v) => [v.vessel_id, v]));
  }

  /** Replace or add an alert when its change sequence is higher. */
  upsertAlert(a) {
    const cur = this.alerts.get(a.alert_id);
    if (cur && cur.seq != null && a.seq != null && cur.seq >= a.seq) return false;
    this.alerts.set(a.alert_id, a);
    return true;
  }

  replaceAlerts(list) {
    this.alerts = new Map(list.map((a) => [a.alert_id, a]));
  }

  /** Apply a WebSocket message. Returns {gap, changed}. */
  apply(msg) {
    const gap = msg.seq != null && !this.acceptSeq(msg.seq);
    if (msg.server_time) this.observeServerTime(msg.server_time);
    let changed = false;
    if (msg.type === 'delta') {
      for (const v of msg.vessels || []) changed = this.upsertVessel(v) || changed;
      for (const a of msg.alerts || []) changed = this.upsertAlert(a) || changed;
    } else if (msg.type === 'snapshot') {
      this.replaceVessels(msg.vessels || []);
      changed = true;
    }
    return { gap, changed };
  }

  /** Drop vessels not seen for ``maxAgeS`` and alerts closed more than keepClosedS ago. */
  prune(maxAgeS, nowS = this.serverNow()) {
    for (const [id, v] of this.vessels) if (nowS - epoch(v.pos_time) > maxAgeS) this.vessels.delete(id);
    for (const [id, a] of this.alerts) {
      if (a.status === 'closed' && nowS - epoch(a.closed_at) > this.keepClosedS) this.alerts.delete(id);
    }
  }

  ageOf(v, nowS = this.serverNow()) {
    return nowS - epoch(v.pos_time);
  }
}

/** Reconnect delay (s): 1, 2, 4 ... capped at 30, with +/-20 % jitter. */
export function backoffS(attempt, rand = Math.random) {
  const base = Math.min(30, 2 ** Math.max(0, attempt));
  return base * (0.8 + 0.4 * rand());
}

/** Current Leaflet-style bounds [[s, w], [n, e]] -> bbox string for the API. */
export function bboxParam(south, west, north, east, padDeg = 0.02) {
  const r = (x) => Math.round(x * 1e5) / 1e5;
  return [r(west - padDeg), r(south - padDeg), r(east + padDeg), r(north + padDeg)].join(',');
}

/** Station status line, e.g. "Trạm thu: 118 bản tin/phút · 2 s trước". */
export function stationText(st) {
  if (!st) return 'Trạm thu: –';
  if (st.state === 'no_data') return 'Trạm thu: chưa có dữ liệu';
  const age = st.data_age_s == null ? '–' : st.data_age_s < 90 ? `${Math.round(st.data_age_s)} s` : `${Math.round(st.data_age_s / 60)} phút`;
  const rate = st.messages_per_min == null ? '–' : Math.round(st.messages_per_min);
  return `Trạm thu: ${rate} bản tin/phút · bản tin cuối ${age} trước`;
}

export const CLOSE_REASON = {
  resolved: 'hết nguy cơ',
  separated: 'đã tách xa',
  data_stale: 'mất dữ liệu',
};

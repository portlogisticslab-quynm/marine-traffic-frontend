// Pure helpers for the expert review page (no DOM, no Leaflet); unit-tested with node --test.

import { bisectRight, localIso } from './playback-core.js';

export const LEVELS = ['none', 'low', 'medium', 'high'];
export const LEVEL_LABELS = { none: 'không', low: 'thấp', medium: 'trung bình', high: 'cao' };
export const LEVEL_COLORS = { none: '#9e9e9e', low: '#7cb342', medium: '#fb8c00', high: '#d32f2f' };
export const LABELS = [
  { key: 'safe', label: 'An toàn', hotkey: '1' },
  { key: 'attention', label: 'Cần chú ý', hotkey: '2' },
  { key: 'dangerous', label: 'Nguy hiểm', hotkey: '3' },
];
export const TYPE_LABELS = {
  head_on: 'Đối hướng',
  overtaking: 'Vượt',
  crossing: 'Cắt hướng',
  parallel: 'Song song',
  converging: 'Hội tụ',
};
export const SERIES = [
  { key: 'dist_m', label: 'Khoảng cách thực', color: '#263238' },
  { key: 'std_dcpa_m', label: 'DCPA chuẩn', color: '#d32f2f', tKey: 'std_tcpa_s' },
  { key: 'route_dmeet_m', label: 'D_meet theo luồng', color: '#1565c0', tKey: 'route_tmeet_s' },
];

export function levelRank(level) {
  const i = LEVELS.indexOf(level);
  return i < 0 ? 0 : i;
}

export function labelName(key) {
  const l = LABELS.find((x) => x.key === key);
  return l ? l.label : '–';
}

export function labelForHotkey(key) {
  const l = LABELS.find((x) => x.hotkey === key);
  return l ? l.key : null;
}

/** "85 m", "1,2 km" or "–". */
export function formatMeters(m) {
  if (m == null || !Number.isFinite(m)) return '–';
  if (Math.abs(m) < 1000) return `${Math.round(m)} m`;
  return `${(m / 1000).toFixed(1).replace('.', ',')} km`;
}

/** "45 s", "6,5 phút" or "–". */
export function formatSeconds(s) {
  if (s == null || !Number.isFinite(s)) return '–';
  if (Math.abs(s) < 120) return `${Math.round(s)} s`;
  return `${(s / 60).toFixed(1).replace('.', ',')} phút`;
}

/** Query for /api/v1/encounters from the filter form (local dates in Asia/Ho_Chi_Minh). */
export function encounterQuery({ date, days = 1, level, type, segment, unlabelled }) {
  const [y, m, d] = date.split('-').map(Number);
  const endDate = new Date(Date.UTC(y, m - 1, d + Number(days))).toISOString().slice(0, 10);
  const q = { start: localIso(date, 0), end: localIso(endDate, 0), limit: 5000 };
  if (level) q.level = level;
  if (type) q.type = type;
  if (segment) q.segment = segment;
  if (unlabelled) q.labelled = 'false';
  return q;
}

/**
 * Index of the sample at or just before ``time`` in columnar samples {t: [...]}, clamped to
 * the first/last sample; -1 when there are no samples.
 */
export function sampleIndex(samples, time) {
  const n = samples.t.length;
  if (!n) return -1;
  return Math.min(n - 1, Math.max(0, bisectRight(samples.t, time)));
}

/**
 * The value of a prediction series only when its prediction time lies in (0, horizon];
 * otherwise null (the method makes no prediction for that sample).
 */
export function predicted(samples, key, tKey, i, horizon = 1200) {
  const v = samples[key][i];
  if (!tKey) return v;
  const t = samples[tKey][i];
  return t != null && t > 0 && t <= horizon ? v : null;
}

/**
 * Chart geometry for the samples: SVG path strings per series, scales and y ticks.
 * Values above ``maxY`` are clipped; prediction series are drawn only where they predict.
 */
export function chartModel(samples, { width, height, pad = 30, maxY = 1000, horizon = 1200 }) {
  const t = samples.t;
  const t0 = t[0];
  const t1 = t[t.length - 1] > t0 ? t[t.length - 1] : t0 + 1;
  const x = (tt) => pad + ((tt - t0) / (t1 - t0)) * (width - pad - 6);
  const y = (v) => height - pad + 10 - (Math.min(v, maxY) / maxY) * (height - pad - 4);
  const paths = {};
  for (const s of SERIES) {
    let d = '';
    let pen = false;
    for (let i = 0; i < t.length; i += 1) {
      const v = predicted(samples, s.key, s.tKey, i, horizon);
      if (v == null || !Number.isFinite(v)) {
        pen = false;
        continue;
      }
      d += `${pen ? 'L' : 'M'}${x(t[i]).toFixed(1)},${y(v).toFixed(1)}`;
      pen = true;
    }
    paths[s.key] = d;
  }
  const step = maxY <= 500 ? 100 : maxY <= 1000 ? 200 : 500;
  const ticks = [];
  for (let v = 0; v <= maxY; v += step) ticks.push({ v, y: y(v) });
  return { x, y, t0, t1, paths, ticks };
}

/** A y-axis ceiling that keeps the interesting part (small distances) readable. */
export function chartMaxY(samples) {
  const min = Math.min(...samples.dist_m.filter((v) => v != null));
  if (!Number.isFinite(min)) return 1000;
  if (min < 150) return 500;
  if (min < 400) return 1000;
  return 2000;
}

/** Next index after ``current`` whose item satisfies ``pred`` (wrapping), or -1. */
export function nextIndex(items, current, pred) {
  const n = items.length;
  for (let k = 1; k <= n; k += 1) {
    const i = (current + k + n) % n;
    if (pred(items[i])) return i;
  }
  return -1;
}

/** Short Vietnamese description of avoidance behaviour of one vessel. */
export function avoidanceText(a) {
  if (!a || a.sog_drop_pct == null) return 'không đủ dữ liệu';
  const parts = [`giảm tốc ${a.sog_drop_pct}%`, `đổi hướng ${a.course_change_deg}°`];
  return `${a.avoided ? 'CÓ tránh' : 'không'} (${parts.join(', ')})`;
}

/** Playback window: encounter span padded on both sides, clamped to available track data. */
export function playbackWindow(enc, padS = 120) {
  const t0 = Date.parse(enc.t_start) / 1000 - padS;
  const t1 = Date.parse(enc.t_end) / 1000 + padS;
  return [t0, t1];
}

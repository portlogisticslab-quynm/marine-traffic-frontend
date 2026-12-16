// Pure helpers for the traffic analytics dashboard (no DOM, no Plotly); tested with node --test.

export const TZ_OFFSET_H = 7; // Asia/Ho_Chi_Minh, no daylight saving time
export const DIRECTION_LABELS = { all: 'cả hai chiều', inbound: 'vào', outbound: 'ra' };
export const REASON_LABELS = {
  tide: 'Chờ triều',
  channel: 'Chờ luồng',
  berth: 'Chờ cầu bến',
  other: 'Khác',
};
export const SIZE_LABELS = {
  small: 'Nhỏ (<100 m)',
  medium: 'Trung bình (100–200 m)',
  large: 'Lớn (200–300 m)',
  very_large: 'Rất lớn (≥300 m)',
};
// Categorical slots in fixed order (validated reference palette, light mode).
export const SERIES_COLORS = [
  '#257de0', '#f47230', '#00b894', '#f2a600', '#ee7fac', '#008a17', '#6a4ce2', '#ec4647',
];
// The gate at the entry of each segment for inbound traffic (G0 -> S1, G1 -> S2, ...).
export const ENTRY_GATE = { S1: 'G0', S2: 'G1', S3: 'G2', S4: 'G3' };

/** Stable colour of an entity: its index in a fixed key list (never its rank in the data). */
export function colorFor(key, keys) {
  const i = keys.indexOf(key);
  return SERIES_COLORS[(i < 0 ? keys.length : i) % SERIES_COLORS.length];
}

/** [start, end) in UTC ISO for `days` local days starting at local date `yyyy-mm-dd`. */
export function localWindow(dateStr, days) {
  const [y, m, d] = dateStr.split('-').map(Number);
  const start = new Date(Date.UTC(y, m - 1, d, -TZ_OFFSET_H, 0, 0));
  const end = new Date(start.getTime() + days * 86400000);
  return { start: start.toISOString(), end: end.toISOString() };
}

/** Local (UTC+7) wall-clock string 'YYYY-MM-DD HH:MM' for an ISO time. */
export function localLabel(iso, withTime = true) {
  const t = new Date(new Date(iso).getTime() + TZ_OFFSET_H * 3600000);
  const s = t.toISOString().replace('T', ' ');
  return withTime ? s.slice(0, 16) : s.slice(0, 10);
}

/** Plotly-friendly local time string (no zone suffix, so the axis shows local time). */
export function plotlyLocal(iso) {
  const t = new Date(new Date(iso).getTime() + TZ_OFFSET_H * 3600000);
  return t.toISOString().slice(0, 19);
}

export function fmt(v, digits = 1) {
  if (v === null || v === undefined || Number.isNaN(v)) return '–';
  return Number(v).toLocaleString('vi-VN', {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  });
}

/** CSV text (RFC 4180 quoting) from an array of flat objects; columns from the first row. */
export function toCsv(rows, columns = null) {
  if (!rows.length) return '';
  const cols = columns || Object.keys(rows[0]);
  const cell = (v) => {
    if (v === null || v === undefined) return '';
    const s = typeof v === 'object' ? JSON.stringify(v) : String(v);
    return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return [cols.join(','), ...rows.map((r) => cols.map((c) => cell(r[c])).join(','))].join('\n');
}

/** Hour-of-day profile (24 values) for one segment from /traffic/volume?period=60. */
export function hourProfile(volume, segment) {
  const out = new Array(24).fill(0);
  for (const h of volume.hour_of_day?.[segment] || []) out[h.hour] = h.mean_transits;
  return out;
}

/** Daily series {x, y} for one segment from /traffic/volume?period=1440. */
export function dailySeries(volume, segment) {
  const rows = volume.series?.[segment] || [];
  return {
    x: rows.map((r) => plotlyLocal(r.period_start).slice(0, 10)),
    y: rows.map((r) => r.n_transits),
  };
}

/** Size mix pivot: {segments, classes, counts[class][segmentIndex]}. */
export function sizeMix(rows, classes) {
  const segments = [...new Set(rows.map((r) => r.segment))].sort();
  const counts = Object.fromEntries(classes.map((c) => [c, segments.map(() => 0)]));
  for (const r of rows) {
    if (counts[r.size_class]) counts[r.size_class][segments.indexOf(r.segment)] += r.n;
  }
  return { segments, classes, counts };
}

/** Headway histogram (bar centres and counts) for a gate and direction. */
export function headwayBars(headway, gate, direction) {
  const item = (headway.items || []).find((i) => i.gate === gate && i.direction === direction);
  if (!item) return null;
  return {
    labels: item.histogram.map((b) => (b.to === null ? `≥${b.from}` : `${b.from}–${b.to}`)),
    counts: item.histogram.map((b) => b.count),
    item,
  };
}

/** Daily UIC 406 occupancy per block segment: {segment: {x, y, observed}}. */
export function occupancySeries(occupancy) {
  const out = {};
  for (const i of occupancy.items || []) {
    const s = (out[i.segment] ||= { x: [], y: [], observed: [], n: [] });
    s.x.push(String(i.date));
    s.y.push(i.uic406_occupancy_pct);
    s.observed.push(Math.round(i.observed_occupancy_ratio * 1000) / 10);
    s.n.push(i.n_blocking);
  }
  return out;
}

/** KPI values for the tiles. */
export function kpis(volumeDaily, waiting, occupancy, days) {
  const totals = volumeDaily.totals || {};
  const maxSeg = Object.entries(totals).sort((a, b) => b[1] - a[1])[0];
  const worst = (occupancy.summary || [])
    .filter((s) => s.max_uic406_pct !== null)
    .sort((a, b) => b.mean_uic406_pct - a.mean_uic406_pct)[0];
  return {
    busiestSegment: maxSeg ? maxSeg[0] : null,
    busiestPerDay: maxSeg ? maxSeg[1] / days : null,
    waits: waiting.all?.n ?? 0,
    waitP50: waiting.all?.p50_h ?? null,
    waitP95: waiting.all?.p95_h ?? null,
    worstBlock: worst ? worst.segment : null,
    worstUic: worst ? worst.mean_uic406_pct : null,
    worstUicMax: worst ? worst.max_uic406_pct : null,
  };
}

/** Human-readable age of data from seconds. */
export function ageText(seconds) {
  if (seconds === null || seconds === undefined) return 'không rõ';
  const s = Math.max(0, seconds);
  if (s < 3600) return `${Math.round(s / 60)} phút`;
  if (s < 172800) return `${Math.round(s / 3600)} giờ`;
  return `${Math.round(s / 86400)} ngày`;
}

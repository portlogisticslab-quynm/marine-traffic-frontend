// Pure helpers for AIS playback (no DOM, no Leaflet) so they can be unit-tested with node --test.

export const TZ = 'Asia/Ho_Chi_Minh';
export const TZ_OFFSET = '+07:00'; // Vietnam has no daylight saving time
export const TRAIL_S = 600; // track trail length behind each vessel (10 minutes)
export const MAX_INTERP_GAP_S = 600; // do not interpolate across longer signal gaps
export const HOLD_S = 180; // keep showing the last position this long after a report

/** Index i of the last element with arr[i] <= x, or -1 if x < arr[0]. */
export function bisectRight(arr, x) {
  let lo = 0;
  let hi = arr.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (arr[mid] <= x) lo = mid + 1;
    else hi = mid;
  }
  return lo - 1;
}

/** Shortest-path interpolation between two angles in degrees, result in [0, 360). */
export function lerpAngle(a, b, f) {
  const d = ((((b - a) % 360) + 540) % 360) - 180;
  return (((a + d * f) % 360) + 360) % 360;
}

/** Initial bearing in degrees from (lat1, lon1) to (lat2, lon2). */
export function bearing(lat1, lon1, lat2, lon2) {
  const r = Math.PI / 180;
  const y = Math.sin((lon2 - lon1) * r) * Math.cos(lat2 * r);
  const x =
    Math.cos(lat1 * r) * Math.sin(lat2 * r) -
    Math.sin(lat1 * r) * Math.cos(lat2 * r) * Math.cos((lon2 - lon1) * r);
  return ((Math.atan2(y, x) / r) + 360) % 360;
}

function heading(v, i) {
  // Prefer true heading, then COG, then the bearing to the next/previous report.
  if (v.hdg[i] != null && v.hdg[i] < 360) return v.hdg[i];
  if (v.cog[i] != null && v.cog[i] < 360) return v.cog[i];
  const n = v.t.length;
  if (n < 2) return 0;
  const j = i + 1 < n ? i + 1 : i - 1;
  const [a, b] = j > i ? [i, j] : [j, i];
  return bearing(v.lat[a], v.lon[a], v.lat[b], v.lon[b]);
}

/**
 * State of vessel ``v`` (columnar arrays t, lat, lon, sog, cog, hdg; t ascending, epoch s) at
 * time ``time``. Returns null when the vessel is not visible, else
 * {lat, lon, sog, course, i, age} where ``age`` is seconds since the last real report.
 */
export function stateAt(v, time) {
  const i = bisectRight(v.t, time);
  if (i < 0) return null;
  const n = v.t.length;
  const age = time - v.t[i];
  if (i + 1 < n && v.t[i + 1] - v.t[i] <= MAX_INTERP_GAP_S) {
    const f = (time - v.t[i]) / (v.t[i + 1] - v.t[i]);
    const s0 = v.sog[i];
    const s1 = v.sog[i + 1];
    return {
      lat: v.lat[i] + (v.lat[i + 1] - v.lat[i]) * f,
      lon: v.lon[i] + (v.lon[i + 1] - v.lon[i]) * f,
      sog: s0 == null ? s1 : s1 == null ? s0 : s0 + (s1 - s0) * f,
      course: lerpAngle(heading(v, i), heading(v, i + 1), f),
      i,
      age,
    };
  }
  if (age > HOLD_S) return null;
  return { lat: v.lat[i], lon: v.lon[i], sog: v.sog[i], course: heading(v, i), i, age };
}

/** Indices [j, i] of reports inside the trail window ending at ``time``. */
export function trailRange(v, time, trailS = TRAIL_S) {
  const i = bisectRight(v.t, time);
  if (i < 0) return null;
  let j = bisectRight(v.t, time - trailS) + 1;
  if (j < 0) j = 0;
  return [j, i];
}

const TYPE_GROUPS = [
  { key: 'cargo', label: 'Hàng hóa', color: '#2ca02c', test: (t) => t >= 70 && t <= 79 },
  { key: 'tanker', label: 'Tàu dầu/hóa chất', color: '#d62728', test: (t) => t >= 80 && t <= 89 },
  { key: 'passenger', label: 'Khách', color: '#1f77b4', test: (t) => t >= 60 && t <= 69 },
  { key: 'tug', label: 'Lai dắt/kéo', color: '#17becf', test: (t) => [31, 32, 52].includes(t) },
  {
    key: 'service',
    label: 'Hoa tiêu, cứu hộ, công vụ',
    color: '#bcbd22',
    test: (t) => t === 50 || t === 51 || (t >= 53 && t <= 59),
  },
  { key: 'fishing', label: 'Cá', color: '#e377c2', test: (t) => t === 30 },
  { key: 'pleasure', label: 'Buồm/giải trí', color: '#9467bd', test: (t) => t === 36 || t === 37 },
];
const OTHER = { key: 'other', label: 'Khác/không rõ', color: '#7f7f7f' };

/** Colour group of an AIS ship type code. */
export function typeGroup(shipType) {
  if (shipType == null) return OTHER;
  return TYPE_GROUPS.find((g) => g.test(shipType)) || OTHER;
}

export const LEGEND = [...TYPE_GROUPS, OTHER].map(({ key, label, color }) => ({ key, label, color }));

/** Metres per screen pixel for Web Mercator at a latitude and zoom level. */
export function metersPerPixel(lat, zoom) {
  return (40075016.686 * Math.cos((lat * Math.PI) / 180)) / (256 * 2 ** zoom);
}

/** Arrow length in pixels: true length when large enough, never below ``minPx``. */
export function arrowLengthPx(lengthM, lat, zoom, minPx = 12, maxPx = 400) {
  const len = lengthM && lengthM > 0 ? lengthM : 50;
  const px = len / metersPerPixel(lat, zoom);
  // Below true scale, still let longer ships look longer (14 px for 100 m up to ~24 px).
  const symbolic = minPx + Math.min(len, 400) / 40;
  return Math.min(maxPx, Math.max(px, symbolic));
}

/** ISO 8601 time with the Vietnam offset for a local date (YYYY-MM-DD) and hour (0-24). */
export function localIso(date, hour) {
  const [y, m, d] = date.split('-').map(Number);
  const base = Date.UTC(y, m - 1, d, hour, 0, 0) - 7 * 3600 * 1000; // local -> UTC
  return new Date(base).toISOString().replace('.000Z', 'Z');
}

const fmtDateTime = new Intl.DateTimeFormat('vi-VN', {
  timeZone: TZ,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hour12: false,
});
const fmtTime = new Intl.DateTimeFormat('vi-VN', {
  timeZone: TZ,
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
});

/** Epoch seconds -> "HH:MM:SS dd/mm/yyyy" (vi-VN) in Asia/Ho_Chi_Minh. */
export function formatLocal(epochS) {
  return fmtDateTime.format(new Date(epochS * 1000));
}

export function formatLocalHM(epochS) {
  return fmtTime.format(new Date(epochS * 1000));
}

/** Local calendar date (YYYY-MM-DD) in Asia/Ho_Chi_Minh of an epoch or Date. */
export function localDate(value) {
  const ms = value instanceof Date ? value.getTime() : value * 1000;
  return new Date(ms + 7 * 3600 * 1000).toISOString().slice(0, 10);
}

/** Human readable age, e.g. "45 s", "3 phút", "2,1 giờ". */
export function formatAge(seconds) {
  if (seconds == null || !Number.isFinite(seconds)) return '–';
  const s = Math.max(0, seconds);
  if (s < 90) return `${Math.round(s)} s`;
  if (s < 5400) return `${Math.round(s / 60)} phút`;
  return `${(s / 3600).toFixed(1).replace('.', ',')} giờ`;
}

/** Convert the /ais/history payload into typed arrays (in place) and return the vessels. */
export function prepareHistory(payload) {
  return payload.vessels.map((v) => ({
    ...v,
    t: Float64Array.from(v.t),
    lat: Float64Array.from(v.lat),
    lon: Float64Array.from(v.lon),
  }));
}

// Earliest report time in [start, end] over all vessels, or `start` when there is none.
// The playhead starts here so the map is not empty when data begins after the window start
// (e.g. the window opens at 00:00 local but the first report is at 07:00).
export function firstDataTime(vessels, start, end) {
  let first = Infinity;
  for (const v of vessels) {
    const k = bisectRight(v.t, start - 1e-9) + 1; // first report at or after start
    if (k < v.t.length && v.t[k] <= end && v.t[k] < first) first = v.t[k];
  }
  return Number.isFinite(first) ? first : start;
}

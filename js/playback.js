// AIS playback page: loads down-sampled history from the backend and animates vessels on a
// canvas over a Leaflet map. Times are UTC epoch seconds internally, shown in Asia/Ho_Chi_Minh.

import { apiGet } from './config.js';
import {
  LEGEND,
  TRAIL_S,
  arrowLengthPx,
  firstDataTime,
  formatAge,
  formatLocal,
  formatLocalHM,
  localDate,
  localIso,
  prepareHistory,
  stateAt,
  trailRange,
  typeGroup,
} from './playback-core.js';

const L = window.L;
const $ = (id) => document.getElementById(id);
const CENTER = [10.5, 107.02];
const STEP_BY_ZOOM = (z) => (z >= 14 ? 0 : { 13: 5, 12: 10, 11: 20, 10: 30 }[z] ?? 60);

const state = {
  vessels: [],
  start: 0,
  end: 0,
  time: 0,
  playing: false,
  speed: 10,
  selected: null, // vessel_id
  loadedStep: null,
  loadedBounds: null,
  query: null,
  lastFrame: 0,
  popup: null,
};

// ---------------------------------------------------------------------------------- map ----
const map = L.map('map', { zoomControl: true, preferCanvas: true }).setView(CENTER, 11);
L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
  maxZoom: 19,
  attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
}).addTo(map);
L.control.scale({ imperial: false }).addTo(map);

const layers = {
  'Hành lang luồng': L.layerGroup().addTo(map),
  'Đường tim luồng': L.layerGroup().addTo(map),
  'Đoạn luồng': L.layerGroup().addTo(map),
  'Mặt cắt (gate)': L.layerGroup().addTo(map),
  'Khu neo / bến': L.layerGroup().addTo(map),
};
L.control.layers(null, layers, { collapsed: true }).addTo(map);

const SEGMENT_COLORS = ['#1565c0', '#6a1b9a', '#00838f', '#ad1457', '#4e342e'];
const AREA_STYLE = {
  anchorage: { color: '#f9a825', fillOpacity: 0.12, weight: 1, dashArray: '4 3' },
  berth: { color: '#6d4c41', fillOpacity: 0.15, weight: 1 },
  sea: { color: '#0277bd', fillOpacity: 0.05, weight: 1, dashArray: '2 4' },
  other: { color: '#9e9e9e', fillOpacity: 0.08, weight: 1 },
};

async function loadGis() {
  const notes = [];
  try {
    const [centerline, segments, gates, areas] = await Promise.all([
      apiGet('/api/v1/waterways/centerline'),
      apiGet('/api/v1/waterways/segments'),
      apiGet('/api/v1/waterways/gates'),
      apiGet('/api/v1/waterways/areas'),
    ]);
    if ([centerline, segments, gates, areas].some((fc) => fc.placeholder)) {
      notes.push('Hình học luồng, gate và khu neo/bến là PLACEHOLDER (chưa phải số liệu bình đồ).');
    }
    L.geoJSON(centerline, { style: { color: '#263238', weight: 1.5, dashArray: '6 4' } }).addTo(
      layers['Đường tim luồng'],
    );
    segments.features.forEach((f, k) => {
      const color = SEGMENT_COLORS[k % SEGMENT_COLORS.length];
      const p = f.properties;
      if (p.corridor) {
        L.geoJSON(p.corridor, {
          style: { color, weight: 0.5, fillColor: color, fillOpacity: 0.07 },
          interactive: false,
        }).addTo(layers['Hành lang luồng']);
      }
      L.geoJSON(f, { style: { color, weight: 3, opacity: 0.5 } })
        .bindTooltip(
          `${p.code} – ${p.name}<br>Rộng ${p.width_m ?? '?'} m, sâu ${p.design_depth_m ?? '?'} m`,
        )
        .addTo(layers['Đoạn luồng']);
    });
    L.geoJSON(gates, { style: { color: '#c62828', weight: 3 } })
      .eachLayer((l) =>
        l.bindTooltip(
          `Gate ${l.feature.properties.code} · km ${(l.feature.properties.chainage_m / 1000).toFixed(2)}`,
          { permanent: false },
        ),
      )
      .addTo(layers['Mặt cắt (gate)']);
    L.geoJSON(areas, {
      style: (f) => AREA_STYLE[f.properties.area_type] || AREA_STYLE.other,
    })
      .eachLayer((l) => l.bindTooltip(`${l.feature.properties.name} (${l.feature.properties.code})`))
      .addTo(layers['Khu neo / bến']);
    const b = L.geoJSON(centerline).getBounds();
    if (b.isValid()) map.fitBounds(b.pad(0.05));
  } catch (err) {
    notes.push(`Không tải được lớp GIS: ${err.message}`);
  }
  $('gis-note').innerHTML = notes.map((n) => `<span class="placeholder">${n}</span>`).join(' ');
}

// ------------------------------------------------------------------------ vessel canvas ----
const canvas = document.createElement('canvas');
canvas.className = 'vessel-canvas';
map.getContainer().appendChild(canvas);
const ctx = canvas.getContext('2d');

function resizeCanvas() {
  const size = map.getSize();
  const dpr = window.devicePixelRatio || 1;
  canvas.width = size.x * dpr;
  canvas.height = size.y * dpr;
  canvas.style.width = `${size.x}px`;
  canvas.style.height = `${size.y}px`;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
}

let drawn = []; // [{v, x, y, s}] of the last frame, for click hit-testing

function drawArrow(x, y, course, lengthPx, color, selected, stale) {
  const w = Math.max(6, lengthPx * 0.38);
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate((course * Math.PI) / 180);
  ctx.beginPath();
  ctx.moveTo(0, -lengthPx / 2);
  ctx.lineTo(w / 2, lengthPx / 2);
  ctx.lineTo(0, lengthPx * 0.3);
  ctx.lineTo(-w / 2, lengthPx / 2);
  ctx.closePath();
  ctx.globalAlpha = stale ? 0.45 : 0.95;
  ctx.fillStyle = color;
  ctx.fill();
  ctx.lineWidth = selected ? 2.5 : 1;
  ctx.strokeStyle = selected ? '#000' : 'rgba(0,0,0,0.6)';
  ctx.stroke();
  ctx.restore();
}

function draw() {
  const size = map.getSize();
  ctx.clearRect(0, 0, size.x, size.y);
  const zoom = map.getZoom();
  const t = state.time;
  const out = [];
  let visible = 0;
  for (const v of state.vessels) {
    const s = stateAt(v, t);
    if (!s) continue;
    const p = map.latLngToContainerPoint([s.lat, s.lon]);
    if (p.x < -200 || p.y < -200 || p.x > size.x + 200 || p.y > size.y + 200) continue;
    visible += 1;
    const color = typeGroup(v.ship_type).color;
    // Trail: reports of the last 10 minutes, ending at the interpolated position.
    const r = trailRange(v, t, TRAIL_S);
    if (r && r[1] >= r[0]) {
      ctx.beginPath();
      let first = true;
      for (let k = r[0]; k <= r[1]; k += 1) {
        if (k > r[0] && v.t[k] - v.t[k - 1] > 600) first = true; // break at signal gaps
        const q = map.latLngToContainerPoint([v.lat[k], v.lon[k]]);
        if (first) ctx.moveTo(q.x, q.y);
        else ctx.lineTo(q.x, q.y);
        first = false;
      }
      ctx.lineTo(p.x, p.y);
      ctx.strokeStyle = color;
      ctx.globalAlpha = 0.55;
      ctx.lineWidth = 2;
      ctx.stroke();
      ctx.globalAlpha = 1;
    }
    const len = arrowLengthPx(v.length_m, s.lat, zoom);
    drawArrow(p.x, p.y, s.course, len, color, v.vessel_id === state.selected, s.age > 60);
    out.push({ v, x: p.x, y: p.y, s, r: Math.max(8, len / 2) });
  }
  drawn = out;
  $('visible').textContent = `${visible} tàu đang hiện`;
  updatePopup();
}

// -------------------------------------------------------------------------- info popup ----
function infoHtml(v, s) {
  const type = typeGroup(v.ship_type);
  const lastReport = v.t[s.i];
  const fmt = (x, d = 1) => (x == null ? '–' : Number(x).toFixed(d));
  return `<div class="vessel-popup"><b>${v.name || 'Không tên'}</b>
    <table>
      <tr><td>MMSI</td><td>${v.mmsi}${v.imo ? ` · IMO ${v.imo}` : ''}</td></tr>
      <tr><td>Loại</td><td>${type.label}${v.ship_type != null ? ` (${v.ship_type})` : ''}</td></tr>
      <tr><td>Kích thước</td><td>${fmt(v.length_m, 0)} × ${fmt(v.beam_m, 0)} m</td></tr>
      <tr><td>Mớn nước tối đa</td><td>${fmt(v.max_draught_m)} m</td></tr>
      <tr><td>SOG</td><td>${fmt(s.sog)} kn</td></tr>
      <tr><td>Hướng</td><td>${fmt(s.course, 0)}°</td></tr>
      <tr><td>Bản tin gần nhất</td><td>${formatLocal(lastReport)}</td></tr>
      <tr><td>Tuổi dữ liệu</td>
        <td class="${s.age > 60 ? 'stale' : ''}">${formatAge(s.age)} (so với thời điểm phát)</td></tr>
    </table></div>`;
}

function updatePopup() {
  if (!state.popup || state.selected == null) return;
  const d = drawn.find((x) => x.v.vessel_id === state.selected);
  if (!d) {
    state.popup.setContent('<i>Tàu không còn trong khung nhìn / khoảng thời gian.</i>');
    return;
  }
  state.popup.setLatLng([d.s.lat, d.s.lon]).setContent(infoHtml(d.v, d.s));
}

map.on('click', (e) => {
  const p = map.latLngToContainerPoint(e.latlng);
  let best = null;
  let bestD = Infinity;
  for (const d of drawn) {
    const dist = Math.hypot(d.x - p.x, d.y - p.y);
    if (dist <= d.r + 4 && dist < bestD) {
      best = d;
      bestD = dist;
    }
  }
  if (!best) return;
  state.selected = best.v.vessel_id;
  state.popup = L.popup({ autoPan: false, maxWidth: 320 })
    .setLatLng([best.s.lat, best.s.lon])
    .setContent(infoHtml(best.v, best.s))
    .openOn(map);
  state.popup.on('remove', () => {
    state.selected = null;
    state.popup = null;
    draw();
  });
  draw();
});

// --------------------------------------------------------------------------- playback ----
function setTime(t) {
  state.time = Math.min(Math.max(t, state.start), state.end);
  $('slider').value = String(Math.round(state.time));
  $('clock').textContent = formatLocal(state.time);
  draw();
}

function setPlaying(on) {
  state.playing = on && state.vessels.length > 0;
  $('play').textContent = state.playing ? '❚❚' : '▶';
  if (state.playing) {
    if (state.time >= state.end) setTime(state.start);
    state.lastFrame = performance.now();
    requestAnimationFrame(frame);
  }
}

function frame(now) {
  if (!state.playing) return;
  const dt = Math.min(0.25, (now - state.lastFrame) / 1000); // clamp after background tabs
  state.lastFrame = now;
  setTime(state.time + dt * state.speed);
  if (state.time >= state.end) {
    setPlaying(false);
    return;
  }
  requestAnimationFrame(frame);
}

$('play').addEventListener('click', () => setPlaying(!state.playing));
$('speed').addEventListener('change', (e) => {
  state.speed = Number(e.target.value);
});
$('slider').addEventListener('input', (e) => setTime(Number(e.target.value)));
document.addEventListener('keydown', (e) => {
  if (e.code === 'Space' && !['INPUT', 'SELECT', 'BUTTON'].includes(e.target.tagName)) {
    e.preventDefault();
    setPlaying(!state.playing);
  }
});

// ------------------------------------------------------------------------------ data ----
function setStatus(text, error = false) {
  $('status').textContent = text;
  $('status').classList.toggle('error', error);
}

async function loadHistory({ keepTime = false } = {}) {
  const q = state.query;
  if (!q) return;
  const zoom = map.getZoom();
  const bounds = map.getBounds().pad(0.5);
  const bbox = [bounds.getWest(), bounds.getSouth(), bounds.getEast(), bounds.getNorth()]
    .map((x) => x.toFixed(4))
    .join(',');
  setStatus('Đang tải vị trí AIS…');
  const t0 = performance.now();
  const data = await apiGet('/api/v1/ais/history', { start: q.start, end: q.end, bbox, zoom });
  state.vessels = prepareHistory(data);
  state.loadedStep = data.step_s;
  state.loadedBounds = bounds;
  const ms = Math.round(performance.now() - t0);
  setStatus(
    `${data.n_vessels} tàu, ${data.n_points.toLocaleString('vi-VN')} điểm` +
      ` (mỗi tàu ≥ ${data.step_s || 'tất cả'}${data.step_s ? ' s' : ''}/điểm) · ${ms} ms`,
  );
  if (data.n_points === 0) {
    setStatus(
      'Không có vị trí AIS nào trong khoảng giờ và vùng bản đồ này, nên chưa phát được. ' +
        'Kiểm tra lại ngày (giờ Việt Nam) hoặc dữ liệu đã nạp vào CSDL.',
      true,
    );
  }
  if (!keepTime) setTime(firstDataTime(state.vessels, state.start, state.end));
  else setTime(state.time);
  $('play').disabled = state.vessels.length === 0;
  $('play').title = state.vessels.length === 0 ? 'Chưa có dữ liệu để phát' : 'Phát / tạm dừng (phím cách)';
  $('slider').disabled = state.vessels.length === 0;
}

async function loadTransits() {
  const q = state.query;
  const list = $('transit-list');
  list.innerHTML = '';
  try {
    const data = await apiGet('/api/v1/transits', {
      start: q.start,
      end: q.end,
      include_crossings: false,
      limit: 2000,
    });
    const s = data.summary;
    const inbound = s.days.reduce((a, d) => a + d.inbound, 0);
    const outbound = s.days.reduce((a, d) => a + d.outbound, 0);
    const good = s.good_ratio == null ? '–' : `${Math.round(s.good_ratio * 100)}%`;
    $('transit-summary').innerHTML =
      `<b>${s.total}</b> transit: ↑ vào ${inbound} · ↓ ra ${outbound} · "good" ${good}`;
    for (const tr of data.items) {
      const li = document.createElement('li');
      const t = Date.parse(tr.start_time) / 1000;
      const arrow = tr.direction === 'inbound' ? '↑' : '↓';
      const label = { good: 'good', gappy: 'gappy', partial: 'partial' }[tr.quality];
      li.innerHTML =
        `<span>${formatLocalHM(t)}</span><span title="${tr.direction}">${arrow}</span>` +
        `<span>${tr.vessel_name || tr.mmsi}</span>` +
        `<span class="badge ${tr.quality}" title="${(tr.quality_reasons || []).join(', ')}">${label}</span>`;
      li.title = `${tr.origin_name || tr.origin_area || '?'} → ${
        tr.destination_name || tr.destination_area || '?'
      }`;
      li.addEventListener('click', () => {
        list.querySelectorAll('li.active').forEach((x) => x.classList.remove('active'));
        li.classList.add('active');
        state.selected = tr.vessel_id;
        setTime(t);
        const v = state.vessels.find((x) => x.vessel_id === tr.vessel_id);
        const st = v && stateAt(v, state.time);
        if (st) {
          map.panTo([st.lat, st.lon]);
          state.popup = L.popup({ autoPan: false })
            .setLatLng([st.lat, st.lon])
            .setContent(infoHtml(v, st))
            .openOn(map);
          state.popup.on('remove', () => {
            state.selected = null;
            state.popup = null;
          });
        }
      });
      list.appendChild(li);
    }
  } catch (err) {
    $('transit-summary').textContent = `Không tải được transit: ${err.message}`;
  }
}

async function onSubmit(e) {
  if (e) e.preventDefault();
  const date = $('date').value;
  const h0 = Number($('hour-from').value);
  const h1 = Number($('hour-to').value);
  if (h1 <= h0) {
    setStatus('Giờ kết thúc phải sau giờ bắt đầu.', true);
    return;
  }
  setPlaying(false);
  state.query = { start: localIso(date, h0), end: localIso(date, h1) };
  state.start = Date.parse(state.query.start) / 1000;
  state.end = Date.parse(state.query.end) / 1000;
  $('slider').min = String(state.start);
  $('slider').max = String(state.end);
  const url = new URL(window.location.href);
  url.searchParams.set('date', date);
  url.searchParams.set('from', h0);
  url.searchParams.set('to', h1);
  window.history.replaceState(null, '', url);
  try {
    await Promise.all([loadHistory(), loadTransits()]);
  } catch (err) {
    setStatus(`Lỗi tải dữ liệu: ${err.message}`, true);
  }
}

// Reload at a better resolution after zooming, or when panning outside the loaded area.
let reloadTimer = null;
map.on('moveend zoomend', () => {
  if (!state.query) return;
  const stepChanged = STEP_BY_ZOOM(map.getZoom()) !== state.loadedStep;
  const outside = state.loadedBounds && !state.loadedBounds.contains(map.getBounds());
  if (!stepChanged && !outside) return;
  clearTimeout(reloadTimer);
  reloadTimer = setTimeout(() => {
    loadHistory({ keepTime: true }).catch((err) => setStatus(`Lỗi: ${err.message}`, true));
  }, 600);
});
map.on('move zoom resize viewreset', () => {
  if (!state.playing) draw();
});
map.on('resize', resizeCanvas);

// ------------------------------------------------------------------------------ init ----
function fillHours() {
  for (let h = 0; h <= 24; h += 1) {
    const label = `${String(h).padStart(2, '0')}:00`;
    if (h < 24) $('hour-from').add(new Option(label, h));
    if (h > 0) $('hour-to').add(new Option(label, h));
  }
}

function fillLegend() {
  $('legend').innerHTML = LEGEND.map(
    (g) => `<li><i style="background:${g.color}"></i>${g.label}</li>`,
  ).join('');
}

async function init() {
  resizeCanvas();
  fillHours();
  fillLegend();
  const params = new URLSearchParams(window.location.search);
  $('hour-from').value = params.get('from') ?? '0';
  $('hour-to').value = params.get('to') ?? '24';
  let date = params.get('date');
  if (!date) {
    // Default to the local day of the latest received data (useful for replayed samples).
    try {
      const st = await apiGet('/api/v1/ais/status');
      date = st.last_received_at ? localDate(new Date(st.last_received_at)) : null;
    } catch {
      date = null;
    }
  }
  $('date').value = date || localDate(new Date());
  $('query').addEventListener('submit', onSubmit);
  await loadGis();
  setTime(0);
  $('clock').textContent = '--/--/---- --:--:--';
  if (params.get('date')) onSubmit();
}

// Expose state for automated checks (e.g. frame-rate measurement in browser tests).
window.ptiPlayback = { state, setTime, setPlaying, draw };

init();

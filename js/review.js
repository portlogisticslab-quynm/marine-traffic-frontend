// Expert review page: replays one encounter around the vessel pair and stores an expert label
// (safe / attention / dangerous) through the backend API.

import { apiGet, apiPost } from './config.js';
import {
  arrowLengthPx,
  formatAge,
  formatLocal,
  formatLocalHM,
  localDate,
  stateAt,
  trailRange,
} from './playback-core.js';
import {
  LABELS,
  LEVEL_COLORS,
  LEVEL_LABELS,
  SERIES,
  TYPE_LABELS,
  avoidanceText,
  chartMaxY,
  chartModel,
  encounterQuery,
  formatMeters,
  formatSeconds,
  labelForHotkey,
  labelName,
  nextIndex,
  playbackWindow,
  sampleIndex,
} from './review-core.js';

const L = window.L;
const $ = (id) => document.getElementById(id);
const COLORS = { a: '#1565c0', b: '#ef6c00' };
const CHART = { width: 640, height: 190 };
const ZOOM_WINDOW_S = 240; // map shows the pair over +/- 4 minutes around the closest approach

const state = {
  items: [],
  index: -1,
  enc: null,
  tracks: null,
  t0: 0,
  t1: 0,
  time: 0,
  playing: false,
  speed: 10,
  lastFrame: 0,
};

function esc(s) {
  return String(s ?? '').replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c],
  );
}

function setStatus(msg, error = false) {
  $('status').textContent = msg;
  $('status').classList.toggle('error', error);
}

function lvlBadge(level, prefix) {
  return `<span class="lvl" style="background:${LEVEL_COLORS[level]}">${prefix} ${esc(
    LEVEL_LABELS[level],
  )}</span>`;
}

// ---------------------------------------------------------------------------------- map ----
const map = L.map('map', { zoomControl: true }).setView([10.5, 107.02], 12);
L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
  maxZoom: 19,
  attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
}).addTo(map);
L.control.scale({ imperial: false }).addTo(map);
const gisLayer = L.layerGroup().addTo(map);
const encLayer = L.layerGroup().addTo(map);

async function loadGis() {
  try {
    const [centerline, segments] = await Promise.all([
      apiGet('/api/v1/waterways/centerline'),
      apiGet('/api/v1/waterways/segments'),
    ]);
    L.geoJSON(centerline, { style: { color: '#263238', weight: 1.5, dashArray: '6 4' } }).addTo(
      gisLayer,
    );
    for (const f of segments.features) {
      if (f.properties.corridor) {
        L.geoJSON(f.properties.corridor, {
          style: { color: '#1565c0', weight: 0.5, fillOpacity: 0.06 },
          interactive: false,
        }).addTo(gisLayer);
      }
    }
    if (centerline.placeholder || segments.placeholder) {
      $('gis-note').innerHTML =
        '<span class="placeholder">Hình học luồng là PLACEHOLDER (chưa phải số liệu bình đồ).</span>';
    }
  } catch (err) {
    $('gis-note').textContent = `Không tải được lớp GIS: ${err.message}`;
  }
}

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
  draw();
}
map.on('resize', resizeCanvas);
map.on('move zoom', () => draw());

function drawVessel(v, s, color, lengthM) {
  const p = map.latLngToContainerPoint([s.lat, s.lon]);
  const len = arrowLengthPx(lengthM, s.lat, map.getZoom());
  const w = Math.max(5, len * 0.3);
  ctx.save();
  ctx.translate(p.x, p.y);
  ctx.rotate((s.course * Math.PI) / 180);
  ctx.beginPath();
  ctx.moveTo(0, -len * 0.6);
  ctx.lineTo(w / 2, len * 0.4);
  ctx.lineTo(-w / 2, len * 0.4);
  ctx.closePath();
  ctx.fillStyle = color;
  ctx.globalAlpha = s.age > 60 ? 0.5 : 0.95;
  ctx.fill();
  ctx.strokeStyle = '#102027';
  ctx.lineWidth = 1;
  ctx.stroke();
  ctx.restore();
  // Trail: last 10 minutes.
  const r = trailRange(v, state.time);
  if (r) {
    ctx.beginPath();
    for (let k = r[0]; k <= r[1]; k += 1) {
      const q = map.latLngToContainerPoint([v.lat[k], v.lon[k]]);
      if (k === r[0]) ctx.moveTo(q.x, q.y);
      else ctx.lineTo(q.x, q.y);
    }
    ctx.lineTo(p.x, p.y);
    ctx.strokeStyle = color;
    ctx.globalAlpha = 0.7;
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.globalAlpha = 1;
  }
}

function draw() {
  const size = map.getSize();
  ctx.clearRect(0, 0, size.x, size.y);
  if (!state.enc || !state.tracks) return;
  for (const key of ['a', 'b']) {
    const v = state.tracks[key];
    if (!v.t.length) continue;
    const s = stateAt(v, state.time);
    if (s) drawVessel(v, s, COLORS[key], state.enc[`length_${key}`]);
  }
}

// ------------------------------------------------------------------------------- chart ----
function drawChart() {
  const svg = $('chart');
  const enc = state.enc;
  if (!enc || !enc.samples.t.length) {
    svg.innerHTML = '';
    return;
  }
  const maxY = chartMaxY(enc.samples);
  const m = chartModel(enc.samples, { ...CHART, maxY });
  const parts = [];
  for (const tk of m.ticks) {
    parts.push(
      `<line x1="30" x2="${CHART.width}" y1="${tk.y}" y2="${tk.y}" stroke="#eceff1"/>`,
      `<text x="2" y="${tk.y + 3}">${tk.v}</text>`,
    );
  }
  // Time ticks every 5 minutes (local time).
  for (let t = Math.ceil(m.t0 / 300) * 300; t <= m.t1; t += 300) {
    parts.push(
      `<line x1="${m.x(t)}" x2="${m.x(t)}" y1="0" y2="${CHART.height - 20}" stroke="#f5f5f5"/>`,
      `<text x="${m.x(t) - 12}" y="${CHART.height - 4}">${formatLocalHM(t)}</text>`,
    );
  }
  for (const a of enc.alerts) {
    const t = Date.parse(a.alert_time) / 1000;
    const color = a.method === 'std' ? '#d32f2f' : '#1565c0';
    parts.push(
      `<line x1="${m.x(t)}" x2="${m.x(t)}" y1="0" y2="${CHART.height - 20}" stroke="${color}"
        stroke-dasharray="3 3"><title>Cảnh báo ${a.method} ${LEVEL_LABELS[a.level]}</title></line>`,
    );
  }
  for (const s of SERIES) {
    parts.push(
      `<path d="${m.paths[s.key]}" fill="none" stroke="${s.color}" stroke-width="1.8"/>`,
    );
  }
  const tCpa = Date.parse(enc.t_min_distance) / 1000;
  parts.push(`<circle cx="${m.x(tCpa)}" cy="${m.y(enc.min_distance_m)}" r="3.5" fill="#263238"/>`);
  parts.push(
    `<line id="cursor" x1="0" x2="0" y1="0" y2="${CHART.height - 20}" stroke="#000" stroke-width="1"/>`,
  );
  svg.innerHTML = parts.join('');
  state.chart = m;
  $('chart-legend').innerHTML =
    SERIES.map((s) => `<span><i style="background:${s.color}"></i>${s.label}</span>`).join('') +
    `<span>trục y: mét (cắt ở ${maxY} m); dự báo chỉ vẽ khi thời điểm gặp trong tầm dự báo;
      vạch đứt: cảnh báo (đỏ: chuẩn, xanh: theo luồng)</span>`;
  moveCursor();
}

function moveCursor() {
  const c = document.getElementById('cursor');
  if (!c || !state.chart) return;
  const x = state.chart.x(Math.min(Math.max(state.time, state.chart.t0), state.chart.t1));
  c.setAttribute('x1', x);
  c.setAttribute('x2', x);
}

$('chart').addEventListener('click', (ev) => {
  if (!state.chart) return;
  const rect = ev.currentTarget.getBoundingClientRect();
  const px = ((ev.clientX - rect.left) / rect.width) * CHART.width;
  const f = (px - 30) / (CHART.width - 36);
  seek(state.chart.t0 + f * (state.chart.t1 - state.chart.t0));
});

// ------------------------------------------------------------------------------ player ----
function seek(t) {
  state.time = Math.min(Math.max(t, state.t0), state.t1);
  $('slider').value = String(Math.round(state.time - state.t0));
  const enc = state.enc;
  let extra = '';
  if (enc) {
    const i = sampleIndex(enc.samples, state.time);
    if (i >= 0 && Math.abs(enc.samples.t[i] - state.time) <= 10) {
      extra = ` · cách ${formatMeters(enc.samples.dist_m[i])}`;
    }
  }
  $('clock').textContent = `${formatLocal(state.time)}${extra}`;
  moveCursor();
  draw();
}

function frame(ts) {
  if (!state.playing) return;
  const dt = state.lastFrame ? (ts - state.lastFrame) / 1000 : 0;
  state.lastFrame = ts;
  const next = state.time + dt * state.speed;
  if (next >= state.t1) {
    seek(state.t1);
    togglePlay(false);
    return;
  }
  seek(next);
  requestAnimationFrame(frame);
}

function togglePlay(on = !state.playing) {
  state.playing = on && !!state.enc;
  $('play').textContent = state.playing ? '⏸' : '▶';
  if (state.playing) {
    if (state.time >= state.t1) seek(state.t0);
    state.lastFrame = 0;
    requestAnimationFrame(frame);
  }
}

$('play').addEventListener('click', () => togglePlay());
$('speed').addEventListener('change', (e) => {
  state.speed = Number(e.target.value);
});
$('slider').addEventListener('input', (e) => seek(state.t0 + Number(e.target.value)));

// -------------------------------------------------------------------------------- list ----
function renderList() {
  const ul = $('enc-list');
  ul.innerHTML = '';
  state.items.forEach((it, i) => {
    const li = document.createElement('li');
    li.className = i === state.index ? 'active' : '';
    li.innerHTML = `
      <span class="time">${formatLocalHM(Date.parse(it.t_min_distance) / 1000)}</span>
      <span>${esc(TYPE_LABELS[it.encounter_type])} · ${formatMeters(it.min_distance_m)}
        ${it.segment ? `· ${esc(it.segment)}` : ''}</span>
      <span>${it.label ? `<span class="lbl ${esc(it.label)}">${esc(labelName(it.label))}</span>` : ''}</span>
      <span class="pair">${lvlBadge(it.risk_level_std, 'std')}${lvlBadge(it.risk_level_route, 'route')}
        ${esc(it.name_a || it.mmsi_a)} × ${esc(it.name_b || it.mmsi_b)}</span>`;
    li.addEventListener('click', () => select(i));
    ul.appendChild(li);
  });
  const n = state.items.length;
  const done = state.items.filter((x) => x.label).length;
  $('list-summary').textContent = n
    ? `${n} tình huống · đã gắn nhãn ${done}`
    : 'Không có tình huống nào khớp bộ lọc.';
}

async function loadList(ev) {
  ev?.preventDefault();
  const q = encounterQuery({
    date: $('date').value,
    days: $('days').value,
    level: $('level').value,
    type: $('type').value,
    segment: $('segment').value.trim(),
    unlabelled: $('unlabelled').checked,
  });
  setStatus('Đang tải…');
  try {
    const body = await apiGet('/api/v1/encounters', q);
    state.items = body.items.sort(
      (x, y) => Date.parse(x.t_min_distance) - Date.parse(y.t_min_distance),
    );
    state.index = -1;
    renderList();
    setStatus(`${body.count} tình huống`);
    if (state.items.length) select(0);
  } catch (err) {
    setStatus(`Lỗi: ${err.message}`, true);
  }
}

// ------------------------------------------------------------------------------ detail ----
function renderDetail() {
  const e = state.enc;
  const row = (k, v) => `<tr><td>${k}</td><td>${v}</td></tr>`;
  const vessel = (key) =>
    `<b style="color:${COLORS[key]}">${esc(e[`name_${key}`] || '?')}</b> · MMSI ${esc(
      e[`mmsi_${key}`],
    )} · ${e[`length_${key}`] ? `${Math.round(e[`length_${key}`])} m` : 'dài ?'}`;
  const alerts = e.alerts.length
    ? `<ul class="alerts">${e.alerts
        .map(
          (a) =>
            `<li>${a.method === 'std' ? 'Chuẩn' : 'Theo luồng'}: ${esc(LEVEL_LABELS[a.level])} lúc ${formatLocalHM(
              Date.parse(a.alert_time) / 1000,
            )}</li>`,
        )
        .join('')}</ul>`
    : 'không';
  $('detail').innerHTML = `<table>
    ${row('Tàu A', vessel('a'))}
    ${row('Tàu B', vessel('b'))}
    ${row('Loại', `${esc(TYPE_LABELS[e.encounter_type])} · cặp cỡ ${esc(e.size_class_pair)}`)}
    ${row('Đoạn luồng', esc(e.segment || 'ngoài hành lang'))}
    ${row('Thời gian', `${formatLocal(Date.parse(e.t_start) / 1000)} → ${formatLocalHM(Date.parse(e.t_end) / 1000)}`)}
    ${row('Gần nhất', `<b>${formatMeters(e.min_distance_m)}</b> lúc ${formatLocalHM(Date.parse(e.t_min_distance) / 1000)}`)}
    ${row('DCPA chuẩn nhỏ nhất', formatMeters(e.std_dcpa_min_m))}
    ${row('D_meet theo luồng nhỏ nhất', formatMeters(e.route_dmeet_min_m))}
    ${row('Mức', `${lvlBadge(e.risk_level_std, 'std')} ${lvlBadge(e.risk_level_route, 'route')}`)}
    ${row('TCPA khi cảnh báo', `chuẩn ${formatSeconds(e.std_tcpa_at_alert_s)} · luồng ${formatSeconds(e.route_tmeet_at_alert_s)}`)}
    ${row('Cảnh báo', alerts)}
    ${row('Xâm phạm domain', e.domain_violation_max > 0 ? `có (độ sâu ${(e.domain_violation_max * 100).toFixed(0)}%)` : 'không')}
    ${row('Hành vi tránh A', esc(avoidanceText(e.avoidance.a)))}
    ${row('Hành vi tránh B', esc(avoidanceText(e.avoidance.b)))}
    ${row('Route rơi về chuẩn', `${Math.round(e.route_fallback_share * 100)}% mẫu`)}
    ${row('Tuổi dữ liệu', formatAge(e.data_age_s))}
  </table>`;
  $('label-history').innerHTML = e.labels
    .map(
      (l) =>
        `<li><span class="lbl ${esc(l.label)}">${esc(labelName(l.label))}</span> ${esc(l.labeler)} ·
         ${formatLocal(Date.parse(l.created_at) / 1000)}${l.note ? `<br>${esc(l.note)}` : ''}</li>`,
    )
    .join('');
}

function prepareTrack(v) {
  return { ...v, t: Float64Array.from(v.t), lat: Float64Array.from(v.lat), lon: Float64Array.from(v.lon) };
}

async function select(i) {
  if (i < 0 || i >= state.items.length) return;
  togglePlay(false);
  state.index = i;
  renderList();
  $('enc-list').children[i]?.scrollIntoView({ block: 'nearest' });
  setStatus('Đang tải tình huống…');
  try {
    const e = await apiGet(`/api/v1/encounters/${state.items[i].encounter_id}`);
    state.enc = e;
    state.tracks = { a: prepareTrack(e.tracks.a), b: prepareTrack(e.tracks.b) };
    [state.t0, state.t1] = playbackWindow(e);
    $('slider').max = String(Math.round(state.t1 - state.t0));
    $('slider').disabled = false;
    $('play').disabled = false;
    encLayer.clearLayers();
    // Zoom to both vessels over the few minutes around the closest approach.
    const bounds = [];
    const tCpa = Date.parse(e.t_min_distance) / 1000;
    for (const key of ['a', 'b']) {
      const v = e.tracks[key];
      const ll = v.t.map((_, k) => [v.lat[k], v.lon[k]]);
      v.t.forEach((t, k) => {
        if (Math.abs(t - tCpa) <= ZOOM_WINDOW_S) bounds.push(ll[k]);
      });
      L.polyline(ll, { color: COLORS[key], weight: 1.5, opacity: 0.35, dashArray: '4 4' }).addTo(
        encLayer,
      );
    }
    L.circleMarker([e.lat, e.lon], { radius: 5, color: '#263238', fillOpacity: 0.9 })
      .bindTooltip(`Điểm gần nhất: ${formatMeters(e.min_distance_m)}`)
      .addTo(encLayer);
    if (bounds.length) map.fitBounds(L.latLngBounds(bounds).pad(0.1), { maxZoom: 15 });
    renderDetail();
    drawChart();
    seek(Math.max(state.t0, Date.parse(e.t_start) / 1000 - 30));
    resetLabelForm();
    setStatus(`Tình huống #${e.encounter_id}`);
  } catch (err) {
    setStatus(`Lỗi: ${err.message}`, true);
  }
}

// ------------------------------------------------------------------------------- label ----
function buildLabelChoices() {
  $('label-choices').innerHTML = LABELS.map(
    (l) =>
      `<label class="${l.key}"><input type="radio" name="label" value="${l.key}">${l.label}
        <small>(${l.hotkey})</small></label>`,
  ).join('');
  $('label-choices').addEventListener('change', updateSaveButtons);
}

function chosenLabel() {
  const r = document.querySelector('input[name=label]:checked');
  return r ? r.value : null;
}

function updateSaveButtons() {
  const ok = !!state.enc && !!chosenLabel() && $('labeler').value.trim().length > 0;
  $('save').disabled = !ok;
  $('save-next').disabled = !ok;
}

function resetLabelForm() {
  document.querySelectorAll('input[name=label]').forEach((r) => {
    r.checked = false;
  });
  $('note').value = '';
  $('label-status').textContent = '';
  updateSaveButtons();
}

async function saveLabel(goNext) {
  const label = chosenLabel();
  const labeler = $('labeler').value.trim();
  if (!state.enc || !label || !labeler) return;
  window.localStorage.setItem('pti.labeler', labeler);
  const token = $('token').value;
  if (token) window.localStorage.setItem('pti.labelToken', token);
  else window.localStorage.removeItem('pti.labelToken');
  try {
    await apiPost(
      `/api/v1/encounters/${state.enc.encounter_id}/labels`,
      { label, note: $('note').value.trim() || null, labeler },
      token ? { 'X-Label-Token': token } : {},
    );
    state.items[state.index].label = label;
    $('label-status').classList.remove('error');
    $('label-status').textContent = `Đã lưu: ${labelName(label)}`;
    renderList();
    if (goNext) {
      const j = nextIndex(state.items, state.index, (x) => !x.label);
      if (j >= 0) select(j);
      else $('label-status').textContent += ' · đã gắn nhãn hết danh sách.';
    } else {
      select(state.index);
    }
  } catch (err) {
    $('label-status').classList.add('error');
    $('label-status').textContent = `Không lưu được: ${err.message}`;
  }
}

$('label-form').addEventListener('submit', (ev) => {
  ev.preventDefault();
  saveLabel(false);
});
$('save-next').addEventListener('click', () => saveLabel(true));
$('labeler').addEventListener('input', updateSaveButtons);

document.addEventListener('keydown', (ev) => {
  const tag = ev.target.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
  const lbl = labelForHotkey(ev.key);
  if (lbl) {
    const r = document.querySelector(`input[name=label][value=${lbl}]`);
    if (r) r.checked = true;
    updateSaveButtons();
  } else if (ev.key === ' ') {
    ev.preventDefault();
    togglePlay();
  } else if (ev.key === 'n' || ev.key === 'N') {
    const j = nextIndex(state.items, state.index, (x) => !x.label);
    if (j >= 0) select(j);
  }
});

// -------------------------------------------------------------------------------- init ----
function init() {
  buildLabelChoices();
  $('labeler').value = window.localStorage.getItem('pti.labeler') || '';
  $('token').value = window.localStorage.getItem('pti.labelToken') || '';
  const p = new URLSearchParams(window.location.search);
  $('date').value = p.get('date') || localDate(new Date(Date.now() - 86400 * 1000));
  if (p.get('days')) $('days').value = p.get('days');
  if (p.has('level')) $('level').value = p.get('level');
  $('query').addEventListener('submit', loadList);
  resizeCanvas();
  loadGis();
  if (p.get('date')) loadList();
}

init();

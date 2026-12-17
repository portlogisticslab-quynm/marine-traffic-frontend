// Live map (index.html): vessels and real-time collision alerts streamed over a WebSocket,
// resynchronised over REST after every (re)connect or sequence gap. Tabs 3-4 embed the phase 4
// and 5 pages. Times are UTC internally, shown in Asia/Ho_Chi_Minh.

import { apiGet, apiPost, getToken, setToken, wsUrl } from './config.js';
import { arrowLengthPx, formatAge, formatLocal } from './playback-core.js';
import {
  CLOSE_REASON,
  LEVEL_COLOR,
  LEVEL_LABEL,
  LEVEL_RANK,
  LiveStore,
  STALE_COLOR,
  TYPE_LEGEND,
  ageStyle,
  alertMatches,
  backoffS,
  bboxParam,
  compareAlerts,
  drawCourse,
  epoch,
  formatMeet,
  segmentOf,
  stationText,
  typeGroup,
  vesselMatches,
} from './live-core.js';

const L = window.L;
const $ = (id) => document.getElementById(id);
const CENTER = [10.55, 107.02];
const ROLE_LABEL = { viewer: 'Viewer', researcher: 'Researcher', analyst: 'Analyst', admin: 'Admin' };
const ENCOUNTER_LABEL = { head_on: 'đối hướng', overtaking: 'vượt', crossing: 'cắt hướng', parallel: 'song song', converging: 'hội tụ' };
const ROLE_RANK = { viewer: 0, researcher: 1, analyst: 2, admin: 3 };

const store = new LiveStore();
const state = {
  me: { role: 'viewer', anonymous: true, map_delay_s: 0 },
  staleAfter: 180,
  hideAfter: 600,
  delayS: 0,
  alertsAllowed: false,
  ws: null,
  attempt: 0,
  syncing: false,
  resyncAgain: false,
  pending: [],
  station: null,
  segments: [], // [{code, name, geometry}]
  segCache: new Map(), // vessel_id -> [lon, lat, code]
  selected: null,
  popup: null,
  dirty: true,
  filters: { types: new Set(), minLength: null, maxLength: null, segment: '', minLevel: '' },
  showOld: false,
  onlyAlerts: false,
  tab: 'live',
};

// ------------------------------------------------------------------------------- map ----
const map = L.map('map', { zoomControl: true, preferCanvas: true, tap: true }).setView(CENTER, 12);
L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
  maxZoom: 19,
  attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
}).addTo(map);
L.control.scale({ imperial: false, position: 'bottomleft' }).addTo(map);
const gisLayer = L.layerGroup().addTo(map);
const alertLayer = L.layerGroup().addTo(map);

const SEGMENT_COLORS = ['#1565c0', '#6a1b9a', '#00838f', '#ad1457', '#4e342e'];

async function loadGis() {
  try {
    const [centerline, segments] = await Promise.all([
      apiGet('/api/v1/waterways/centerline'),
      apiGet('/api/v1/waterways/segments'),
    ]);
    L.geoJSON(centerline, {
      style: { color: '#263238', weight: 1.2, dashArray: '6 4' },
      interactive: false,
    }).addTo(gisLayer);
    const sel = $('segment-filter');
    segments.features.forEach((f, k) => {
      const p = f.properties;
      const color = SEGMENT_COLORS[k % SEGMENT_COLORS.length];
      if (p.corridor) {
        L.geoJSON(p.corridor, {
          style: { color, weight: 0.6, fillColor: color, fillOpacity: 0.06 },
          interactive: false,
        }).addTo(gisLayer);
        state.segments.push({ code: p.code, name: p.name, geometry: p.corridor });
      }
      sel.append(new Option(`${p.code} – ${p.name}`, p.code));
    });
    const b = L.geoJSON(centerline).getBounds();
    if (b.isValid()) map.fitBounds(b.pad(0.02));
  } catch (err) {
    console.warn('GIS layers', err);
  }
}

// ---------------------------------------------------------------------- vessel canvas ----
const canvas = document.createElement('canvas');
canvas.className = 'vessel-canvas';
map.getContainer().appendChild(canvas);
const ctx = canvas.getContext('2d');
let drawn = [];

function resizeCanvas() {
  const size = map.getSize();
  const dpr = window.devicePixelRatio || 1;
  canvas.width = size.x * dpr;
  canvas.height = size.y * dpr;
  canvas.style.width = `${size.x}px`;
  canvas.style.height = `${size.y}px`;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  state.dirty = true;
}

function drawVessel(x, y, course, lengthPx, color, st, selected, alerted) {
  const w = Math.max(6, lengthPx * 0.38);
  ctx.save();
  ctx.translate(x, y);
  ctx.globalAlpha = st.alpha;
  if (course == null) {
    // No heading/COG: a circle.
    ctx.beginPath();
    ctx.arc(0, 0, Math.max(4, w / 2), 0, 2 * Math.PI);
  } else {
    ctx.rotate((course * Math.PI) / 180);
    ctx.beginPath();
    ctx.moveTo(0, -lengthPx / 2);
    ctx.lineTo(w / 2, lengthPx / 2);
    ctx.lineTo(0, lengthPx * 0.3);
    ctx.lineTo(-w / 2, lengthPx / 2);
    ctx.closePath();
  }
  ctx.fillStyle = st.grey ? STALE_COLOR : color;
  ctx.fill();
  ctx.lineWidth = selected || alerted ? 2.2 : 1;
  ctx.strokeStyle = selected ? '#000' : alerted ? '#b71c1c' : 'rgba(0,0,0,0.55)';
  ctx.stroke();
  ctx.restore();
  if (st.crossed) {
    const r = Math.max(6, lengthPx / 2);
    ctx.save();
    ctx.globalAlpha = 0.8;
    ctx.strokeStyle = '#424242';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(x - r, y - r);
    ctx.lineTo(x + r, y + r);
    ctx.moveTo(x + r, y - r);
    ctx.lineTo(x - r, y + r);
    ctx.stroke();
    ctx.restore();
  }
}

function vesselSegment(v) {
  if (!state.segments.length) return null;
  const c = state.segCache.get(v.vessel_id);
  if (c && c[0] === v.lon && c[1] === v.lat) return c[2];
  const code = segmentOf(v.lon, v.lat, state.segments);
  state.segCache.set(v.vessel_id, [v.lon, v.lat, code]);
  return code;
}

function alertedVessels() {
  const ids = new Set();
  for (const a of store.alerts.values()) {
    if (a.status === 'open' && alertMatches(a, state.filters)) {
      ids.add(a.vessel_a.vessel_id);
      ids.add(a.vessel_b.vessel_id);
    }
  }
  return ids;
}

function draw() {
  const size = map.getSize();
  ctx.clearRect(0, 0, size.x, size.y);
  const zoom = map.getZoom();
  const bounds = map.getBounds().pad(0.1);
  const now = store.serverNow();
  const alerted = alertedVessels();
  const out = [];
  let visible = 0;
  let stale = 0;
  for (const v of store.vessels.values()) {
    const st = ageStyle(store.ageOf(v, now), state.staleAfter, state.hideAfter, state.showOld);
    if (!st.visible) continue;
    if (!vesselMatches(v, state.filters, vesselSegment(v))) continue;
    if (state.onlyAlerts && !alerted.has(v.vessel_id)) continue;
    if (!bounds.contains([v.lat, v.lon])) continue;
    const p = map.latLngToContainerPoint([v.lat, v.lon]);
    const len = arrowLengthPx(v.length_m, v.lat, zoom);
    drawVessel(p.x, p.y, drawCourse(v), len, typeGroup(v.ship_type).color, st,
      v.vessel_id === state.selected, alerted.has(v.vessel_id));
    out.push({ v, x: p.x, y: p.y, r: Math.max(9, len / 2) });
    visible += 1;
    if (st.state !== 'fresh') stale += 1;
  }
  drawn = out;
  $('visible').textContent = `${visible} tàu đang hiện${stale ? ` (${stale} dữ liệu cũ)` : ''}`;
  updatePopup();
}

// ----------------------------------------------------------------------------- alerts ----
function alertLabel(a) {
  return formatMeet(a.d_meet_m, a.t_meet_s);
}

function pairPositions(a) {
  const va = store.vessels.get(a.vessel_a.vessel_id);
  const vb = store.vessels.get(a.vessel_b.vessel_id);
  const pa = va ? [va.lat, va.lon] : a.position_a;
  const pb = vb ? [vb.lat, vb.lon] : a.position_b;
  return pa && pb ? [pa, pb] : null;
}

function alertAge(a) {
  const ages = [a.vessel_a, a.vessel_b]
    .map((x) => store.vessels.get(x.vessel_id))
    .filter(Boolean)
    .map((v) => store.ageOf(v));
  return ages.length ? Math.max(...ages) : a.data_age_s;
}

function vesselName(x) {
  return x.name ? x.name : `MMSI ${x.mmsi}`;
}

function renderAlerts() {
  alertLayer.clearLayers();
  const list = $('alert-list');
  list.replaceChildren();
  if (!state.alertsAllowed) {
    $('alerts-note').textContent = state.me.anonymous
      ? 'Đăng nhập (Researcher trở lên) để xem cảnh báo va chạm.'
      : 'Vai trò Viewer chỉ xem bản đồ.';
    $('alert-count').textContent = '–';
    $('alert-badge').textContent = '–';
    return;
  }
  $('alerts-note').textContent = '';
  const alerts = [...store.alerts.values()].filter((a) => alertMatches(a, state.filters)).sort(compareAlerts);
  const open = alerts.filter((a) => a.status === 'open');
  $('alert-count').textContent = String(open.length);
  $('alert-badge').textContent = String(open.length);
  $('risk-count').textContent = String(open.length);
  $('risk-count').hidden = open.length === 0;
  // Permanent D_meet/t_meet labels only when they can be read (zoomed in or few alerts).
  const permanent = map.getZoom() >= 14 || open.length <= 12;
  for (const a of alerts) {
    const color = a.status === 'open' ? LEVEL_COLOR[a.level] : '#9e9e9e';
    const pos = pairPositions(a);
    if (pos && a.status === 'open') {
      const line = L.polyline(pos, { color, weight: LEVEL_RANK[a.level] >= 3 ? 4 : 3, dashArray: LEVEL_RANK[a.level] < 2 ? '6 6' : null })
        .bindTooltip(alertLabel(a), { permanent, direction: 'center', className: `meet-label lvl-${a.level}` })
        .on('click', () => focusAlert(a.alert_id));
      line.addTo(alertLayer);
    }
    const li = document.createElement('li');
    li.className = `alert-item ${a.status} lvl-${a.level}`;
    li.tabIndex = 0;
    const age = alertAge(a);
    const old = age != null && age > state.staleAfter;
    li.innerHTML = `
      <span class="lvl" style="background:${color}">${LEVEL_LABEL[a.level] ?? a.level}</span>
      <div class="pair"><b>${escapeHtml(vesselName(a.vessel_a))}</b> ↔ <b>${escapeHtml(vesselName(a.vessel_b))}</b></div>
      <div class="meet">${alertLabel(a)}${a.route_fallback ? ' <span class="fb" title="Cả hai tàu đều không chạy dọc luồng: dùng CPA chuẩn">(std)</span>' : ''}</div>
      <div class="meta">${a.segment ?? 'ngoài luồng'} · std: ${LEVEL_LABEL[a.level_std] ?? '–'} · ${a.status === 'open' ? `mở ${formatLocal(epoch(a.opened_at)).slice(0, 8)}${LEVEL_RANK[a.level] < LEVEL_RANK.medium ? ' · đang giảm, chờ đóng' : ''}` : `đã đóng (${CLOSE_REASON[a.close_reason] ?? a.close_reason ?? ''})`}</div>
      <div class="age ${old ? 'old' : ''}">Tuổi dữ liệu: ${formatAge(age)}</div>`;
    li.addEventListener('click', () => focusAlert(a.alert_id));
    li.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') focusAlert(a.alert_id);
    });
    list.append(li);
  }
  if (!alerts.length) {
    const li = document.createElement('li');
    li.className = 'empty';
    li.textContent = 'Không có cảnh báo.';
    list.append(li);
  }
  if (state.tab === 'risk') renderRiskTable();
}

function focusAlert(id) {
  const a = store.alerts.get(id);
  if (!a) return;
  if (state.tab !== 'live') selectTab('live');
  const pos = pairPositions(a);
  if (pos) map.fitBounds(L.latLngBounds(pos).pad(0.6), { maxZoom: 16 });
  else if (a.lat != null) map.setView([a.lat, a.lon], 15);
  document.querySelectorAll('.alert-item').forEach((el) => el.classList.remove('focused'));
  if (window.matchMedia('(max-width: 900px)').matches) $('alerts-panel').classList.remove('open');
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
}

// -------------------------------------------------------------------------- risk tab ----
let riskClosed = [];

async function loadRiskTab() {
  if (!state.alertsAllowed) return;
  const minutes = Number($('risk-closed').value);
  try {
    const res = await apiGet('/api/v1/collision/current', { include_closed_minutes: minutes });
    riskClosed = res.alerts.filter((a) => a.status === 'closed');
    $('risk-note').textContent = `${res.notice} Phương pháp chính: ${res.primary_method === 'route' ? 'route-aware CPA' : 'max(route, std)'}; ngưỡng mở cảnh báo: ${LEVEL_LABEL[res.alert_min_level]}; tham số v${res.params_version}.`;
    renderRiskTable();
  } catch (e) {
    $('risk-note').textContent = `Lỗi: ${e.message}`;
  }
}

function fmtNum(x, unit = '') {
  return x == null ? '–' : `${Math.round(x)}${unit}`;
}

function fmtT(s) {
  if (s == null) return '–';
  const a = Math.abs(Math.round(s));
  return `${s < 0 ? '-' : ''}${Math.floor(a / 60)}:${String(a % 60).padStart(2, '0')}`;
}

// Open alert: current level (max so far). Closed alert: the highest level it reached, since the
// level at closing is always below the alert threshold ("Không" would read as "no risk").
function levelCell(a) {
  const badge = (lvl) => `<span class="lvl" style="background:${LEVEL_COLOR[lvl]}">${LEVEL_LABEL[lvl] ?? '–'}</span>`;
  if (a.status === 'open') return `${badge(a.level)} (max ${LEVEL_LABEL[a.max_level] ?? '–'})`;
  return `${badge(a.max_level ?? a.level)} cao nhất`;
}

function renderRiskTable() {
  const tbody = $('risk-table').querySelector('tbody');
  const live = [...store.alerts.values()];
  const ids = new Set(live.map((a) => a.alert_id));
  const rows = [...live, ...riskClosed.filter((a) => !ids.has(a.alert_id))].sort(compareAlerts);
  tbody.replaceChildren();
  for (const a of rows) {
    const tr = document.createElement('tr');
    tr.className = a.status;
    const cells = [
      a.status === 'open' ? 'Đang mở' : `Đã đóng – ${CLOSE_REASON[a.close_reason] ?? a.close_reason ?? ''}`,
      levelCell(a),
      LEVEL_LABEL[a.level_std] ?? '–',
      `${escapeHtml(vesselName(a.vessel_a))} ↔ ${escapeHtml(vesselName(a.vessel_b))}`,
      ENCOUNTER_LABEL[a.encounter_type] ?? a.encounter_type ?? '–',
      a.segment ?? '–',
      fmtNum(a.d_meet_m, ' m'),
      fmtT(a.t_meet_s),
      fmtNum(a.dcpa_m, ' m'),
      fmtT(a.tcpa_s),
      fmtNum(a.distance_m, ' m'),
      a.opened_at ? formatLocal(epoch(a.opened_at)) : '–',
      a.closed_at ? formatLocal(epoch(a.closed_at)) : '–',
      formatAge(a.status === 'open' ? alertAge(a) : a.data_age_s),
    ];
    tr.innerHTML = cells.map((c) => `<td>${c}</td>`).join('');
    tr.addEventListener('click', () => focusAlert(a.alert_id));
    tbody.append(tr);
  }
  if (!rows.length) tbody.innerHTML = '<tr><td colspan="14" class="empty">Không có cảnh báo.</td></tr>';
}

// ------------------------------------------------------------------------ vessel popup ----
function infoHtml(v) {
  const type = typeGroup(v.ship_type);
  const fmt = (x, d = 1) => (x == null ? '–' : Number(x).toFixed(d));
  const age = store.ageOf(v);
  const st = ageStyle(age, state.staleAfter, state.hideAfter, true);
  return `<div class="vessel-popup"><b>${escapeHtml(v.name || 'Không tên')}</b>
    <table>
      <tr><td>MMSI</td><td>${v.mmsi}${v.callsign ? ` · ${escapeHtml(v.callsign)}` : ''}</td></tr>
      <tr><td>Loại</td><td>${type.label}${v.ship_type != null ? ` (${v.ship_type})` : ''}</td></tr>
      <tr><td>Kích thước</td><td>${fmt(v.length_m, 0)} × ${fmt(v.beam_m, 0)} m</td></tr>
      <tr><td>Mớn nước</td><td>${fmt(v.draught_m)} m</td></tr>
      <tr><td>SOG / COG</td><td>${fmt(v.sog_kn)} kn / ${fmt(v.cog_deg, 0)}°</td></tr>
      <tr><td>Mũi tàu</td><td>${v.heading_deg != null && v.heading_deg < 360 ? `${v.heading_deg}°` : '–'}</td></tr>
      <tr><td>Đoạn luồng</td><td>${vesselSegment(v) ?? 'ngoài luồng'}</td></tr>
      <tr><td>Vị trí lúc</td><td>${formatLocal(epoch(v.pos_time))}</td></tr>
      <tr><td>Tuổi dữ liệu</td><td class="${st.state}">${formatAge(age)}</td></tr>
    </table></div>`;
}

function updatePopup() {
  if (!state.popup || state.selected == null) return;
  const v = store.vessels.get(state.selected);
  if (!v) {
    state.popup.setContent('<i>Tàu không còn dữ liệu.</i>');
    return;
  }
  state.popup.setLatLng([v.lat, v.lon]).setContent(infoHtml(v));
}

map.on('click', (e) => {
  const p = map.latLngToContainerPoint(e.latlng);
  let best = null;
  let bestD = Infinity;
  for (const d of drawn) {
    const dist = Math.hypot(d.x - p.x, d.y - p.y);
    if (dist <= d.r + 6 && dist < bestD) {
      best = d;
      bestD = dist;
    }
  }
  if (!best) return;
  state.selected = best.v.vessel_id;
  state.popup = L.popup({ autoPan: false, maxWidth: 300 })
    .setLatLng([best.v.lat, best.v.lon])
    .setContent(infoHtml(best.v))
    .openOn(map);
  state.popup.on('remove', () => {
    state.selected = null;
    state.popup = null;
    state.dirty = true;
  });
  state.dirty = true;
});

map.on('move zoom resize', () => {
  state.dirty = true;
});
map.on('resize', resizeCanvas);
map.on('zoomend', () => {
  if (state.alertsAllowed) renderAlerts();
});

// --------------------------------------------------------------------- live connection ----
function setConn(stateName, title) {
  const el = $('conn');
  el.className = `conn ${stateName}`;
  el.title = title;
}

/** Map view widened by half its size on every side (vessels just outside the view). */
function viewBbox() {
  const b = map.getBounds().pad(0.5);
  return bboxParam(b.getSouth(), b.getWest(), b.getNorth(), b.getEast(), 0);
}

async function resync() {
  state.syncing = true;
  state.pending = [];
  try {
    const [live, cur] = await Promise.all([
      apiGet('/api/v1/ais/live', { bbox: viewBbox() }),
      state.alertsAllowed ? apiGet('/api/v1/collision/current') : Promise.resolve(null),
    ]);
    store.observeServerTime(live.server_time);
    store.replaceVessels(live.vessels);
    state.staleAfter = live.stale_after_s;
    state.hideAfter = live.hide_after_s;
    state.station = live.station;
    if (cur) store.replaceAlerts(cur.alerts);
    for (const msg of state.pending) applyMessage(msg, false);
  } catch (e) {
    console.warn('resync failed', e);
    setConn('warn', `Đồng bộ lỗi: ${e.message}`);
  } finally {
    state.syncing = false;
    state.pending = [];
    state.dirty = true;
    renderAlerts();
    renderStation();
  }
  if (state.resyncAgain) {
    state.resyncAgain = false;
    resync();
  }
}

function applyMessage(msg, checkSeq = true) {
  if (checkSeq) {
    const { gap } = store.apply(msg);
    if (gap) {
      console.info('sequence gap at', msg.seq, '- resync');
      resync();
      return;
    }
  } else {
    store.apply({ ...msg, seq: undefined });
  }
  if (msg.type === 'delta') {
    state.dirty = true;
    if (msg.alerts && msg.alerts.length) renderAlerts();
  } else if (msg.type === 'snapshot') {
    state.dirty = true;
  }
}

function onMessage(ev) {
  let msg;
  try {
    msg = JSON.parse(ev.data);
  } catch {
    return;
  }
  if (msg.type === 'hello') {
    store.resetSeq();
    store.acceptSeq(msg.seq);
    store.observeServerTime(msg.server_time);
    state.staleAfter = msg.stale_after_s;
    state.hideAfter = msg.hide_after_s;
    state.delayS = msg.delay_s;
    state.alertsAllowed = msg.alerts;
    state.attempt = 0;
    renderDelay();
    setConn('on', `Trực tiếp · ${ROLE_LABEL[msg.role] ?? msg.role}`);
    resync();
    return;
  }
  if (msg.type === 'status') {
    store.apply(msg);
    state.station = msg;
    renderStation();
    return;
  }
  if (state.syncing) {
    // Keep the sequence check, apply after the snapshot (deltas are idempotent).
    if (!store.acceptSeq(msg.seq)) {
      state.resyncAgain = true; // the running snapshot may predate the lost message
      return;
    }
    state.pending.push(msg);
    return;
  }
  applyMessage(msg);
}

let reconnectTimer = null;

function connect() {
  clearTimeout(reconnectTimer);
  if (state.ws) {
    state.ws.onclose = null;
    state.ws.close();
  }
  setConn('wait', 'Đang kết nối…');
  const ws = new WebSocket(wsUrl('/api/v1/ws/live'));
  state.ws = ws;
  ws.onmessage = onMessage;
  ws.onclose = (ev) => {
    if (state.ws !== ws) return;
    if (ev.code === 4401) {
      setToken(null); // expired or revoked: continue as guest
      refreshMe();
    }
    const wait = backoffS(state.attempt++);
    setConn('off', `Mất kết nối (mã ${ev.code}); thử lại sau ${Math.round(wait)} s`);
    // Keep the map usable over REST while the stream is down.
    if (!state.syncing) resync();
    reconnectTimer = setTimeout(connect, wait * 1000);
  };
  ws.onerror = () => {
    /* onclose follows */
  };
}

document.addEventListener('visibilitychange', () => {
  // Mobile browsers freeze background tabs: reconnect right away when coming back.
  if (document.visibilityState === 'visible' && (!state.ws || state.ws.readyState > 1)) connect();
});
window.addEventListener('online', () => connect());

function renderStation() {
  $('station').textContent = stationText(state.station);
  $('station').classList.toggle('stale', state.station && state.station.state !== 'live');
}

function renderDelay() {
  const el = $('delay');
  el.hidden = !(state.delayS > 0);
  el.textContent = state.delayS > 0 ? `Bản đồ trễ ${Math.round(state.delayS / 60)} phút theo hợp đồng dữ liệu` : '';
}

// ---------------------------------------------------------------------- render loop ----
let lastAgeTick = 0;
function frame(t) {
  if (t - lastAgeTick > 1000) {
    // Ages grow every second even without messages.
    lastAgeTick = t;
    state.dirty = true;
    if (Math.floor(t / 1000) % 30 === 0) store.prune(Math.max(state.hideAfter * 3, 3600));
  }
  if (state.dirty && state.tab === 'live') {
    state.dirty = false;
    draw();
  }
  requestAnimationFrame(frame);
}

setInterval(() => {
  // Alert lines follow the vessels; labels show the latest D_meet / t_meet.
  if (state.tab === 'live' && state.alertsAllowed) renderAlerts();
}, 2000);

// ----------------------------------------------------------------------------- filters ----
function buildFilters() {
  const box = $('type-filter');
  for (const g of TYPE_LEGEND) {
    const label = document.createElement('label');
    label.className = 'chip';
    label.innerHTML = `<input type="checkbox" value="${g.key}"><i style="background:${g.color}"></i>${g.label}`;
    box.append(label);
  }
  $('legend').innerHTML = TYPE_LEGEND.map((g) => `<li><i style="background:${g.color}"></i>${g.label}</li>`).join('');
  const update = () => {
    const types = new Set([...box.querySelectorAll('input:checked')].map((i) => i.value));
    const num = (id) => {
      const v = $(id).value.trim();
      return v === '' ? null : Number(v);
    };
    state.filters = {
      types,
      minLength: num('len-min'),
      maxLength: num('len-max'),
      segment: $('segment-filter').value,
      minLevel: $('level-filter').value,
    };
    state.showOld = $('show-old').checked;
    state.onlyAlerts = $('only-alerts').checked;
    const n = types.size + (state.filters.minLength != null || state.filters.maxLength != null ? 1 : 0)
      + (state.filters.segment ? 1 : 0) + (state.filters.minLevel ? 1 : 0) + (state.onlyAlerts ? 1 : 0);
    $('filter-summary').textContent = n ? `(${n})` : '';
    state.dirty = true;
    renderAlerts();
  };
  $('filters').addEventListener('input', update);
  $('filters').addEventListener('change', update);
  $('filter-reset').addEventListener('click', () => {
    $('filters').querySelectorAll('input[type=checkbox]').forEach((i) => {
      i.checked = false;
    });
    $('len-min').value = '';
    $('len-max').value = '';
    $('segment-filter').value = '';
    $('level-filter').value = '';
    update();
  });
}

// -------------------------------------------------------------------------------- tabs ----
const NEEDS_RESEARCHER = new Set(['risk', 'analytics', 'capacity']);

function selectTab(name) {
  state.tab = name;
  document.querySelectorAll('.tabs [role=tab]').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.tab === name)));
  document.querySelectorAll('.panel').forEach((p) => p.classList.toggle('active', p.id === `tab-${name}`));
  const gated = NEEDS_RESEARCHER.has(name) && ROLE_RANK[state.me.role] < ROLE_RANK.researcher;
  $('role-gate').hidden = !gated;
  if (gated) document.querySelectorAll('.panel').forEach((p) => p.classList.remove('active'));
  const frameEl = document.querySelector(`#tab-${name} iframe`);
  if (frameEl && !gated && !frameEl.src) frameEl.src = frameEl.dataset.src;
  if (name === 'live') {
    setTimeout(() => {
      map.invalidateSize();
      state.dirty = true;
    }, 0);
  }
  if (name === 'risk' && !gated) loadRiskTab();
  if (window.location.hash !== `#${name}`) history.replaceState(null, '', `#${name}`);
}

document.querySelectorAll('.tabs [role=tab]').forEach((b) => b.addEventListener('click', () => selectTab(b.dataset.tab)));
$('risk-closed').addEventListener('change', loadRiskTab);
setInterval(() => {
  if (state.tab === 'risk') loadRiskTab();
}, 30000);

// ------------------------------------------------------------------------------- login ----
async function refreshMe() {
  try {
    state.me = await apiGet('/api/v1/auth/me');
  } catch (e) {
    if (getToken()) {
      setToken(null);
      return refreshMe();
    }
    state.me = { role: 'viewer', anonymous: true, map_delay_s: 0, error: e.message };
  }
  const t = getToken();
  $('user-label').textContent = state.me.anonymous ? `Khách (${ROLE_LABEL[state.me.role] ?? 'chưa đăng nhập'})` : `${t?.username ?? state.me.username} · ${ROLE_LABEL[state.me.role]}`;
  $('login-btn').textContent = state.me.anonymous ? 'Đăng nhập' : 'Đăng xuất';
  state.alertsAllowed = ROLE_RANK[state.me.role] >= ROLE_RANK.researcher;
  // Reload embedded pages so they pick up the new token.
  document.querySelectorAll('.panel iframe').forEach((f) => {
    if (f.src) f.src = f.dataset.src;
  });
  return state.me;
}

function openLogin() {
  $('login-error').textContent = '';
  $('login-dialog').showModal();
  $('login-user').focus();
}

$('login-btn').addEventListener('click', async () => {
  if (!state.me.anonymous) {
    setToken(null);
    await refreshMe();
    store.replaceAlerts([]);
    connect();
    selectTab(state.tab);
    return;
  }
  openLogin();
});
document.querySelectorAll('.open-login').forEach((b) => b.addEventListener('click', openLogin));
$('login-cancel').addEventListener('click', () => $('login-dialog').close());
$('login-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  try {
    const res = await apiPost('/api/v1/auth/login', {
      username: $('login-user').value,
      password: $('login-pass').value,
    });
    setToken(res);
    $('login-pass').value = '';
    $('login-dialog').close();
    await refreshMe();
    connect();
    selectTab(state.tab);
  } catch (err) {
    $('login-error').textContent = err.message.startsWith('401') ? 'Sai tên đăng nhập hoặc mật khẩu.' : `Lỗi: ${err.message}`;
  }
});

// ----------------------------------------------------------------------- mobile panel ----
$('alerts-toggle').addEventListener('click', () => $('alerts-panel').classList.toggle('open'));
$('alerts-close').addEventListener('click', () => $('alerts-panel').classList.remove('open'));

// ------------------------------------------------------------------------------- start ----
async function start() {
  resizeCanvas();
  buildFilters();
  await refreshMe();
  const initial = window.location.hash.slice(1);
  selectTab(['live', 'risk', 'analytics', 'capacity'].includes(initial) ? initial : 'live');
  loadGis();
  connect();
  requestAnimationFrame(frame);
}

start();

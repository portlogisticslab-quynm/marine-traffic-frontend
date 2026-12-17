// Traffic & capacity dashboard (phase 4). Calls only the project backend (API_BASE).
import { API_BASE, apiFetch, apiGet, authHeaders } from './config.js';
import {
  DIRECTION_LABELS,
  ENTRY_GATE,
  REASON_LABELS,
  SIZE_LABELS,
  ageText,
  colorFor,
  dailySeries,
  fmt,
  headwayBars,
  hourProfile,
  kpis,
  localLabel,
  localWindow,
  occupancySeries,
  plotlyLocal,
  sizeMix,
  toCsv,
} from './analytics-core.js';

const $ = (id) => document.getElementById(id);
const SEGMENTS = ['S1', 'S2', 'S3', 'S4'];
const SIZES = ['small', 'medium', 'large', 'very_large'];
const REASONS = ['tide', 'channel', 'berth', 'other'];
const csvData = {}; // key -> rows for the CSV buttons

const BASE_LAYOUT = {
  margin: { l: 48, r: 12, t: 8, b: 40 },
  font: { family: 'system-ui, -apple-system, Segoe UI, Roboto, sans-serif', size: 12, color: '#191919' },
  paper_bgcolor: '#ffffff',
  plot_bgcolor: '#ffffff',
  xaxis: { gridcolor: '#eeeeee', linecolor: '#cccccc', zeroline: false },
  yaxis: { gridcolor: '#eeeeee', linecolor: '#cccccc', zeroline: false, rangemode: 'tozero' },
  legend: { orientation: 'h', y: 1.12, x: 0 },
  hovermode: 'closest',
  bargap: 0.25,
};
const CONFIG = { displaylogo: false, responsive: true, modeBarButtonsToRemove: ['lasso2d', 'select2d'] };

function layout(extra = {}) {
  return {
    ...BASE_LAYOUT,
    ...extra,
    xaxis: { ...BASE_LAYOUT.xaxis, ...(extra.xaxis || {}) },
    yaxis: { ...BASE_LAYOUT.yaxis, ...(extra.yaxis || {}) },
  };
}

function plot(id, traces, extra) {
  const el = $(id);
  if (!traces.length) {
    window.Plotly.purge(el);
    el.innerHTML = '<p class="empty">Không có dữ liệu cho bộ lọc này.</p>';
    return;
  }
  // Remove the "no data" note only; clearing Plotly's own DOM would break Plotly.react.
  el.querySelector('p.empty')?.remove();
  window.Plotly.react(el, traces, layout(extra), CONFIG);
}

function setStatus(text, error = false) {
  $('status').textContent = text;
  $('status').classList.toggle('error', error);
}

function selected() {
  const segment = $('segment').value;
  return {
    segment,
    segments: segment ? [segment] : SEGMENTS,
    direction: $('direction').value,
    size: $('size').value,
    days: Number($('days').value) || 1,
    ...localWindow($('date').value, Number($('days').value) || 1),
  };
}

function renderMeta(meta, synthetic) {
  const run = meta.last_run;
  const parts = [
    `Lần chạy phân tích gần nhất: ${run ? localLabel(run.completed_at) : 'chưa có'}`,
    run ? `tham số v${run.params_version}` : '',
    `dữ liệu transit mới nhất: ${meta.last_transit_end ? localLabel(meta.last_transit_end) : '–'} ` +
      `(tuổi dữ liệu ${ageText(meta.data_age_s)})`,
  ].filter(Boolean);
  $('meta').innerHTML =
    (synthetic ? '<strong class="warn">DỮ LIỆU TỔNG HỢP (kịch bản giả lập)</strong> · ' : '') +
    parts.join(' · ') +
    ' · <em>Công cụ hỗ trợ quyết định, không thay thế VTS. Lý do chờ là suy luận.</em>';
}

function renderKpis(k, days) {
  $('k-busy').textContent = k.busiestSegment || '–';
  $('k-busy-sub').textContent = k.busiestSegment ? `${fmt(k.busiestPerDay)} lượt/ngày` : '';
  $('k-waits').textContent = String(k.waits);
  $('k-waits-sub').textContent =
    k.waits ? `P50 ${fmt(k.waitP50, 1)} h · P95 ${fmt(k.waitP95, 1)} h` : `${days} ngày`;
  $('k-uic').textContent = k.worstBlock ? `${k.worstBlock}: ${fmt(k.worstUic)}%` : '–';
  $('k-uic-sub').textContent = k.worstBlock ? `cao nhất trong ngày ${fmt(k.worstUicMax)}%` : '';
}

function renderHour(vol, segs) {
  const hours = [...Array(24).keys()];
  const traces = segs
    .filter((s) => vol.hour_of_day?.[s])
    .map((s) => ({
      type: 'scatter',
      mode: 'lines+markers',
      name: s,
      x: hours,
      y: hourProfile(vol, s),
      line: { width: 2, color: colorFor(s, SEGMENTS) },
      marker: { size: 8, color: colorFor(s, SEGMENTS), line: { width: 2, color: '#fff' } },
      hovertemplate: `${s} · %{x}h: %{y:.2f} lượt/giờ<extra></extra>`,
    }));
  csvData.hour = segs.flatMap((s) =>
    hourProfile(vol, s).map((v, h) => ({ segment: s, hour_local: h, mean_transits: v })),
  );
  plot('c-hour', traces, { xaxis: { title: 'giờ', dtick: 2 }, yaxis: { title: 'lượt/giờ' } });
}

function renderDay(vol, segs) {
  const traces = segs
    .filter((s) => vol.series?.[s])
    .map((s) => {
      const d = dailySeries(vol, s);
      return {
        type: 'scatter',
        mode: 'lines+markers',
        name: s,
        x: d.x,
        y: d.y,
        line: { width: 2, color: colorFor(s, SEGMENTS) },
        marker: { size: 8, color: colorFor(s, SEGMENTS), line: { width: 2, color: '#fff' } },
        hovertemplate: `${s} · %{x}: %{y} lượt<extra></extra>`,
      };
    });
  csvData.day = segs.flatMap((s) =>
    (vol.series?.[s] || []).map((r) => ({
      segment: s,
      date_local: plotlyLocal(r.period_start).slice(0, 10),
      n_transits: r.n_transits,
      occupancy_ratio: r.occupancy_ratio,
      mean_sog_kn: r.mean_sog_kn,
      median_headway_min: r.median_headway_min,
      n_encounters: r.n_encounters,
      n_high_risk: r.n_high_risk,
    })),
  );
  plot('c-day', traces, { yaxis: { title: 'lượt/ngày' } });
}

function renderHeadway(hw, sel) {
  const seg = sel.segment || 'S3';
  const gate = ENTRY_GATE[seg];
  $('h-headway').textContent =
    `Cổng ${gate} (đầu đoạn ${seg}): khoảng cách thời gian giữa hai tàu liên tiếp cùng chiều (phút).`;
  const dirs = sel.direction === 'all' ? ['inbound', 'outbound'] : [sel.direction];
  const traces = [];
  for (const d of dirs) {
    const b = headwayBars(hw, gate, d);
    if (!b) continue;
    traces.push({
      type: 'bar',
      name: `${DIRECTION_LABELS[d]} (TB ${fmt(b.item.median_min, 0)} ph, P10 ${fmt(b.item.p10_min, 0)} ph)`,
      x: b.labels,
      y: b.counts,
      marker: { color: colorFor(d, ['inbound', 'outbound']), line: { width: 2, color: '#fff' } },
      hovertemplate: `${DIRECTION_LABELS[d]} · %{x} phút: %{y} lượt<extra></extra>`,
    });
  }
  csvData.headway = (hw.items || []).map(({ histogram, ...rest }) => rest);
  plot('c-headway', traces, {
    barmode: 'group',
    margin: { l: 48, r: 12, t: 8, b: 70 },
    xaxis: { title: { text: 'headway (phút)', standoff: 12 }, type: 'category', tickangle: -40, automargin: true },
    yaxis: { title: 'số lượt' },
  });
}

function renderSpeed(sp, segs) {
  const classes = SIZES.filter((c) => sp.items.some((i) => i.size_class === c));
  const traces = classes.map((c) => {
    const rows = segs.map((s) => sp.items.find((i) => i.segment === s && i.size_class === c));
    return {
      type: 'bar',
      name: SIZE_LABELS[c],
      x: segs,
      y: rows.map((r) => (r ? r.mean_kn : null)),
      customdata: rows.map((r) => (r ? [r.p85_kn, r.n] : [null, 0])),
      error_y: {
        type: 'data',
        symmetric: false,
        array: rows.map((r) => (r && r.p85_kn !== null ? r.p85_kn - r.mean_kn : 0)),
        arrayminus: rows.map(() => 0),
        color: '#666666',
        thickness: 1.5,
        width: 4,
      },
      marker: { color: colorFor(c, SIZES), line: { width: 2, color: '#fff' } },
      hovertemplate: `${SIZE_LABELS[c]} · %{x}: TB %{y:.1f} kn, P85 %{customdata[0]:.1f} kn (n=%{customdata[1]})<extra></extra>`,
    };
  });
  csvData.speed = sp.items.map(({ histogram, ...rest }) => rest);
  plot('c-speed', traces, { barmode: 'group', yaxis: { title: 'kn' } });
}

function renderOccupancy(occ, segs) {
  const series = occupancySeries(occ);
  const limit = occ.params?.limit_daily_pct ?? 60;
  $('h-occ').textContent =
    `Tỷ lệ thời gian nén lịch chạy mỗi ngày / 24 h (chỉ lượt chặn block). Đường đứt: ngưỡng ${limit}% (UIC 406).`;
  const traces = segs
    .filter((s) => series[s])
    .map((s) => ({
      type: 'scatter',
      mode: 'lines+markers',
      name: s,
      x: series[s].x,
      y: series[s].y,
      customdata: series[s].observed.map((o, i) => [o, series[s].n[i]]),
      line: { width: 2, color: colorFor(s, SEGMENTS) },
      marker: { size: 8, color: colorFor(s, SEGMENTS), line: { width: 2, color: '#fff' } },
      hovertemplate: `${s} · %{x}: UIC 406 %{y:.1f}% · chiếm dụng thực %{customdata[0]:.1f}% · %{customdata[1]} lượt chặn<extra></extra>`,
    }));
  csvData.occupancy = occ.items;
  plot('c-occ', traces, {
    yaxis: { title: '%', range: [0, Math.max(limit + 10, ...traces.flatMap((t) => t.y)) * 1.05] },
    shapes: [
      {
        type: 'line', xref: 'paper', x0: 0, x1: 1, y0: limit, y1: limit,
        line: { color: '#666666', width: 1.5, dash: 'dash' },
      },
    ],
  });
}

function renderWaiting(w) {
  const reasons = REASONS.filter((r) => w.by_reason?.[r]?.n);
  const mk = (key, name, idx) => ({
    type: 'bar',
    name,
    x: reasons.map((r) => `${REASON_LABELS[r]} (n=${w.by_reason[r].n})`),
    y: reasons.map((r) => w.by_reason[r][key]),
    marker: { color: ['#257de0', '#f47230'][idx], line: { width: 2, color: '#fff' } },
    hovertemplate: `%{x} · ${name}: %{y:.2f} h<extra></extra>`,
  });
  csvData.waiting = (w.items || []).map((i) => ({
    mmsi: i.mmsi,
    vessel_name: i.vessel_name,
    destination: i.destination_area,
    wait_start_local: localLabel(i.wait_start),
    wait_end_local: localLabel(i.wait_end),
    wait_min: Math.round(i.wait_min * 10) / 10,
    draught_m: i.draught_m,
    reason_inferred: i.reason,
    tide_blocked_min: i.tide_blocked_min,
    channel_blocked_min: i.channel_blocked_min,
    free_min: i.free_min,
  }));
  plot('c-wait', reasons.length ? [mk('p50_h', 'P50', 0), mk('p95_h', 'P95', 1)] : [], {
    barmode: 'group',
    yaxis: { title: 'giờ' },
  });
}

function renderSize(vol, segs) {
  const mix = sizeMix(vol.size_mix || [], SIZES);
  const keep = mix.segments.map((s, i) => [s, i]).filter(([s]) => segs.includes(s));
  const traces = SIZES.filter((c) => keep.some(([, i]) => mix.counts[c][i] > 0)).map((c) => ({
    type: 'bar',
    name: SIZE_LABELS[c],
    x: keep.map(([s]) => s),
    y: keep.map(([, i]) => mix.counts[c][i]),
    marker: { color: colorFor(c, SIZES), line: { width: 2, color: '#fff' } },
    hovertemplate: `${SIZE_LABELS[c]} · %{x}: %{y} lượt<extra></extra>`,
  }));
  csvData.size = vol.size_mix || [];
  plot('c-size', traces, { barmode: 'stack', yaxis: { title: 'lượt' } });
}

function renderSummary(volDaily, occ, sp, days) {
  const occBy = Object.fromEntries((occ.summary || []).map((s) => [s.segment, s]));
  const rows = SEGMENTS.filter((s) => volDaily.totals?.[s] !== undefined || occBy[s]).map((s) => {
    const speed = sp.items.find((i) => i.segment === s && i.size_class === 'all');
    const o = occBy[s] || {};
    return {
      segment: s,
      transits: volDaily.totals?.[s] ?? 0,
      per_day: (volDaily.totals?.[s] ?? 0) / days,
      speed_mean_kn: speed?.mean_kn ?? null,
      speed_p85_kn: speed?.p85_kn ?? null,
      uic406_mean_pct: o.mean_uic406_pct ?? null,
      uic406_max_pct: o.max_uic406_pct ?? null,
      days_over_limit: o.days_over_limit ?? null,
      remaining_slots_per_day: o.mean_remaining_slots ?? null,
    };
  });
  csvData.summary = rows;
  $('summary').innerHTML =
    '<thead><tr><th>Đoạn</th><th>Lượt</th><th>Lượt/ngày</th><th>Tốc độ TB (kn)</th><th>P85 (kn)</th>' +
    '<th>UIC 406 TB (%)</th><th>UIC 406 max (%)</th><th>Ngày vượt ngưỡng</th><th>Slot còn/ngày</th></tr></thead><tbody>' +
    rows
      .map(
        (r) =>
          `<tr><td>${r.segment}</td><td>${r.transits}</td><td>${fmt(r.per_day)}</td><td>${fmt(r.speed_mean_kn)}</td>` +
          `<td>${fmt(r.speed_p85_kn)}</td><td>${fmt(r.uic406_mean_pct)}</td><td>${fmt(r.uic406_max_pct)}</td>` +
          `<td>${r.days_over_limit ?? '–'}</td><td>${fmt(r.remaining_slots_per_day)}</td></tr>`,
      )
      .join('') +
    '</tbody>';
}

function windowText(w) {
  if (w.minutes >= 1439) return 'cả ngày';
  const end = localLabel(w.end).slice(11);
  return `${localLabel(w.start).slice(11)}–${end === '00:00' ? '24:00' : end}`;
}

async function loadTide() {
  const date = $('tide-date').value;
  const draught = $('tide-draught').value;
  if (!date) return;
  try {
    const t = await apiGet('/api/v1/tide/windows', { date, draught });
    const levels = t.levels || [];
    const traces = [
      {
        type: 'scatter',
        mode: 'lines',
        name: 'Mực nước (m)',
        x: levels.map((l) => plotlyLocal(l.ts)),
        y: levels.map((l) => l.tide_level_m),
        line: { width: 2, color: '#257de0' },
        hovertemplate: '%{x|%H:%M}: %{y:.2f} m<extra></extra>',
      },
    ];
    const shapes = [];
    const items = t.items || [];
    for (const it of items) {
      if (it.required_tide_m <= 0 || it.open_hours >= 24) continue;
      shapes.push({
        type: 'line', xref: 'paper', x0: 0, x1: 1, y0: it.required_tide_m, y1: it.required_tide_m,
        line: { color: colorFor(it.segment, SEGMENTS), width: 1.5, dash: 'dot' },
      });
      traces.push({
        type: 'scatter', mode: 'lines', name: `${it.segment} cần ≥ ${fmt(it.required_tide_m, 2)} m`,
        x: [null], y: [null], line: { color: colorFor(it.segment, SEGMENTS), dash: 'dot', width: 2 },
        hoverinfo: 'skip',
      });
    }
    plot('c-tide', levels.length ? traces : [], { yaxis: { title: 'm (hải đồ)' }, shapes });
    csvData.tide = items.flatMap((it) =>
      it.windows.length
        ? it.windows.map((w) => ({
            segment: it.segment, draught_class_m: it.draught_class_m, required_tide_m: it.required_tide_m,
            window_start_local: localLabel(w.start), window_end_local: localLabel(w.end), minutes: w.minutes,
          }))
        : [{ segment: it.segment, draught_class_m: it.draught_class_m, required_tide_m: it.required_tide_m,
             window_start_local: '', window_end_local: '', minutes: 0 }],
    );
    $('tide-table').innerHTML =
      `<caption>Lớp mớn ≤ ${t.draught_class_m ?? '–'} m, UKC ${t.ukc_pct}% (trạm ${t.station})</caption>` +
      '<thead><tr><th>Đoạn</th><th>Cần triều ≥ (m)</th><th>Giờ mở</th><th>Cửa sổ (giờ VN)</th></tr></thead><tbody>' +
      items
        .map(
          (it) =>
            `<tr><td>${it.segment}</td><td>${fmt(it.required_tide_m, 2)}</td><td>${fmt(it.open_hours)}</td><td>${
              it.windows.length
                ? it.windows.map(windowText).join(', ')
                : 'đóng cả ngày'
            }</td></tr>`,
        )
        .join('') +
      '</tbody>';
    if (!items.length) $('tide-table').innerHTML = '<caption>Chưa có cửa sổ triều cho ngày này.</caption>';
  } catch (e) {
    $('tide-table').innerHTML = `<caption class="error">Lỗi: ${e.message}</caption>`;
  }
}

// The Excel export needs the login token, which a plain link cannot send: download via fetch.
$('xlsx').addEventListener('click', async (ev) => {
  ev.preventDefault();
  const url = $('xlsx').href;
  if (!url || url.endsWith('#')) return;
  try {
    const res = await apiFetch(url, { headers: authHeaders() });
    if (!res.ok) throw new Error(`${res.status} ${res.statusText}`);
    const blob = await res.blob();
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'traffic.xlsx';
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 10000);
  } catch (e) {
    setStatus(`Lỗi xuất Excel: ${e.message}`);
  }
});

async function load() {
  const sel = selected();
  setStatus('Đang tải…');
  const base = { start: sel.start, end: sel.end };
  $('xlsx').href = `${API_BASE}/api/v1/traffic/export.xlsx?start=${encodeURIComponent(sel.start)}&end=${encodeURIComponent(sel.end)}`;
  try {
    const dirSize = { direction: sel.direction, size_class: sel.size };
    const [vol60, vol1440, hw, sp, occ, wait] = await Promise.all([
      apiGet('/api/v1/traffic/volume', { ...base, period: 60, segment: sel.segment, ...dirSize }),
      apiGet('/api/v1/traffic/volume', { ...base, period: 1440, segment: sel.segment, ...dirSize }),
      apiGet('/api/v1/traffic/headway', { ...base, gate: ENTRY_GATE[sel.segment || 'S3'] }),
      apiGet('/api/v1/traffic/speed', {
        ...base,
        segment: sel.segment,
        direction: sel.direction === 'all' ? '' : sel.direction,
        size_class: sel.size === 'all' ? '' : sel.size,
      }),
      apiGet('/api/v1/traffic/occupancy', { ...base, segment: sel.segment }),
      apiGet('/api/v1/traffic/waiting', base),
    ]);
    const synthetic = (wait.items || []).some((i) => String(i.vessel_name || '').startsWith('SCN '));
    renderMeta(vol1440.meta, synthetic);
    renderKpis(kpis(vol1440, wait, occ, sel.days), sel.days);
    renderHour(vol60, sel.segments);
    renderDay(vol1440, sel.segments);
    renderHeadway(hw, sel);
    renderSpeed(sp, sel.segments);
    renderOccupancy(occ, sel.segments);
    renderWaiting(wait);
    renderSize(vol1440, sel.segments);
    renderSummary(vol1440, occ, sp, sel.days);
    setStatus(`${localLabel(sel.start, false)} → ${localLabel(sel.end, false)}`);
  } catch (e) {
    setStatus(`Lỗi: ${e.message}`, true);
  }
}

function download(key) {
  const rows = csvData[key] || [];
  if (!rows.length) return;
  const blob = new Blob(['﻿' + toCsv(rows)], { type: 'text/csv;charset=utf-8' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `${key}_${$('date').value}_${$('days').value}d.csv`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

function init() {
  const params = new URLSearchParams(window.location.search);
  for (const s of SEGMENTS) $('segment').insertAdjacentHTML('beforeend', `<option value="${s}">${s}</option>`);
  const today = new Date(Date.now() + 7 * 3600000);
  today.setUTCDate(today.getUTCDate() - 30);
  $('date').value = params.get('date') || today.toISOString().slice(0, 10);
  if (params.get('days')) $('days').value = params.get('days');
  $('tide-date').value = $('date').value;
  $('filters').addEventListener('submit', (e) => {
    e.preventDefault();
    load();
  });
  $('tide-form').addEventListener('submit', (e) => {
    e.preventDefault();
    loadTide();
  });
  for (const id of ['segment', 'direction', 'size']) $(id).addEventListener('change', load);
  document.querySelectorAll('button.csv').forEach((b) =>
    b.addEventListener('click', () => download(b.dataset.key)),
  );
  load();
  loadTide();
}

init();

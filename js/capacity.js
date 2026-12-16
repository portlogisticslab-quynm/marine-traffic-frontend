// Capacity simulation page (phase 5). Calls only the project backend (API_BASE).
import { apiGet, apiPost } from './config.js';
import { ageText, colorFor, fmt, localLabel } from './analytics-core.js';
import {
  LOS_COLORS,
  METRIC_LABELS,
  REASON_LABELS_SIM,
  SIZE_LABELS_SIM,
  errorBars,
  fmtCi,
  frontierSeries,
  progressText,
  scenarioGroups,
} from './capacity-core.js';

const $ = (id) => document.getElementById(id);
const SEGMENTS = ['S1', 'S2', 'S3', 'S4'];
const SIZES = ['small', 'medium', 'large', 'very_large', 'ulcv'];
const SIZE_SHORT = { small: '<100 m', medium: '100–200 m', large: '200–300 m', very_large: '300–350 m', ulcv: '≥350 m' };
let scenarios = { groups: {}, scenarios: [] };
let pollTimer = null;

const LAYOUT = {
  margin: { l: 52, r: 12, t: 8, b: 44 },
  font: { family: 'system-ui, -apple-system, Segoe UI, Roboto, sans-serif', size: 12, color: '#191919' },
  paper_bgcolor: '#ffffff',
  plot_bgcolor: '#ffffff',
  xaxis: { gridcolor: '#eeeeee', linecolor: '#cccccc', zeroline: false },
  yaxis: { gridcolor: '#eeeeee', linecolor: '#cccccc', zeroline: false, rangemode: 'tozero' },
  legend: { orientation: 'h', y: 1.12, x: 0 },
  hovermode: 'closest',
  bargap: 0.3,
};
const CONFIG = { displaylogo: false, responsive: true, modeBarButtonsToRemove: ['lasso2d', 'select2d'] };
const layout = (extra = {}) => ({
  ...LAYOUT,
  ...extra,
  xaxis: { ...LAYOUT.xaxis, ...(extra.xaxis || {}) },
  yaxis: { ...LAYOUT.yaxis, ...(extra.yaxis || {}) },
});

function status(text, error = false) {
  $('status').textContent = text;
  $('status').classList.toggle('error', error);
}

function esc(s) {
  return String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
}

function losBadge(letter) {
  if (!letter) return '–';
  return `<span class="los" style="background:${LOS_COLORS[letter] || '#666'}">${letter}</span>`;
}

function renderMeta(meta) {
  $('meta').innerHTML =
    (meta.synthetic_data ? '<strong class="warn">DỮ LIỆU TỔNG HỢP (kịch bản giả lập)</strong> · ' : '') +
    `Dữ liệu transit mới nhất: ${meta.last_transit_end ? localLabel(meta.last_transit_end) : '–'} ` +
    `(tuổi dữ liệu ${ageText(meta.data_age_s)}) · <em>${esc(
      'Kết quả mô phỏng; chỉ số rủi ro là chỉ báo xung đột tiềm năng, không phải xác suất va chạm. ' +
        'Không thay thế VTS.',
    )}</em>`;
}

// ---------------------------------------------------------------- scenarios
async function loadScenarios() {
  scenarios = await apiGet('/api/v1/capacity/scenarios');
  const sel = $('scenario');
  const keep = sel.value;
  sel.innerHTML = '';
  for (const g of scenarioGroups(scenarios)) {
    const og = document.createElement('optgroup');
    og.label = g.group;
    for (const it of g.items) {
      const o = document.createElement('option');
      o.value = it.id;
      o.textContent = it.name + (it.latest ? '' : ' (chưa chạy)');
      og.appendChild(o);
    }
    sel.appendChild(og);
  }
  if (keep) sel.value = keep;
  renderMeta(scenarios.meta);
}

function selected() {
  return scenarios.scenarios.find((s) => s.id === $('scenario').value);
}

// ---------------------------------------------------------------- overview
function renderOverview(ov) {
  const rm = ov.risk_model;
  if (!rm) {
    $('risk').textContent = 'Chưa có mô hình. Chạy: python -m app.engines.capacity risk …';
  } else {
    const rep = rm.report;
    const fam = rm.family === 'negbin' ? 'Nhị thức âm (NB2)' : 'Poisson';
    const coefs = rep[rm.family === 'negbin' ? 'negbin' : 'poisson'].coefficients;
    const od = rep.overdispersion;
    $('risk').className = '';
    $('risk').innerHTML =
      `<p class="hint">${fam} · ${rep.n_obs} quan sát (đoạn × giờ), ${rep.n_events} encounter High · ` +
      `Cameron–Trivedi p = ${fmt(od.cameron_trivedi.p_value, 3)} · Pearson χ²/df = ` +
      `${fmt(rep.poisson.pearson_dispersion, 2)}` +
      (rep.segments_without_events.length ? ` · đoạn không có sự kiện: ${rep.segments_without_events.join(', ')}` : '') +
      '</p><table class="table"><tr><th>Biến</th><th>Hệ số</th><th>KTC 95 %</th><th>IRR</th><th>p</th></tr>' +
      coefs
        .map(
          (c) =>
            `<tr><td>${esc(c.term)}</td><td>${fmt(c.coef, 3)}</td><td>[${fmt(c.ci_low, 2)}; ${fmt(c.ci_high, 2)}]</td>` +
            `<td>${fmt(c.irr, 2)}</td><td>${fmt(c.p_value, 4)}</td></tr>`,
        )
        .join('') +
      '</table>';
  }
  const v = ov.validation;
  if (!v) {
    $('validation').textContent = 'Chưa kiểm định. Chạy: python -m app.engines.capacity validate';
  } else {
    $('validation').className = '';
    const row = (r) =>
      `<tr><td>${esc(r.metric)}</td><td>${fmt(r.simulated, 2)}</td><td>${fmt(r.observed, 2)}</td>` +
      `<td class="${r.ok ? 'ok' : 'bad'}">${fmt(r.error_pct, 1)} %</td><td>${fmt(r.observed_rank, 2)}</td></tr>`;
    const tbl = (check, title) =>
      `<table class="table"><caption>${title}</caption><tr><th>Chỉ tiêu</th><th>Mô phỏng</th><th>Thực tế</th>` +
      `<th>Sai số</th><th>Vị trí quan sát</th></tr>${(check?.rows || []).map(row).join('')}</table>`;
    $('validation').innerHTML =
      `<p><strong class="${v.passed ? 'ok' : 'bad'}">${v.passed ? 'ĐẠT' : 'CHƯA ĐẠT'}</strong> (phát lại theo vết)</p>` +
      tbl(v.trace, 'Phát lại theo vết: lịch tàu đến và thời gian làm hàng thực tế') +
      tbl(v.bootstrap, 'Tái lấy mẫu (tham khảo): tàu đến và thuộc tính rút từ cửa sổ hiệu chỉnh');
  }
}

// ---------------------------------------------------------------- one run
function renderRun(run) {
  const res = run.result;
  $('run-id').textContent = `run ${run.run_id} · tham số v${run.params_version} · ${run.completed_at ? localLabel(run.completed_at) : ''}`;
  if (!res) return;
  const s = res.summary;
  $('res-title').textContent = `Kết quả: ${res.name || res.scenario}` + (res.growth && res.growth !== 1 ? ` (lưu lượng ×${res.growth})` : '');
  $('res-desc').textContent =
    `${res.description || ''} · ${res.replications} lần lặp · kỳ ${localLabel(run.period_start, false)} – ${localLabel(run.period_end, false)}`;
  $('k-thr').textContent = fmt(s.calls_served_per_day.mean, 1);
  $('k-thr-sub').textContent = `KTC 95 %: ${fmtCi(s.calls_served_per_day, 1)}`;
  $('k-wait').textContent = `${fmt(s.wait_p50_h.mean, 1)} / ${fmt(s.wait_p95_h.mean, 1)} h`;
  $('k-wait-sub').textContent = `${fmt(s.n_waits.mean, 0)} lượt chờ/tháng; ${Object.entries(s.wait_reasons)
    .map(([k, v]) => `${REASON_LABELS_SIM[k] || k} ${fmt(v.mean, 0)}`)
    .join(', ')}`;
  $('k-los').innerHTML = losBadge(s.los.system);
  $('k-los-sub').textContent = `chờ TB ${fmtCi(s.mean_wait_per_call_h, 2)} h/lượt`;
  $('k-risk').textContent = fmt(s.high_per_day_total.mean, 3);
  $('k-risk-sub').textContent = `KTC 95 %: ${fmtCi(s.high_per_day_total, 3)} · ${fmt(s.high_per_1000_passages_total.mean, 2)}/1000 lượt`;

  const sizes = SIZES.filter((k) => s.throughput_per_day[k]);
  const stats = sizes.map((k) => s.throughput_per_day[k]);
  Plotly.react(
    'c-thr',
    [
      {
        type: 'bar',
        x: sizes.map((k) => SIZE_SHORT[k] || k),
        customdata: sizes.map((k) => SIZE_LABELS_SIM[k] || k),
        y: stats.map((v) => v.mean),
        error_y: errorBars(stats),
        marker: { color: sizes.map((k) => colorFor(k, SIZES)) },
        hovertemplate: '%{customdata}: %{y:.2f} lượt/ngày<extra></extra>',
      },
    ],
    layout({ showlegend: false, yaxis: { title: 'lượt/ngày' } }),
    CONFIG,
  );
  const occ = SEGMENTS.map((k) => s.occupancy_pct[k]);
  const blk = SEGMENTS.map((k) => s.blocking_pct[k]);
  Plotly.react(
    'c-occ',
    [
      { type: 'bar', name: 'Có tàu trong đoạn', x: SEGMENTS, y: occ.map((v) => v?.mean), error_y: errorBars(occ), marker: { color: '#257de0' } },
      { type: 'bar', name: 'Bị chặn một chiều', x: SEGMENTS, y: blk.map((v) => v?.mean), error_y: errorBars(blk), marker: { color: '#f47230' } },
    ],
    layout({ yaxis: { title: '% thời gian', range: [0, 100] } }),
    CONFIG,
  );
  $('seg-table').innerHTML =
    '<caption>Theo đoạn luồng (trung bình [KTC 95 %])</caption>' +
    '<tr><th>Đoạn</th><th>Lượt qua/ngày</th><th>% có tàu</th><th>% bị chặn</th><th>LOS</th><th>Encounter High/ngày</th><th>/1000 lượt</th></tr>' +
    SEGMENTS.map(
      (k) =>
        `<tr><td>${k}</td><td>${fmtCi(s.passages_per_day[k], 1)}</td><td>${fmtCi(s.occupancy_pct[k], 1)}</td>` +
        `<td>${fmtCi(s.blocking_pct[k], 1)}</td><td>${losBadge(s.los.segments[k])}</td>` +
        `<td>${fmtCi(s.high_per_day[k], 3)}</td><td>${fmtCi(s.high_per_1000_passages[k], 2)}</td></tr>`,
    ).join('');
}

async function showRun(runId) {
  const run = await apiGet(`/api/v1/capacity/results/${runId}`);
  renderMeta(run.meta);
  if (run.status === 'running') {
    status(progressText(run));
    clearTimeout(pollTimer);
    pollTimer = setTimeout(() => showRun(runId).catch((e) => status(String(e), true)), 2000);
    return;
  }
  status(progressText(run), run.status === 'failed');
  if (run.status === 'completed') {
    renderRun(run);
    await Promise.all([loadScenarios(), loadFrontier()]);
  }
}

// ---------------------------------------------------------------- frontier
async function loadFrontier() {
  const metric = $('fr-metric').value;
  const q = { segment: $('fr-segment').value, metric };
  if ($('fr-threshold').value !== '') q.threshold = $('fr-threshold').value;
  const fr = await apiGet('/api/v1/capacity/frontier', q);
  if ($('fr-threshold').value === '') $('fr-threshold').value = fr.threshold;
  const ser = frontierSeries(fr);
  const bases = [...new Set(ser.points.map((p) => p.base))].sort();
  const traces = bases.map((b) => {
    const pts = ser.points.filter((p) => p.base === b);
    return {
      type: 'scatter',
      mode: 'markers',
      name: b,
      x: pts.map((p) => p.x),
      y: pts.map((p) => p.y),
      text: pts.map((p) => p.label),
      error_y: { type: 'data', symmetric: false, array: pts.map((p) => (p.hi ?? p.y) - p.y), arrayminus: pts.map((p) => p.y - (p.lo ?? p.y)), thickness: 1, width: 3 },
      marker: { size: pts.map((p) => (p.onFrontier ? 11 : 8)), color: colorFor(b, bases), line: { width: pts.map((p) => (p.onFrontier ? 2 : 0)), color: '#191919' } },
      hovertemplate: '%{text}<br>thông lượng %{x:.2f}<br>rủi ro %{y:.3f}<extra></extra>',
    };
  });
  traces.push({ type: 'scatter', mode: 'lines', name: 'Đường biên Pareto', x: ser.line.x, y: ser.line.y, line: { color: '#191919', dash: 'dot', width: 1.5 }, hoverinfo: 'skip' });
  const shapes = [{ type: 'line', xref: 'paper', x0: 0, x1: 1, y0: fr.threshold, y1: fr.threshold, line: { color: '#ec4647', width: 1, dash: 'dash' } }];
  if (fr.safe_capacity) {
    shapes.push({ type: 'line', yref: 'paper', y0: 0, y1: 1, x0: fr.safe_capacity.throughput, x1: fr.safe_capacity.throughput, line: { color: '#008a17', width: 1, dash: 'dash' } });
  }
  Plotly.react(
    'c-frontier',
    traces,
    layout({
      shapes,
      xaxis: { title: fr.segment ? `Lượt qua đoạn ${fr.segment} / ngày` : 'Lượt tàu cập bến / ngày' },
      yaxis: { title: METRIC_LABELS[metric] },
    }),
    CONFIG,
  );
  const sc = fr.safe_capacity;
  const scc = fr.safe_capacity_conservative;
  $('fr-safe').innerHTML = sc
    ? `Năng lực an toàn với ngưỡng ${fmt(fr.threshold, 2)}: <strong>${fmt(sc.throughput, 1)}</strong> (${esc(sc.scenario)})` +
      (scc ? ` · bảo thủ (cận trên KTC): <strong>${fmt(scc.throughput, 1)}</strong> (${esc(scc.scenario)})` : ' · bảo thủ: không điểm nào đạt')
    : `Không có điểm nào có rủi ro ≤ ${fmt(fr.threshold, 2)}.`;
  $('fr-table').innerHTML =
    '<caption>Các điểm (lần chạy gần nhất của mỗi kịch bản / mức tăng lưu lượng)</caption>' +
    '<tr><th>Điểm</th><th>Thông lượng</th><th>Rủi ro [KTC 95 %]</th><th>Chờ P95 (h)</th><th>LOS</th><th>Pareto</th></tr>' +
    (fr.points || [])
      .map((p) => {
        const ci = p[`${metric}_ci`] || [];
        return (
          `<tr><td class="left"><a href="#" data-run="${esc(p.run_id)}">${esc(p.scenario)}</a></td><td>${fmt(p.throughput, 2)}</td>` +
          `<td>${fmt(p[metric], 3)} [${fmt(ci[0], 3)}; ${fmt(ci[1], 3)}]</td><td>${fmt(p.wait_p95_h, 1)}</td>` +
          `<td>${losBadge(p.los)}</td><td>${p.on_frontier ? '●' : ''}</td></tr>`
        );
      })
      .join('');
}

// ---------------------------------------------------------------- wiring
$('run-form').addEventListener('submit', async (ev) => {
  ev.preventDefault();
  try {
    const body = { scenario: $('scenario').value, replications: Number($('reps').value) || undefined };
    if ($('growth').value) body.growth = Number($('growth').value);
    const r = await apiPost('/api/v1/capacity/simulate', body);
    status(`Đã gửi ${r.scenario} (${r.replications} lần lặp)…`);
    await showRun(r.run_id);
  } catch (e) {
    status(String(e), true);
  }
});
$('show').addEventListener('click', async () => {
  const s = selected();
  if (!s || !s.latest_run_id) {
    status('Kịch bản này chưa có lần chạy nào', true);
    return;
  }
  try {
    await showRun(s.latest_run_id);
  } catch (e) {
    status(String(e), true);
  }
});
$('scenario').addEventListener('change', () => $('show').click());
$('fr-form').addEventListener('submit', (ev) => {
  ev.preventDefault();
  loadFrontier().catch((e) => status(String(e), true));
});
['fr-segment', 'fr-metric'].forEach((id) =>
  $(id).addEventListener('change', () => {
    $('fr-threshold').value = '';
    loadFrontier().catch((e) => status(String(e), true));
  }),
);
$('fr-table').addEventListener('click', (ev) => {
  const a = ev.target.closest('a[data-run]');
  if (!a) return;
  ev.preventDefault();
  showRun(a.dataset.run).catch((e) => status(String(e), true));
});

async function init() {
  try {
    status('Đang tải…');
    await loadScenarios();
    const [ov] = await Promise.all([apiGet('/api/v1/capacity/overview'), loadFrontier()]);
    renderOverview(ov);
    const first = scenarios.scenarios.find((s) => s.latest_run_id);
    if (first) {
      $('scenario').value = first.id;
      await showRun(first.latest_run_id);
    } else {
      status('Chưa có lần mô phỏng nào');
    }
  } catch (e) {
    status(String(e), true);
  }
}
init();

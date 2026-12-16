// Pure helpers for the capacity simulation page (no DOM, no Plotly); tested with node --test.

export const SIZE_LABELS_SIM = {
  small: 'Nhỏ (<100 m)',
  medium: 'Trung bình (100–200 m)',
  large: 'Lớn (200–300 m)',
  very_large: 'Rất lớn (300–350 m)',
  ulcv: 'Siêu lớn ≥350 m (18–24k TEU)',
};
export const REASON_LABELS_SIM = {
  tide: 'Chờ triều',
  channel: 'Chờ luồng',
  berth: 'Chờ cầu bến',
  restriction: 'Hạn chế thủy văn',
  unserved: 'Chưa được phục vụ',
};
export const METRIC_LABELS = {
  per_day: 'Encounter High kỳ vọng / ngày',
  per_1000_passages: 'Encounter High kỳ vọng / 1000 lượt qua đoạn',
};
export const LOS_COLORS = {
  A: '#008a17',
  B: '#00b894',
  C: '#f2a600',
  D: '#f47230',
  E: '#ec4647',
  F: '#a1001f',
};

/** "mean [low; high]" with Vietnamese number formatting; '–' when missing. */
export function fmtCi(stat, digits = 2) {
  if (!stat || stat.mean === null || stat.mean === undefined) return '–';
  const f = (v) =>
    Number(v).toLocaleString('vi-VN', { minimumFractionDigits: digits, maximumFractionDigits: digits });
  if (stat.ci_low === null || stat.ci_low === undefined) return f(stat.mean);
  return `${f(stat.mean)} [${f(stat.ci_low)}; ${f(stat.ci_high)}]`;
}

/** Plotly error bars (asymmetric) from {mean, ci_low, ci_high} stats. */
export function errorBars(stats) {
  return {
    type: 'data',
    symmetric: false,
    array: stats.map((s) => (s && s.ci_high != null ? s.ci_high - s.mean : 0)),
    arrayminus: stats.map((s) => (s && s.ci_low != null ? s.mean - s.ci_low : 0)),
    thickness: 1.2,
    width: 4,
  };
}

/** Scenario select options grouped by scenario file: [{group, items: [{id, name}]}]. */
export function scenarioGroups(payload) {
  const byId = Object.fromEntries((payload.scenarios || []).map((s) => [s.id, s]));
  return Object.entries(payload.groups || {}).map(([group, ids]) => ({
    group,
    items: ids.filter((id) => byId[id]).map((id) => ({ id, name: byId[id].name || id, latest: byId[id].latest_run_id })),
  }));
}

/** Frontier points split into the Pareto line (sorted by throughput) and the rest. */
export function frontierSeries(fr) {
  const ids = new Set(fr.frontier || []);
  const pts = fr.points || [];
  const metric = fr.metric;
  const line = pts.filter((p) => ids.has(p.run_id)).sort((a, b) => a.throughput - b.throughput);
  return {
    line: { x: line.map((p) => p.throughput), y: line.map((p) => p[metric]), text: line.map((p) => p.scenario) },
    points: pts.map((p) => ({
      x: p.throughput,
      y: p[metric],
      lo: p[`${metric}_ci`] ? p[`${metric}_ci`][0] : null,
      hi: p[`${metric}_ci`] ? p[`${metric}_ci`][1] : null,
      label: p.scenario,
      base: String(p.scenario || '').split('@')[0],
      onFrontier: ids.has(p.run_id),
    })),
  };
}

/** Base scenario id of a sweep point ("S1@x1.4" -> "S1"). */
export function baseId(id) {
  return String(id || '').split('@')[0];
}

/** Progress text for a running simulation. */
export function progressText(run) {
  if (!run) return '';
  if (run.status === 'failed') return `Lỗi: ${run.error || 'không rõ'}`;
  if (run.status === 'completed') return 'Hoàn thành';
  const p = run.progress;
  return p ? `Đang chạy: lần lặp ${p[0]}/${p[1]}` : 'Đang chạy…';
}

/** Rows of the validation table from a check object. */
export function validationRows(check) {
  return (check?.rows || []).map((r) => ({
    metric: r.metric,
    simulated: r.simulated,
    observed: r.observed,
    error_pct: r.error_pct,
    ok: r.ok,
  }));
}

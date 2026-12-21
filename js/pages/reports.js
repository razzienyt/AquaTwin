// pages/reports.js — analytics, statistics, printable summary

import {
  getHistory,
  loadConfig as getConfig,
  status,
  classifyRisk,
  on
} from '../state.js';

import {
  createWaterChart,
  refreshWaterChart
} from '../charts.js';

import {
  fmtNum,
  fmtTime,
  fmtDateTime,
  fmtDuration,
  timeAgo,
  $,
  $$
} from '../util.js';


let chart = null;
let unsub = [];

function isUncalibrated(r) {
  return r.raw?.mode === 'DEMO' &&
         r.raw?.calibrated === false;
}

function getValidHistory() {
  return getHistory().filter(r =>
    Number.isFinite(r.level) &&
    !isUncalibrated(r)
  );
}
export function render(container) {
  container.innerHTML = `
    <div class="page">
      <div class="page-head">
        <div>
          <h2>Reports &amp; Analytics</h2>
          <div class="sub">Statistical summary of monitored water levels · Camp 1 Bridge</div>
        </div>
        <div class="btn-row">
          <button class="btn" id="btn-print">Print Report</button>
        </div>
      </div>

      <div class="note-box info">
        Threshold values shown are <strong>demonstration values</strong> pending site verification.
        Data source: ${
          status.dataSource === 'firebase' && !status.calibrated
            ? '<span class="tag sim">FIREBASE DEMO / UNCALIBRATED</span>'
            : status.mode === 'SIM'
              ? '<span class="tag sim">SIMULATED</span>'
              : '<span class="tag live">LIVE SENSOR</span>'
        }.
      </div>

      <div class="stat-row" id="report-stats"></div>

      <div class="card card-pad" style="margin-bottom:14px">
        <div class="card-title"><span>Water Level — Last 24 Hours</span></div>
        <div class="chart-wrap"><canvas id="report-chart"></canvas></div>
      </div>

      <div class="grid-2">
        <div class="card">
          <div class="card-pad"><div class="card-title"><span>Threshold Exposure</span></div><div id="exposure"></div></div>
        </div>
        <div class="card">
          <div class="card-pad"><div class="card-title"><span>Hourly Averages (last 24h)</span></div><div class="table-wrap" style="max-height:280px;overflow-y:auto"><table><thead><tr><th>Hour</th><th>Avg Level</th><th>Max</th><th>Min</th><th>Readings</th></tr></thead><tbody id="hourly-body"></tbody></table></div></div>
        </div>
      </div>
    </div>`;

  chart = createWaterChart($('#report-chart', container));
  // widen initial view to 24h
  refreshWaterChart(chart, 86400e3, 500);

  $('#btn-print', container).onclick = () => window.print();

  unsub.push(on('reading', renderStats));
  renderStats();
  renderHourly();
}

export function destroy() {
  unsub.forEach(fn => fn()); unsub = [];
  if (chart) { chart.destroy(); chart = null; }
}

function renderStats() {
  const el = $('#report-stats');
  if (!el) return;
  const cfg = getConfig();
  const hist = getValidHistory()
    .filter(r => r.t >= Date.now() - 86400e3);
  if (!hist.length) {
    el.innerHTML = `<div class="card mini-stat" style="grid-column:1/-1"><div class="v">—</div><div class="l">No readings in the last 24 hours</div></div>`;
    renderExposure([]); renderHourly();
    return;
  }
  const levels = hist.map(r => r.level);
  const min = Math.min(...levels), max = Math.max(...levels);
  const avg = levels.reduce((a, b) => a + b, 0) / levels.length;
  const warnCount = levels.filter(l => l >= cfg.warnLevel).length;
  const critCount = levels.filter(l => l >= cfg.critLevel).length;
  const spanH = (hist[hist.length - 1].t - hist[0].t) / 3600e3;

  const cards = [
    ['Current Level', `${fmtNum(status.lastReading?.level)} m`, status.lastReading ? timeAgo(status.lastReading.t) : ''],
    ['24h Average', `${fmtNum(avg)} m`, `${hist.length} readings`],
    ['24h Min / Max', `${fmtNum(min)} / ${fmtNum(max)} m`, `span ${fmtNum(max - min)} m`],
    ['Time Above Warn', `${((warnCount / hist.length) * 100).toFixed(1)}%`, `${critCount} readings CRITICAL`],
  ];
  el.innerHTML = cards.map(([l, v, s]) => `
    <div class="card mini-stat"><div class="v">${v}</div><div class="l">${l}</div><div class="stat-sub">${s}</div></div>`).join('');

  renderExposure(hist);
  renderHourly();
}

function renderExposure(hist) {
  const el = $('#exposure');
  if (!el) return;
  const cfg = getConfig();
  const sourceRows = hist.length
    ? hist
    : getValidHistory();

  const levels = sourceRows
    .filter(r => Number.isFinite(r.level))
    .map(r => r.level);
  if (!levels.length) { el.innerHTML = '<div class="stat-sub">No data.</div>'; return; }
  const warnN = levels.filter(l => l >= cfg.warnLevel && l < cfg.critLevel).length;
  const critN = levels.filter(l => l >= cfg.critLevel).length;
  const normN = levels.length - warnN - critN;
  const pct = n => ((n / levels.length) * 100).toFixed(1);
  el.innerHTML = `
    <div style="display:flex;flex-direction:column;gap:10px;margin-top:6px">
      ${[['NORMAL', normN, 'var(--success)', 'rgba(16,185,129,.14)'],
         ['WARNING', warnN, 'var(--warning)', 'rgba(250,204,21,.14)'],
         ['CRITICAL', critN, 'var(--critical)', 'rgba(239,68,68,.14)']].map(([label, n, color, bg]) => `
        <div>
          <div style="display:flex;justify-content:space-between;font-size:12px;margin-bottom:4px">
            <span style="font-weight:600">${label}</span>
            <span style="color:var(--text-2)">${n} readings · ${pct(n)}%</span>
          </div>
          <div style="height:8px;background:var(--panel);border-radius:4px;overflow:hidden">
            <div style="width:${pct(n)}%;height:100%;background:${color}"></div>
          </div>
        </div>`).join('')}
      <div class="stat-sub" style="margin-top:6px">Based on ${levels.length} recorded readings against thresholds warn=${cfg.warnLevel.toFixed(2)} m / crit=${cfg.critLevel.toFixed(2)} m.</div>
    </div>`;
}

function renderHourly() {
  const body = $('#hourly-body');
  if (!body) return;
  const hist = getValidHistory()
    .filter(r => r.t >= Date.now() - 24 * 3600e3);
  const buckets = new Map();
  hist.forEach(r => {
    const d = new Date(r.t);
    d.setMinutes(0, 0, 0);
    const k = d.getTime();
    if (!buckets.has(k)) buckets.set(k, []);
    buckets.get(k).push(r.level);
  });
  const keys = [...buckets.keys()].sort();
  body.innerHTML = keys.map(k => {
    const lv = buckets.get(k);
    const avg = lv.reduce((a, b) => a + b, 0) / lv.length;
    return `<tr><td class="mono">${fmtTime(k)}</td><td>${fmtNum(avg)} m</td><td>${fmtNum(Math.max(...lv))} m</td><td>${fmtNum(Math.min(...lv))} m</td><td>${lv.length}</td></tr>`;
  }).join('') || '<tr><td colspan="5" style="text-align:center;color:var(--text-2);padding:20px">No data yet.</td></tr>';
}

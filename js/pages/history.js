// pages/history.js — monitoring history table + export
import { getHistory, on, clearHistory, loadConfig as getConfig, status } from '../state.js';
import { fmtDateTime, fmtNum, timeAgo, $, $$ } from '../util.js';

let unsub = [];
let filterSource = 'all';   // all | live | sim
let filterRisk = 'all';     // all | normal | warning | critical
let searchText = '';
let visibleRows = [];

const RANGES = [
  ['1h', 3600e3], ['6h', 6 * 3600e3], ['24h', 86400e3], ['7d', 7 * 86400e3], ['all', null],
];
let rangeMs = 86400e3;

export function render(container) {
  container.innerHTML = `
    <div class="page">
      <div class="page-head">
        <div>
          <h2>Monitoring History</h2>
          <div class="sub">Recorded water-level readings · ${status.mode === 'SIM' ? '<span class="tag sim">SIMULATED DATA</span>' : '<span class="tag live">LIVE DATA</span>'}</div>
        </div>
        <div class="btn-row">
          <button class="btn" id="btn-export">Export CSV</button>
          <button class="btn danger" id="btn-clear">Clear History</button>
        </div>
      </div>

      <div class="card">
        <div class="card-pad" style="padding-bottom:14px">
          <div style="display:flex;gap:10px;flex-wrap:wrap;align-items:center">
            <div class="range-filters" id="hist-ranges">
              ${RANGES.map(([k, v], i) => `<button class="range-btn ${i === 2 ? 'active' : ''}" data-ms="${v ?? 'all'}">${k === 'all' ? 'All time' : 'Last ' + k}</button>`).join('')}
            </div>
            <select id="f-source" style="width:auto;padding:6px 10px;font-size:12px">
              <option value="all">All sources</option>
              <option value="live">ESP32 Live</option>
              <option value="sim">Simulated</option>
            </select>
            <select id="f-risk" style="width:auto;padding:6px 10px;font-size:12px">
              <option value="all">All risk levels</option>
              <option value="normal">Normal</option>
              <option value="warning">Warning</option>
              <option value="critical">Critical</option>
            </select>
            <input type="text" id="f-search" placeholder="Search…" style="width:160px;padding:6px 10px;font-size:12px" />
            <span class="stat-sub" id="hist-count" style="margin-left:auto"></span>
          </div>
        </div>
        <div class="table-wrap" style="max-height:calc(100vh - 320px);overflow-y:auto">
          <table>
            <thead><tr>
              <th>Timestamp</th><th>Water Level</th><th>Distance</th>
              <th>Source</th><th>Risk</th><th>Notes</th>
            </tr></thead>
            <tbody id="hist-body"></tbody>
          </table>
        </div>
      </div>
    </div>`;

  // wire filters
  $$('#hist-ranges .range-btn', container).forEach(b => {
    b.onclick = () => {
      $$('#hist-ranges .range-btn', container).forEach(x => x.classList.remove('active'));
      b.classList.add('active');
      rangeMs = b.dataset.ms === 'all' ? null : +b.dataset.ms;
      renderRows();
    };
  });
  $('#f-source', container).onchange = e => { filterSource = e.target.value; renderRows(); };
  $('#f-risk', container).onchange = e => { filterRisk = e.target.value; renderRows(); };
  $('#f-search', container).oninput = e => { searchText = e.target.value.toLowerCase(); renderRows(); };
  $('#btn-export', container).onclick = exportCsv;
  $('#btn-clear', container).onclick = () => {
    if (confirm('Delete all recorded history? This cannot be undone.')) {
      clearHistory(); renderRows();
    }
  };

  unsub.push(on('reading', () => renderRows()));
  renderRows();
}

export function destroy() { unsub.forEach(fn => fn()); unsub = []; }

function filtered() {
  const cfg = getConfig();
  const cutoff = rangeMs ? Date.now() - rangeMs : 0;
  let rows = getHistory().filter(r => r.t >= cutoff);
  if (filterSource !== 'all') rows = rows.filter(r => r.source === filterSource);
  if (filterRisk !== 'all') {
    rows = rows.filter(r => {
      const lvl = r.level >= cfg.critLevel ? 'critical' : r.level >= cfg.warnLevel ? 'warning' : 'normal';
      return lvl === filterRisk;
    });
  }
  if (searchText) {
    rows = rows.filter(r =>
      fmtDateTime(r.t).toLowerCase().includes(searchText) ||
      r.source.includes(searchText) ||
      String(r.level).includes(searchText));
  }
  return rows;
}

function renderRows() {
  const body = $('#hist-body');
  if (!body) return;
  const cfg = getConfig();
  const rows = filtered().slice(-800).reverse(); // newest first, cap render
  visibleRows = rows;

  $('#hist-count').textContent = `${rows.length} reading${rows.length === 1 ? '' : 's'} shown`;

  body.innerHTML = rows.map(r => {
    const risk = r.level >= cfg.critLevel ? 'critical' : r.level >= cfg.warnLevel ? 'warning' : 'normal';
    const riskStyle = risk === 'critical'
      ? 'background:rgba(239,68,68,.14);color:var(--critical)'
      : risk === 'warning'
        ? 'background:rgba(250,204,21,.14);color:var(--warning)'
        : 'background:rgba(16,185,129,.14);color:var(--success)';
    const note = r.source === 'sim' && r.raw
      ? `rain:${['low','mod','heavy'][r.raw.rainfall] ?? '?'} flow:${['low','mod','high'][r.raw.flow] ?? '?'}`
      : '';
    return `<tr>
      <td class="mono">${fmtDateTime(r.t)}</td>
      <td><strong>${fmtNum(r.level)} m</strong></td>
      <td>${fmtNum(r.distance * 100, 1)} cm</td>
      <td><span class="tag ${r.source === 'live' ? 'live' : 'sim'}">${r.source === 'live' ? 'ESP32' : 'SIM'}</span></td>
      <td><span class="tag" style="${riskStyle}">${risk.toUpperCase()}</span></td>
      <td class="stat-sub">${note}</td>
    </tr>`;
  }).join('') || `<tr><td colspan="6" style="text-align:center;color:var(--text-2);padding:30px">No readings match the current filters.</td></tr>`;
}

function exportCsv() {
  const cfg = getConfig();
  const rows = filtered();
  const header = 'timestamp_iso,water_level_m,distance_cm,source,risk';
  const lines = [header];
  rows.forEach(r => {
    const risk = r.level >= cfg.critLevel ? 'critical' : r.level >= cfg.warnLevel ? 'warning' : 'normal';
    lines.push(`${new Date(r.t).toISOString()},${r.level.toFixed(4)},${(r.distance * 100).toFixed(1)},${r.source},${risk}`);
  });
  const blob = new Blob([lines.join('\n')], { type: 'text/csv' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `aquatwin_history_${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}.csv`;
  a.click();
  URL.revokeObjectURL(a.href);
}

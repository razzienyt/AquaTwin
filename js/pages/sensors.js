// pages/sensors.js — sensor management, calibration, reading logs
import { status, loadConfig as getConfig, on, getHistory } from '../state.js';
import { updateConfig } from '../dataSource.js';
import { fmtDateTime, fmtNum, timeAgo, $, $$ } from '../util.js';

let unsub = [];
let logRows = [];

export function render(container) {
  container.innerHTML = `
    <div class="page">
      <div class="page-head">
        <div>
          <h2>Sensor Management</h2>
          <div class="sub">Ultrasonic water-level sensor node · connection monitoring &amp; calibration</div>
        </div>
        <span class="chip ${status.esp32 === 'online' ? 'ok' : status.esp32 === 'unconfigured' ? 'info' : 'bad'}" id="sensor-status-chip">
          <span class="dot"></span>${status.esp32 === 'online' ? 'ESP32 ONLINE' : status.esp32 === 'unconfigured' ? 'SIMULATION ONLY' : 'ESP32 OFFLINE'}
        </span>
      </div>

      <div class="grid-2" style="grid-template-columns: 400px 1fr; align-items:start">
        <div style="display:flex;flex-direction:column;gap:14px">
          <div class="card card-pad" id="sensor-detail"></div>
          <div class="card card-pad" id="calibration"></div>
        </div>
        <div class="card">
          <div class="card-pad" style="padding-bottom:10px">
            <div class="card-title"><span>Latest Sensor Reading Logs</span>
              <span class="stat-sub" id="log-count"></span>
            </div>
          </div>
          <div class="table-wrap" style="max-height:420px;overflow-y:auto">
            <table>
              <thead><tr><th>Time</th><th>Distance</th><th>Level</th><th>Source</th><th>Raw Payload</th></tr></thead>
              <tbody id="log-body"></tbody>
            </table>
          </div>
        </div>
      </div>
    </div>`;

  renderDetail();
  renderCalibration();
  renderLogs();

  unsub.push(
    on('reading', () => { renderLogs(); renderDetail(); }),
    on('status', () => { renderDetail(); renderLogs(); }),
    on('config', () => { renderDetail(); renderCalibration(); renderLogs(); }),
  );
}

export function destroy() { unsub.forEach(fn => fn()); unsub = []; }

function renderDetail() {
  const cfg = getConfig();
  const el = $('#sensor-detail');
  if (!el) return;
  const r = status.lastReading;
  const online = status.esp32 === 'online';

  el.innerHTML = `
    <div class="card-title"><span>Sensor Node</span><span class="tag ${online ? 'live' : 'sim'}">${online ? 'LIVE' : 'SIM'}</span></div>
    <div style="display:flex;align-items:center;gap:12px;margin-bottom:14px">
      <div style="width:42px;height:42px;border-radius:10px;background:rgba(0,184,255,.12);display:flex;align-items:center;justify-content:center">
        <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="#00B8FF" stroke-width="2" stroke-linecap="round"><path d="M12 22v-4"/><path d="M12 6V2"/><circle cx="12" cy="12" r="3"/><path d="m4.9 4.9 2.1 2.1"/><path d="m17 7 2.1-2.1"/><path d="M2 12h4"/><path d="M18 12h4"/><path d="m4.9 19.1 2.1-2.1"/><path d="m17 17 2.1 2.1"/></svg>
      </div>
      <div>
        <div style="font-weight:700">${cfg.sensorName}</div>
        <div class="stat-sub mono">${cfg.sensorId} · ${cfg.sensorType}</div>
      </div>
    </div>
    <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px">
      ${[
        ['Status', online ? '<span style="color:var(--success)">Connected</span>' : '<span style="color:var(--warning)">Simulation</span>'],
        ['Distance', status.lastDistance !== null ? fmtNum(status.lastDistance * 100, 1) + ' cm' : '—'],
        ['Water Level', r ? fmtNum(r.level) + ' m' : '—'],
        ['Last Comm', status.lastReadingAt ? timeAgo(status.lastReadingAt) : '—'],
        ['Ref Height', cfg.refHeight.toFixed(2) + ' m'],
        ['Valid Range', `${(cfg.minDistance*100).toFixed(0)}–${(cfg.maxDistance*100).toFixed(0)} cm`],
      ].map(([l, v]) => `
        <div style="background:var(--panel);border:1px solid var(--border);border-radius:8px;padding:9px 12px">
          <div class="stat-sub" style="margin-bottom:3px">${l}</div>
          <div style="font-weight:600;font-size:14px">${v}</div>
        </div>`).join('')}
    </div>
    <div class="stat-sub" style="margin-top:12px">
      Formula: <span class="mono">Level = Ref Height (${cfg.refHeight.toFixed(2)} m) − Distance</span>
    </div>`;
}

function renderCalibration() {
  const cfg = getConfig();
  const el = $('#calibration');
  if (!el) return;
  el.innerHTML = `
    <div class="card-title"><span>Calibration</span></div>
    <div class="field" style="margin-bottom:12px">
      <label>Sensor Reference Height (m)</label>
      <div class="input-suffix"><input type="number" id="cal-ref" step="0.01" min="0.5" max="20" value="${cfg.refHeight}"><span class="suffix">m</span></div>
      <div class="hint">Mounting height of the ultrasonic sensor above the water-level datum. Measure on site before relying on live values.</div>
    </div>
    <div class="form-grid" style="grid-template-columns:1fr 1fr">
      <div class="field">
        <label>Min Distance (m)</label>
        <input type="number" id="cal-min" step="0.01" value="${cfg.minDistance}">
      </div>
      <div class="field">
        <label>Max Distance (m)</label>
        <input type="number" id="cal-max" step="0.01" value="${cfg.maxDistance}">
      </div>
    </div>
    <button class="btn primary" id="cal-save" style="margin-top:14px;width:100%">Save Calibration</button>
    <div class="stat-sub" id="cal-msg" style="margin-top:8px"></div>`;

  $('#cal-save', el).onclick = () => {
    const ref = parseFloat($('#cal-ref', el).value);
    const min = parseFloat($('#cal-min', el).value);
    const max = parseFloat($('#cal-max', el).value);
    if ([ref, min, max].some(Number.isNaN) || min < 0 || max <= min || ref <= max) {
      $('#cal-msg', el).innerHTML = '<span style="color:var(--critical)">Invalid values — check ranges.</span>';
      return;
    }
    updateConfig({ refHeight: ref, minDistance: min, maxDistance: max });
    $('#cal-msg', el).innerHTML = '<span style="color:var(--success)">Calibration saved.</span>';
  };
}

function renderLogs() {
  const body = $('#log-body');
  if (!body) return;
  const rows = getHistory().slice(-60).reverse();
  $('#log-count').textContent = `${rows.length} recent`;
  body.innerHTML = rows.map(r => `
    <tr>
      <td class="mono">${fmtDateTime(r.t)}</td>
      <td>${fmtNum(r.distance * 100, 1)} cm</td>
      <td>${fmtNum(r.level)} m</td>
      <td><span class="tag ${r.source === 'live' ? 'live' : 'sim'}">${r.source === 'live' ? 'ESP32' : 'SIM'}</span></td>
      <td class="mono stat-sub" style="max-width:220px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap" title='${JSON.stringify(r.raw)}'>${JSON.stringify(r.raw)}</td>
    </tr>`).join('') ||
    '<tr><td colspan="5" style="text-align:center;color:var(--text-2);padding:24px">No readings yet.</td></tr>';
}

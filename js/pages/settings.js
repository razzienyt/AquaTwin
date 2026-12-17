// pages/settings.js — system configuration
import { loadConfig as getConfig, on, clearHistory, getHistory } from '../state.js';
import { updateConfig } from '../dataSource.js';
import { status } from '../state.js';
import { fmtNum, $, $$ } from '../util.js';

let unsub = [];

export function render(container) {
  const cfg = getConfig();
  container.innerHTML = `
    <div class="page">
      <div class="page-head">
        <div>
          <h2>System Settings</h2>
          <div class="sub">ESP32 integration, flood thresholds, and data management</div>
        </div>
        <button class="btn primary" id="btn-save">Save Settings</button>
      </div>

      <div class="note-box">
        ⚠ Flood thresholds and the sensor reference height below are <strong>demonstration values</strong>.
        Do not treat them as site-verified flood safety limits — establish real thresholds with
        appropriate hydrological survey and authoritative guidance for Camp 1 Bridge.
      </div>

      <div class="form-grid">
        <div class="card card-pad">
          <div class="card-title"><span>ESP32 / Sensor Endpoint</span></div>
          <div class="field" style="margin-bottom:14px">
            <label>ESP32 Base URL</label>
            <input type="url" id="set-esp32" placeholder="http://192.168.1.50" value="${cfg.esp32Url}">
            <div class="hint">Device must serve JSON at <span class="mono">{url}/data</span> e.g. <span class="mono">{"distance_cm": 123.4}</span>. Leave empty to force simulation mode.</div>
          </div>
          <div class="form-grid" style="grid-template-columns:1fr 1fr">
            <div class="field">
              <label>Poll Interval (ms)</label>
              <input type="number" id="set-poll" min="1000" max="60000" step="500" value="${cfg.pollIntervalMs}">
            </div>
            <div class="field">
              <label>Sensor ID</label>
              <input type="text" id="set-sensorid" value="${cfg.sensorId}">
            </div>
          </div>
          <div class="field" style="margin-top:14px">
            <label>Sensor Name</label>
            <input type="text" id="set-sensorname" value="${cfg.sensorName}">
          </div>
          <div class="field" style="margin-top:14px">
            <label>Sensor Type</label>
            <input type="text" id="set-sensortype" value="${cfg.sensorType}">
          </div>
        </div>

        <div style="display:flex;flex-direction:column;gap:14px">
          <div class="card card-pad">
            <div class="card-title"><span>Flood Thresholds</span><span class="tag info">DEMO</span></div>
            <div class="form-grid" style="grid-template-columns:1fr 1fr">
              <div class="field">
                <label>Warning Level (m)</label>
                <div class="input-suffix"><input type="number" id="set-warn" step="0.01" min="0" value="${cfg.warnLevel}"><span class="suffix">m</span></div>
              </div>
              <div class="field">
                <label>Critical Level (m)</label>
                <div class="input-suffix"><input type="number" id="set-crit" step="0.01" min="0" value="${cfg.critLevel}"><span class="suffix">m</span></div>
              </div>
            </div>
            <div class="field" style="margin-top:14px">
              <label>Simulation Base Level (m)</label>
              <div class="input-suffix"><input type="number" id="set-base" step="0.01" min="0" value="${cfg.simBaseLevel}"><span class="suffix">m</span></div>
              <div class="hint">Equilibrium water level used by the simulation engine.</div>
            </div>
          </div>

          <div class="card card-pad">
            <div class="card-title"><span>Data Management</span></div>
            <div class="stat-sub" style="margin-bottom:12px">${getHistory().length} readings stored locally (${(JSON.stringify(getHistory()).length / 1024).toFixed(0)} KB).</div>
            <div class="btn-row">
              <button class="btn danger" id="btn-clear-history">Clear All History</button>
            </div>
          </div>

          <div class="card card-pad">
            <div class="card-title"><span>About AquaTwin</span></div>
            <div class="stat-sub" style="line-height:1.7">
              AquaTwin v1.0 — Digital Twin-based water level monitoring &amp; flood risk assessment.<br/>
              Capstone project · Camp 1 Bridge.<br/>
              Architecture: ESP32 + ultrasonic sensor → Wi-Fi → REST → this dashboard → 3D digital twin.
            </div>
          </div>
        </div>
      </div>
    </div>`;

  $('#btn-save', container).onclick = () => {
    const warn = parseFloat($('#set-warn', container).value);
    const crit = parseFloat($('#set-crit', container).value);
    const base = parseFloat($('#set-base', container).value);
    if ([warn, crit, base].some(Number.isNaN) || crit <= warn) {
      alert('Invalid thresholds: critical level must be greater than warning level.');
      return;
    }
    updateConfig({
      esp32Url: $('#set-esp32', container).value.trim(),
      pollIntervalMs: Math.max(1000, +$('#set-poll', container).value || 3000),
      sensorId: $('#set-sensorid', container).value.trim() || 'SN-AQ-001',
      sensorName: $('#set-sensorname', container).value.trim() || 'Ultrasonic Water Level Sensor',
      sensorType: $('#set-sensortype', container).value.trim() || 'Ultrasonic',
      warnLevel: warn,
      critLevel: crit,
      simBaseLevel: base,
    });
    const btn = $('#btn-save', container);
    btn.textContent = 'Saved ✓';
    setTimeout(() => btn.textContent = 'Save Settings', 1500);
  };

  $('#btn-clear-history', container).onclick = () => {
    if (confirm('Delete ALL recorded readings? This cannot be undone.')) {
      clearHistory();
      render(container); // refresh count
    }
  };
}

export function destroy() { unsub.forEach(fn => fn()); unsub = []; }

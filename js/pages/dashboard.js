
// pages/dashboard.js — main monitoring overview

import {
  status, loadConfig as getConfig, classifyRisk, getHistory, on,
} from '../state.js';

import { createWaterChart, refreshWaterChart } from '../charts.js';

import {
  startSim, pauseSim, resumeSim, resetSim,
  setRainfall, setFlow, setDuration,
} from '../dataSource.js';

import {
  fmtTime, fmtNum, timeAgo, fmtDuration, clamp, $, $$
} from '../util.js';

const RAIN_LABELS = ['Low', 'Moderate', 'Heavy'];
const FLOW_LABELS = ['Low', 'Moderate', 'High'];
const DURATIONS = [1, 5, 15, 30];

let chart = null;
let chartRange = 3600e3;
let unsub = [];
let pageContainer = null;

// ---------------- render ----------------

export function render(container) {
  pageContainer = container;

  // Clean up old subscriptions if dashboard is rendered again.
  unsub.forEach(fn => fn());
  unsub = [];

  if (chart) {
    chart.destroy();
    chart = null;
  }

  container.innerHTML = `
    <div class="page">
      <div id="status-banner" class="status-banner"></div>

      <div class="cards-grid">
        <div class="card stat-card" id="card-level"></div>
        <div class="card stat-card" id="card-risk"></div>
        <div class="card stat-card" id="card-ultrasonic"></div>
        <div class="card stat-card" id="card-esp32"></div>
        <div class="card stat-card" id="card-lastupdate"></div>
      </div>

      <div class="grid-2">
        <div class="card card-pad">
          <div class="card-title">
            <span>Real-Time Water Level Monitoring</span>
            <span class="live-dot ${status.mode === 'SIM' ? 'sim' : ''}" id="chart-source">
              ${status.mode === 'SIM' ? 'SIMULATED DATA' : 'LIVE SENSOR DATA'}
            </span>
          </div>

          <div class="range-filters" id="range-filters">
            <button class="range-btn" data-range="3600000">Last hour</button>
            <button class="range-btn" data-range="86400000">Last 24 hours</button>
            <button class="range-btn" data-range="604800000">Last 7 days</button>
          </div>

          <div class="chart-wrap">
            <canvas id="level-chart"></canvas>
          </div>
        </div>

        <div style="display:flex;flex-direction:column;gap:14px;">
          <div class="card card-pad" id="gauge-card"></div>
          <div class="card card-pad" id="env-card"></div>
        </div>
      </div>
    </div>
  `;

  chart = createWaterChart($('#level-chart', container));

  wireRangeFilters(container);
  renderEnvControls();
  renderGauge();
  refreshAll();

  unsub.push(
    on('reading', refreshAll),
    on('status', refreshAll),
    on('sim-ctl', refreshEnvControls),
    on('config', () => {
      renderGauge();
      refreshAll();
    })
  );
}

// ---------------- destroy ----------------

export function destroy() {
  unsub.forEach(fn => fn());
  unsub = [];

  if (chart) {
    chart.destroy();
    chart = null;
  }

  pageContainer = null;
}

// ---------------- helper ----------------

function getPageElement(selector) {
  if (!pageContainer || !pageContainer.isConnected) return null;
  return $(selector, pageContainer);
}

// ---------------- banner ----------------

function renderBanner() {
  const el = getPageElement('#status-banner');
  if (!el) return;

  const cfg = getConfig();
  const mode = status.mode;

  const isFirebaseDemo =
    status.dataSource === 'firebase' &&
    status.calibrated === false;

  const firebaseOnline = status.firebase === 'online';
  const espOnline = status.esp32 === 'online';
  const hasReading = !!status.lastReadingAt;

  const fresh = hasReading &&
    (Date.now() - status.lastReadingAt) < 20000;

  let modeChip;

  if (isFirebaseDemo) {
    modeChip = `
      <span class="chip warn">
        <span class="dot"></span>
        DEMO / UNCALIBRATED DATA
      </span>
    `;
  } else if (mode === 'LIVE') {
    modeChip = `
      <span class="chip ok">
        <span class="dot"></span>
        LIVE SENSOR DATA
      </span>
    `;
  } else {
    modeChip = `
      <span class="chip warn">
        <span class="dot"></span>
        SIMULATION MODE — DEMO DATA
      </span>
    `;
  }

  const connectionChip = isFirebaseDemo
    ? `
      <span class="chip ${firebaseOnline ? 'ok' : 'bad'}">
        <span class="dot"></span>
        FIREBASE ${firebaseOnline ? 'CONNECTED' : 'OFFLINE'}
      </span>
    `
    : `
      <span class="chip ${espOnline ? 'ok' : 'bad'}">
        <span class="dot"></span>
        ESP32 ${
          espOnline
            ? 'CONNECTED'
            : status.esp32 === 'unconfigured'
              ? 'NOT CONFIGURED'
              : 'OFFLINE'
        }
      </span>
    `;

  el.innerHTML = `
    <div>
      <div class="sys-name">AquaTwin System Status</div>
      <div class="sys-sub">
        Camp 1 Bridge · ${cfg.sensorId} · ${cfg.sensorName}
      </div>
    </div>

    <div class="banner-chips">
      ${connectionChip}

      <span class="chip ${hasReading ? (fresh ? 'ok' : 'warn') : 'bad'}">
        <span class="dot"></span>
        SENSOR ${
          hasReading
            ? (fresh ? 'STREAMING' : 'STALE')
            : 'NO DATA'
        }
      </span>

      <span class="chip info">
        <span class="dot"></span>
        LAST UPDATE ${
          hasReading
            ? timeAgo(status.lastReadingAt).toUpperCase()
            : '—'
        }
      </span>

      ${modeChip}
    </div>
  `;
}

// ---------------- cards ----------------

function renderCards() {
  const cfg = getConfig();
  const r = status.lastReading;

  const isFirebaseDemo =
    status.dataSource === 'firebase' &&
    status.calibrated === false;

  const level = isFirebaseDemo
    ? null
    : (r ? r.level : null);

  const risk = isFirebaseDemo
    ? 'uncalibrated'
    : classifyRisk(
        level,
        cfg.warnLevel,
        cfg.critLevel
  );

  // Card 1: Water level

  const hist = getHistory();
  const prev = hist.length >= 2
    ? hist[hist.length - 2].level
    : null;

  let deltaHtml = '<span class="warn">no previous reading</span>';
  let trend = '';

  if (prev !== null && level !== null) {
    const d = level - prev;

    const arrow = d > 0.001
      ? '↑'
      : d < -0.001
        ? '↓'
        : '→';

    const cls = d > 0.001
      ? 'up'
      : d < -0.001
        ? 'down'
        : '';

    deltaHtml = `
      <span class="${cls}">
        ${arrow} ${fmtNum(Math.abs(d))} m
      </span>
      from previous reading
    `;

    trend = d > 0.001
      ? 'Rising'
      : d < -0.001
        ? 'Falling'
        : 'Stable';
  }

  const cardLevel = getPageElement('#card-level');

  if (cardLevel) {
    cardLevel.innerHTML = `
      <div class="stat-label">
        Current Water Level
        ${
          isFirebaseDemo
            ? '<span class="tag sim">DEMO / UNCALIBRATED</span>'
            : status.mode === 'SIM'
              ? '<span class="tag sim">Sim</span>'
              : ''
        }
      </div>

      <div class="stat-value">
        ${fmtNum(level)}<span class="unit">m</span>
      </div>

      <div class="stat-sub">${deltaHtml}</div>

      <div class="stat-sub">
        Trend: <strong>${trend || '—'}</strong>
      </div>
    `;
  }

  // Card 2: Flood risk

const alertMap = {
  normal: 'Alert Level 0 — Normal',
  warning: 'Alert Level 1 — Warning',
  critical: 'Alert Level 2 — CRITICAL',
  uncalibrated: 'Official flood risk classification unavailable.'
};

const cardRisk = getPageElement('#card-risk');

if (cardRisk) {
  cardRisk.innerHTML = `
    <div class="stat-label">Flood Risk Status</div>

    <div>
      <span class="risk-pill ${risk}">
        <span class="dot"></span>
        ${risk === 'uncalibrated' ? 'NOT CALIBRATED' : risk.toUpperCase()}
      </span>
    </div>

    <div class="stat-sub">${alertMap[risk]}</div>

    ${
      isFirebaseDemo
        ? '<div class="stat-sub">DEMO / UNCALIBRATED DATA</div>'
        : `
          <div class="stat-sub">
            Warn ≥ ${cfg.warnLevel.toFixed(2)} m ·
            Crit ≥ ${cfg.critLevel.toFixed(2)} m
          </div>
        `
    }
  `;
}
  // Card 3: Ultrasonic sensor

const distOk = status.lastDistance !== null;

const cardUltrasonic = getPageElement('#card-ultrasonic');

if (cardUltrasonic) {
  cardUltrasonic.innerHTML = `
    <div class="stat-label">
      Ultrasonic Sensor
      ${
        isFirebaseDemo
          ? '<span class="tag sim">DEMO</span>'
          : ''
      }
    </div>

    <div class="stat-value" style="font-size:20px">
      ${distOk ? 'OK' : '—'}
    </div>

    <div class="stat-sub">
      Distance:
      <strong>
        ${
          distOk
            ? fmtNum(status.lastDistance * 100, 1) + ' cm'
            : '—'
        }
      </strong>
    </div>

    <div class="stat-sub">
      Comm:
      <strong>
        ${
          isFirebaseDemo
            ? 'FIREBASE DEMO LINK'
            : status.mode === 'LIVE'
              ? 'LIVE LINK'
              : 'SIMULATED'
        }
      </strong>
    </div>

    ${
      isFirebaseDemo
        ? '<div class="stat-sub">Distance reading is uncalibrated.</div>'
        : ''
    }
  `;
}

  // Card 4: ESP32 / Firebase connection

const connectionOnline = isFirebaseDemo
  ? status.firebase === 'online'
  : status.esp32 === 'online';

const connectionLabel = isFirebaseDemo
  ? (connectionOnline ? 'Firebase Connected' : 'Firebase Offline')
  : status.esp32 === 'online'
    ? 'Connected'
    : status.esp32 === 'unconfigured'
      ? 'Not configured'
      : status.esp32 === 'connecting'
        ? 'Connecting…'
        : 'Disconnected';

const cardEsp32 = getPageElement('#card-esp32');

if (cardEsp32) {
  cardEsp32.innerHTML = `
    <div class="stat-label">
      ${isFirebaseDemo ? 'Firebase Connection' : 'ESP32 Connection'}
    </div>

    <div class="stat-value"
      style="font-size:20px;color:${
        connectionOnline
          ? 'var(--success)'
          : 'var(--critical)'
      }">
      ${connectionLabel}
    </div>

    <div class="stat-sub">
      ${
        isFirebaseDemo
          ? 'Source: Firebase Realtime Database'
          : `Endpoint: <span class="mono">${cfg.esp32Url || 'not set'}</span>`
      }
    </div>

    <div class="stat-sub">
      Last comm:
      <strong>
        ${status.lastReadingAt ? timeAgo(status.lastReadingAt) : '—'}
      </strong>
    </div>

    ${
      isFirebaseDemo
        ? '<div class="stat-sub">DEMO / UNCALIBRATED</div>'
        : ''
    }
  `;
}

  // Card 5: Last update

  const age = status.lastReadingAt
    ? Date.now() - status.lastReadingAt
    : null;

  const staleLimit = (
    status.mode === 'LIVE' ||
    status.dataSource === 'firebase'
  )
    ? Math.max(20000, cfg.pollIntervalMs * 4)
    : 15000;

  const fresh = age !== null &&
    age < staleLimit &&
    !(status.mode === 'SIM' && status.sim.paused);

  const cardLastUpdate = getPageElement('#card-lastupdate');

  if (cardLastUpdate) {
    cardLastUpdate.innerHTML = `
      <div class="stat-label">Last Sensor Update</div>

      <div class="stat-value" style="font-size:17px">
        ${status.lastReadingAt ? fmtTime(status.lastReadingAt) : '—'}
      </div>

      <div class="stat-sub">
        Freshness:
        <strong style="color:${
          fresh ? 'var(--success)' : 'var(--warning)'
        }">
          ${
            fresh
              ? 'CURRENT'
              : age === null
                ? 'NO DATA'
                : status.mode === 'SIM' && status.sim.paused
                  ? 'PAUSED'
                  : 'STALE'
          }
        </strong>
      </div>

      <div class="stat-sub">
        ${status.lastReadingAt ? timeAgo(status.lastReadingAt) : ''}
      </div>
    `;
  }
}

// ---------------- gauge ----------------

function polar(cx, cy, r, deg) {
  const rad = (deg * Math.PI) / 180;

  return [
    cx + r * Math.cos(rad),
    cy - r * Math.sin(rad)
  ];
}

function arcPath(cx, cy, r, a0, a1) {
  const [x0, y0] = polar(cx, cy, r, a0);
  const [x1, y1] = polar(cx, cy, r, a1);

  const large = a0 - a1 > 180 ? 1 : 0;

  return `M ${x0} ${y0} A ${r} ${r} 0 ${large} 1 ${x1} ${y1}`;
}

function renderGauge() {
  const el = getPageElement('#gauge-card');
  if (!el) return;

  const cfg = getConfig();

  const max = cfg.refHeight;
  const W = 320;
  const H = 190;
  const cx = W / 2;
  const cy = 165;
  const R = 130;

  const angleFor = l =>
    180 - clamp(l / max, 0, 1) * 180;

  const aNormEnd = angleFor(cfg.warnLevel);
  const aWarnEnd = angleFor(cfg.critLevel);

  el.innerHTML = `
    <div class="card-title">
      <span>Flood Risk Gauge</span>
      <span class="tag info">DEMO THRESHOLDS</span>
    </div>

    <div class="gauge-wrap">
      <svg viewBox="0 0 ${W} ${H}" width="100%"
        style="max-width:340px">

        <path
          d="${arcPath(cx, cy, R, 180, aNormEnd)}"
          fill="none"
          stroke="#10B981"
          stroke-width="16"
          opacity=".85"
        />

        <path
          d="${arcPath(cx, cy, R, aNormEnd, aWarnEnd)}"
          fill="none"
          stroke="#FACC15"
          stroke-width="16"
          opacity=".85"
        />

        <path
          d="${arcPath(cx, cy, R, aWarnEnd, 0)}"
          fill="none"
          stroke="#EF4444"
          stroke-width="16"
          opacity=".85"
        />

        <g id="gauge-ticks"
          font-size="10"
          fill="#94A3B8"
          text-anchor="middle"
          font-weight="600">
        </g>

        <g id="gauge-needle"
          style="transition:transform .6s ease">

          <line
            x1="${cx}"
            y1="${cy}"
            x2="${cx}"
            y2="${cy - R + 18}"
            stroke="#F8FAFC"
            stroke-width="3"
            stroke-linecap="round"
          />

          <circle cx="${cx}" cy="${cy}" r="7" fill="#F8FAFC"/>
          <circle cx="${cx}" cy="${cy}" r="3.5" fill="#0b1c2e"/>
        </g>

        <text
          id="gauge-level-text"
          x="${cx}"
          y="${cy - 26}"
          text-anchor="middle"
          font-size="24"
          font-weight="800"
          fill="#F8FAFC">
          —
        </text>

        <text
          x="${cx}"
          y="${cy - 10}"
          text-anchor="middle"
          font-size="10"
          fill="#94A3B8">
          WATER LEVEL
        </text>
      </svg>

      <div class="gauge-explain" id="gauge-explain"></div>
    </div>
  `;

  const ticks = getPageElement('#gauge-ticks');
  if (!ticks) return;

  [0, cfg.warnLevel, cfg.critLevel, max].forEach(v => {
    const a = angleFor(v);
    const [x, y] = polar(cx, cy, R + 22, a);

    const t = document.createElementNS(
      'http://www.w3.org/2000/svg',
      'text'
    );

    t.setAttribute('x', x);
    t.setAttribute('y', y + 3);
    t.textContent = v.toFixed(1);

    ticks.appendChild(t);
  });

  updateGauge();
}

function updateGauge() {
  const cfg = getConfig();

  const isFirebaseDemo =
    status.dataSource === 'firebase' &&
    status.calibrated === false;

  const level = isFirebaseDemo
    ? null
    : (status.lastReading
        ? status.lastReading.level
        : null);

  const needle = getPageElement('#gauge-needle');
  const text = getPageElement('#gauge-level-text');
  const explain = getPageElement('#gauge-explain');

  if (!needle || !text || !explain) return;

  // Firebase demo data is not calibrated.
  if (isFirebaseDemo) {
    needle.style.transform = 'rotate(0deg)';
    text.textContent = 'N/A';

    explain.innerHTML = `
      <strong>NOT CALIBRATED</strong> —
      The Firebase sensor reading is available, but the
      physical sensor model and calibration settings are
      not yet verified.

      Official water level and flood risk cannot be determined.
      <br><br>
      <strong>Mode:</strong> DEMO / UNCALIBRATED
    `;

    return;
  }

  if (level === null || !Number.isFinite(level)) {
    text.textContent = 'N/A';
    explain.textContent = 'Waiting for a valid water-level reading.';
    return;
  }

  const max = cfg.refHeight;
  const angle = 180 - clamp(level / max, 0, 1) * 180;

  needle.style.transformOrigin = `${320 / 2}px 165px`;
  needle.style.transform = `rotate(${-angle}deg)`;

  text.textContent = `${level.toFixed(2)} m`;

  const risk = classifyRisk(
    level,
    cfg.warnLevel,
    cfg.critLevel
  );

  const msgs = {
    normal: `
      <strong>NORMAL</strong> —
      Water level is below the warning threshold
      (${cfg.warnLevel.toFixed(2)} m).
      Conditions are within the normal operating range.
    `,

    warning: `
      <strong>WARNING</strong> —
      Water level has reached the warning threshold
      (${cfg.warnLevel.toFixed(2)} m) but remains below critical
      (${cfg.critLevel.toFixed(2)} m).
      Monitor closely.
    `,

    critical: `
      <strong>CRITICAL</strong> —
      Water level has reached or exceeded the critical threshold
      (${cfg.critLevel.toFixed(2)} m).
      Flood risk is critical — take immediate action.
    `
  };

  explain.innerHTML = msgs[risk];
}

// ---------------- environment controls ----------------

function renderEnvControls() {
  const el = getPageElement('#env-card');
  if (!el) return;

  const s = status.sim;
  const isSim = status.mode === 'SIM';
  const running = s.running && !s.paused;
  const remaining = Math.max(0, s.durationMin - s.elapsedMin);

  el.innerHTML = `
    <div class="card-title">
      <span>Environment Controls</span>
      <span class="tag ${isSim ? 'sim' : 'live'}">
        ${isSim ? 'SIMULATION' : 'LIVE — SIM LOCKED'}
      </span>
    </div>

    <div class="ctl-row">
      <div class="ctl-head">
        <span class="ctl-label">Rainfall Intensity</span>
        <span class="ctl-value" id="rain-val">
          ${RAIN_LABELS[s.rainfall]}
        </span>
      </div>

      <div class="seg" id="rain-seg">
        ${RAIN_LABELS.map((l, i) => `
          <button data-v="${i}"
            class="${s.rainfall === i ? 'active' : ''}">
            ${l}
          </button>
        `).join('')}
      </div>

      <div class="ctl-scale">
        <span>Low</span>
        <span>Moderate</span>
        <span>Heavy</span>
      </div>
    </div>

    <div class="ctl-row">
      <div class="ctl-head">
        <span class="ctl-label">Water Flow Rate</span>
        <span class="ctl-value" id="flow-val">
          ${FLOW_LABELS[s.flow]}
        </span>
      </div>

      <div class="seg" id="flow-seg">
        ${FLOW_LABELS.map((l, i) => `
          <button data-v="${i}"
            class="${s.flow === i ? 'active' : ''}">
            ${l}
          </button>
        `).join('')}
      </div>

      <div class="ctl-scale">
        <span>Low</span>
        <span>Moderate</span>
        <span>High</span>
      </div>
    </div>

    <div class="ctl-row">
      <div class="ctl-head">
        <span class="ctl-label">Simulation Duration</span>
      </div>

      <select id="sim-duration">
        ${DURATIONS.map(d => `
          <option value="${d}"
            ${s.durationMin === d ? 'selected' : ''}>
            ${d} minute${d > 1 ? 's' : ''}
          </option>
        `).join('')}
      </select>

      <div class="ctl-scale">
        <span>Elapsed: ${fmtDuration(s.elapsedMin * 60)}</span>
        <span>Remaining: ${fmtDuration(remaining * 60)}</span>
      </div>
    </div>

    <div class="btn-row">
      <button class="btn success" id="sim-run"
        ${isSim ? '' : 'disabled'}>
        ▶ Run Simulation
      </button>

      <button class="btn" id="sim-pause"
        ${isSim ? '' : 'disabled'}>
        ${running ? '⏸ Pause' : 'Resume'}
      </button>

      <button class="btn danger" id="sim-reset"
        ${isSim ? '' : 'disabled'}>
        ↺ Reset
      </button>
    </div>

    <div class="sim-status-line">
      <span class="dot"
        style="width:7px;height:7px;border-radius:50%;
        background:${
          running
            ? 'var(--success)'
            : s.paused
              ? 'var(--warning)'
              : 'var(--text-2)'
        }">
      </span>

      ${
        running
          ? 'Simulation running — all readings are DEMO/SIMULATED'
          : s.paused
            ? 'Simulation paused'
            : 'Simulation idle'
      }
    </div>
  `;

  // Rainfall controls

  $$('#rain-seg button', el).forEach(b => {
    b.onclick = () => {
      setRainfall(+b.dataset.v);
      refreshEnvControls();
    };
  });

  // Water flow controls

  $$('#flow-seg button', el).forEach(b => {
    b.onclick = () => {
      setFlow(+b.dataset.v);
      refreshEnvControls();
    };
  });

  // Duration control

  const duration = $('#sim-duration', el);

  if (duration) {
    duration.onchange = e => {
      setDuration(+e.target.value);
      refreshEnvControls();
    };
  }

  // Run simulation

  const runButton = $('#sim-run', el);

  if (runButton) {
    runButton.onclick = () => {
      s.paused ? resumeSim() : startSim();
      refreshEnvControls();
    };
  }

  // Pause simulation

  const pauseButton = $('#sim-pause', el);

  if (pauseButton) {
    pauseButton.onclick = () => {
      s.running && !s.paused
        ? pauseSim()
        : resumeSim();

      refreshEnvControls();
    };
  }

  // Reset simulation

  const resetButton = $('#sim-reset', el);

  if (resetButton) {
    resetButton.onclick = () => {
      resetSim();
      refreshEnvControls();
    };
  }
}

// ---------------- refresh environment controls ----------------

function refreshEnvControls() {
  renderEnvControls();
}

// ---------------- wiring ----------------

function wireRangeFilters(container) {
  $$('#range-filters .range-btn', container).forEach(btn => {
    btn.onclick = () => {
      chartRange = +btn.dataset.range;

      $$('#range-filters .range-btn', container).forEach(b => {
        b.classList.toggle('active', b === btn);
      });

      if (chart) {
        refreshWaterChart(chart, chartRange);
      }
    };
  });

  const first = $('#range-filters .range-btn', container);

  if (first) {
    first.classList.add('active');
  }
}

// ---------------- refresh all ----------------

function refreshAll() {
  if (!pageContainer || !pageContainer.isConnected) return;

  renderBanner();
  renderCards();
  updateGauge();

  const src = getPageElement('#chart-source');

  if (src) {
    const isFirebaseDemo =
      status.dataSource === 'firebase' &&
      status.calibrated === false;

    if (isFirebaseDemo) {
      src.textContent = 'FIREBASE DEMO / UNCALIBRATED';
    } else {
      src.textContent = status.mode === 'SIM'
        ? 'SIMULATED DATA'
        : 'LIVE SENSOR DATA';
    }

    src.classList.toggle(
      'sim',
      status.mode === 'SIM' || isFirebaseDemo
    );
  }

  if (chart) {
    refreshWaterChart(chart, chartRange);
  }
}
// dataSource.js — reading pipeline: ESP32 poller + simulation engine
// Water Level = Sensor Reference Height - Measured Distance
import {
  status, addReading, replaceHistory, classifyRisk, on, emit,
  loadConfig, saveConfig, getHistory,
} from './state.js';
import { notify } from './notifications.js';
import { clamp } from './util.js';
import { startFirebasePolling, stopFirebasePolling } from './firebase.js';

let config = loadConfig();
export function getConfig() { return config; }
export function updateConfig(patch) {
  config = { ...config, ...patch };
  saveConfig(config);
  // live-apply dynamic parts
  if (patch.pollIntervalMs) schedulePoll();
  if (patch.refHeight !== undefined) {
    status.sim.level = clamp(status.sim.level, 0.1, config.refHeight - config.minDistance);
  }
  emit('config', config);
}

// ---------------- simulation model ----------------
// Deterministic inflow/outflow model. Rates are metres of water level per
// simulated minute. DT converts the 1s real-time tick into sim-minutes.
const SIM_TICK_MS = 1000;
const DT_MIN = 0.05;                 // sim-minutes per real second (3x speed)
const RAIN_RATE = [0.05, 0.12, 0.24];   // low / moderate / heavy  (m per sim-min)
const FLOW_RATE = [0.04, 0.10, 0.20];   // low / moderate / high    (m per sim-min)
const OUTFLOW_K = 0.25;                 // drainage rate above base level
const LEVEL_MIN = 0.10;

function levelBounds() {
  const max = config.refHeight - config.minDistance;
  const min = Math.max(LEVEL_MIN, config.refHeight - config.maxDistance);
  return { min, max };
}

function simulateStep() {
  const s = status.sim;
  const { min, max } = levelBounds();

  const inflow = (RAIN_RATE[s.rainfall] + FLOW_RATE[s.flow]) * DT_MIN;
  const outflow = OUTFLOW_K * Math.max(0, s.level - config.simBaseLevel) * DT_MIN;
  s.level = clamp(s.level + inflow - outflow, min, max);
  s.elapsedMin += DT_MIN;

  if (s.durationMin > 0 && s.elapsedMin >= s.durationMin && s.running) {
    s.running = false; s.paused = true;
    notify('info', 'Simulation completed',
      `The ${s.durationMin}-minute simulation run finished. Final level ${s.level.toFixed(2)} m.`);
  }

  // measured distance derived from the same level
  const distance = clamp(config.refHeight - s.level, config.minDistance, config.maxDistance);
  return { level: s.level, distance };
}

// ---------------- reading acceptance ----------------
function acceptReading(level, distance, source, raw) {
  const reading = {
    t: raw?.updatedAt
  ? Number(raw.updatedAt)
  : Date.now(),
    level: +level.toFixed(4),
    distance: +distance.toFixed(4),
    source,                 // 'live' | 'sim'
    raw,
  };
  status.lastReadingAt = reading.t;
  status.lastReading = reading;
  status.lastDistance = distance;
  status.lastRaw = raw;
  addReading(reading);

  // Risk classification is disabled for uncalibrated Firebase readings.
if (!(raw?.mode === 'DEMO' && raw?.calibrated === false)) {
  const risk = classifyRisk(
    reading.level,
    config.warnLevel,
    config.critLevel
  );

  const prev = status.lastRisk;

  if (RISK_RANK[risk] > RISK_RANK[prev]) {
    if (risk === 'warning') {
      notify('warn', 'Warning threshold reached',
        `Water level ${reading.level.toFixed(2)} m has reached the warning threshold.`);
    } else if (risk === 'critical') {
      notify('crit', 'CRITICAL — flood threshold exceeded',
        `Water level ${reading.level.toFixed(2)} m has reached the critical threshold.`);
    }
  } else if (risk === 'normal' && prev !== 'normal') {
    notify('info', 'Water level normalized',
      `Water level returned to normal range.`);
  }

    status.lastRisk = risk;
  }

  emit('status');
  }

  const RISK_RANK = {
    normal: 0,
    warning: 1,
    critical: 2
  };

// ---------------- ESP32 poller ----------------
let pollTimer = null;
let consecutiveFails = 0;
let esp32WasOnline = false;
let staleTimer = null;
let staleFlag = false;

function esp32Endpoint() {
  const base = (config.esp32Url || '').trim().replace(/\/+$/, '');
  return base ? `${base}/data` : null;
}

async function pollEsp32() {
  const url = esp32Endpoint();
  if (!url) {
    if (status.esp32 !== 'unconfigured') { status.esp32 = 'unconfigured'; emit('status'); }
    return;
  }
  if (status.esp32 === 'offline') status.esp32 = 'connecting';

  const ctrl = new AbortController();
  const to = setTimeout(() => ctrl.abort(), 3000);
  try {
    const res = await fetch(url, { signal: ctrl.signal, cache: 'no-store' });
    clearTimeout(to);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();

    // accept several common field names (cm / mm / m)
    let distanceM = null;
    if (typeof data.distance_cm === 'number') distanceM = data.distance_cm / 100;
    else if (typeof data.distance_mm === 'number') distanceM = data.distance_mm / 1000;
    else if (typeof data.distance_m === 'number') distanceM = data.distance_m;
    else if (typeof data.distance === 'number') {
      // heuristic: >20 treated as cm
      distanceM = data.distance > 20 ? data.distance / 100 : data.distance;
    }
    const ts = data.ts || data.timestamp || data.time;

    if (distanceM === null || Number.isNaN(distanceM)) throw new Error('No distance field in payload');

    // validation — reject bad readings
    if (distanceM < 0) throw new Error(`Negative distance ${distanceM}`);
    if (distanceM < config.minDistance || distanceM > config.maxDistance) {
      throw new Error(`Distance ${distanceM.toFixed(3)} m outside valid range ` +
        `[${config.minDistance}, ${config.maxDistance}] m`);
    }

    const level = config.refHeight - distanceM;
    consecutiveFails = 0;
    status.esp32 = 'online';
    status.mode = 'LIVE';
    if (!esp32WasOnline) {
      esp32WasOnline = true;
      status.sim.running = false; status.sim.paused = true;
      notify('info', 'ESP32 sensor connected',
        `Live data received from ${config.sensorId} at ${config.esp32Url}.`);
    }
    emit('status');

    // server-provided timestamp if sane, else local receive time
    const t = ts ? (typeof ts === 'number' ? (ts < 1e12 ? ts * 1000 : ts) : Date.parse(ts)) : Date.now();
    acceptReading(level, distanceM, 'live', data);
    if (!Number.isNaN(t)) status.lastReadingAt = Math.max(status.lastReadingAt || 0, t);
  } catch (err) {
    clearTimeout(to);
    consecutiveFails++;
    const wasOnline = esp32WasOnline;
    status.esp32 = 'offline';
    // fall back to simulation so the dashboard stays alive
    status.mode = 'SIM';
    if (!status.sim.running && !status.sim.paused) startSim();
    emit('status');

    if (wasOnline || consecutiveFails === 3) {
      esp32WasOnline = false;
      if (consecutiveFails >= 3) {
        notify('crit', 'ESP32 communication lost',
          `Cannot reach ${url} (${err.name === 'AbortError' ? 'timeout' : err.message}). ` +
          'System switched to SIMULATION MODE — displayed data is simulated.');
        consecutiveFails = 0; // notify once per outage
      }
    }
  }
}

function schedulePoll() {
  clearInterval(pollTimer);
  const ms = Math.max(1000, config.pollIntervalMs || 3000);
  pollTimer = setInterval(pollEsp32, ms);
  pollEsp32(); // immediate first attempt
}

// ---------------- Firebase reading converter ----------------
function convertFirebaseReading(data) {
  const distanceCm = Number(data.distance);
  const levelCm = Number(data.level);

  if (!Number.isFinite(distanceCm) || distanceCm < 0) {
    throw new Error('Invalid Firebase distance.');
  }

  if (!Number.isFinite(levelCm) || levelCm < 0) {
    throw new Error('Invalid Firebase water level.');
  }

  return {
    distanceCm,
    distanceM: distanceCm / 100,

    levelCm,
    levelM: levelCm / 100,

    originalStatus: data.status,
    updatedAt: Number(data.updatedAt),

    calibrated: false,
    mode: 'DEMO',
  };
}

function handleFirebaseReading(data) {
  try {
    const converted = convertFirebaseReading(data);

    status.firebase = 'online';
    status.mode = 'DEMO';
    status.calibrated = false;
    status.dataSource = 'firebase';

    // Stop simulation while Firebase is active.
    status.sim.running = false;
    status.sim.paused = true;

    // Use the actual Firebase measurements.
    acceptReading(
      converted.levelM,
      converted.distanceM,
      'live',
      {
        ...data,
        ...converted,
        source: 'firebase',
        updatedAt: converted.updatedAt,
        calibrated: false,
        mode: 'DEMO',
      }
    );

    console.log('Firebase reading received:', {
      level: converted.levelCm + ' cm',
      distance: converted.distanceCm + ' cm',
      status: converted.originalStatus,
    });

    emit('status');

  } catch (error) {
    console.error('Firebase reading rejected:', error);
  }
}

// ---------------- staleness watchdog ----------------
function staleCheck() {
  const last = status.lastReadingAt;
  if (!last) return;
  const limit = status.mode === 'LIVE'
    ? Math.max(15000, (config.pollIntervalMs || 3000) * 4)
    : (status.sim.paused ? Infinity : 15000);
  const age = Date.now() - last;
  if (age > limit && !staleFlag) {
    staleFlag = true;
    notify('warn', 'Sensor data outdated',
      `No valid reading for ${Math.floor(age / 1000)}s. Last update at ${new Date(last).toLocaleTimeString()}.`);
  } else if (age <= limit && staleFlag) {
    staleFlag = false;
    notify('info', 'Data stream recovered', 'Fresh sensor readings are being received again.');
  }
}

// ---------------- simulation controls ----------------
export function startSim() {
  status.mode = 'SIM';
  status.sim.running = true;
  status.sim.paused = false;
  status.sim.elapsedMin = 0;
  if (!simTimer) simTimer = setInterval(simTick, SIM_TICK_MS);
  emit('status');
}

export function pauseSim() {
  status.sim.running = false;
  status.sim.paused = true;
  emit('status');
}

export function resumeSim() {
  status.sim.running = true;
  status.sim.paused = false;
  emit('status');
}

export function resetSim() {
  const s = status.sim;
  s.level = clamp(config.simBaseLevel, levelBounds().min, levelBounds().max);
  s.elapsedMin = 0;
  s.running = false;
  s.paused = true;
  emit('status');
}

export function setRainfall(v) { status.sim.rainfall = clamp(Math.round(v), 0, 2); emit('sim-ctl'); }
export function setFlow(v) { status.sim.flow = clamp(Math.round(v), 0, 2); emit('sim-ctl'); }
export function setDuration(min) {
  status.sim.durationMin = Math.max(1, Math.round(min));
  status.sim.elapsedMin = 0;
  updateConfig({ simDurationMin: status.sim.durationMin });
  emit('sim-ctl');
}


let simTimer = null;
let backendRequestInProgress = false;

const BACKEND_URL = 'http://localhost:3000';

// ---------------- load saved backend history ----------------
async function loadBackendHistory() {
  try {
    const response = await fetch(
      `${BACKEND_URL}/api/readings`,
      { cache: 'no-store' }
    );

    if (!response.ok) {
      throw new Error(`HTTP ${response.status}`);
    }

    const records = await response.json();

    if (!Array.isArray(records)) {
      throw new Error('Invalid reading history returned by backend');
    }

    const readings = records.map(record => {
      const level = Number(record.level);
      const timestamp = Date.parse(record.timestamp);

      if (!Number.isFinite(level) || !Number.isFinite(timestamp)) {
        return null;
      }

      return {
        t: timestamp,
        level,
        distance: +clamp(
          config.refHeight - level,
          config.minDistance,
          config.maxDistance
        ).toFixed(4),
        source: record.source === 'live' ? 'live' : 'sim',
        raw: {
          backendId: record.id,
          backendTimestamp: record.timestamp,
          restoredFromDatabase: true,
        },
      };
    }).filter(Boolean);

    replaceHistory(readings);

    // Restore the latest reading into dashboard runtime status.
    if (readings.length > 0) {
      const latest = readings[readings.length - 1];

      status.lastReading = latest;
      status.lastReadingAt = latest.t;
      status.lastDistance = latest.distance;
      status.lastRisk = classifyRisk(
        latest.level,
        config.warnLevel,
        config.critLevel
      );
    }

    emit('status');

    console.log(
      `Successfully loaded ${readings.length} readings from MySQL.`
    );

  } catch (error) {
    console.error(
      'Unable to load saved backend history:',
      error
    );

    console.log('Using existing browser history instead.');
  }
}

async function simTick() {
  if (
    status.mode !== 'SIM' ||
    !status.sim.running ||
    status.sim.paused ||
    backendRequestInProgress
  ) return;

  backendRequestInProgress = true;

  const { level, distance } = simulateStep();

  const raw = {
    rainfall: status.sim.rainfall,
    flow: status.sim.flow,
    elapsed_min: +status.sim.elapsedMin.toFixed(2),
  };

  try {
    // Send simulated reading to backend.
    const postResponse = await fetch(`${BACKEND_URL}/api/readings`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        level,
        source: 'simulation',
      }),
    });

    if (!postResponse.ok) {
      throw new Error(`Backend POST failed: HTTP ${postResponse.status}`);
    }

    // Retrieve the latest reading from backend.
    const getResponse = await fetch(
      `${BACKEND_URL}/api/readings/latest`,
      { cache: 'no-store' }
    );

    if (!getResponse.ok) {
      throw new Error(`Backend GET failed: HTTP ${getResponse.status}`);
    }

    const result = await getResponse.json();
    const reading = result.reading || result;

    if (typeof reading.level !== 'number') {
      throw new Error('Invalid reading returned by backend');
    }

    // Update existing frontend state using backend data.
    acceptReading(
      reading.level,
      distance,
      'sim',
      {
        ...raw,
        backendId: reading.id,
        backendTimestamp: reading.timestamp,
      }
    );

  } catch (error) {
    console.error('AquaTwin backend communication error:', error);

    // Keep the demo simulation working if the backend is unavailable.
    acceptReading(level, distance, 'sim', {
      ...raw,
      backendStatus: 'offline',
    });

  } finally {
    backendRequestInProgress = false;
  }
}


// ---------------- boot ----------------
export async function initDataSource() {
  // Seed simulation level
  status.sim.level = clamp(
    config.simBaseLevel,
    levelBounds().min,
    levelBounds().max
  );

  status.sim.durationMin = config.simDurationMin;

  // Restore saved readings before starting the data stream.
  await loadBackendHistory();

  schedulePoll();

  // Firebase reading connection
  startFirebasePolling((data) => {
    handleFirebaseReading(data);
  }, config.pollIntervalMs);

  staleTimer = setInterval(staleCheck, 2000);

  // If no ESP32 URL configured -> straight into labelled simulation mode.
  if (!esp32Endpoint()) {
    status.esp32 = 'unconfigured';

    // Firebase is the primary data source.
    // Do not automatically start simulation.
    status.sim.running = false;
    status.sim.paused = true;
  }

  // re-apply config changes that affect bounds
  on('config', () => {});
}

export function destroyDataSource() {
  clearInterval(pollTimer);
  clearInterval(staleTimer);
  if (simTimer) clearInterval(simTimer);

  // Stop Firebase polling
  stopFirebasePolling();
}

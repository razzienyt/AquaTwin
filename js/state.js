// state.js — central store, config persistence, reading history, pub/sub
import { clamp } from './util.js';

const CONFIG_KEY = 'aquatwin_config_v1';
const HISTORY_KEY = 'aquatwin_history_v1';
const MAX_HISTORY = 20000;
const SAVE_DEBOUNCE_MS = 4000;

export const DEFAULT_CONFIG = {
  // ESP32 integration
  esp32Url: '',                 // e.g. http://192.168.1.50  (leave empty to force simulation)
  pollIntervalMs: 3000,
  sensorId: 'SN-AQ-001',
  sensorName: 'Ultrasonic Water Level Sensor',
  sensorType: 'Ultrasonic (JSN-SR04T class)',

  // Measurement model — Water Level = Reference Height - Measured Distance
  refHeight: 6.5,               // metres, sensor mounting height above datum (DEMO value)
  minDistance: 0.05,            // valid distance range (m)
  maxDistance: 6.5,

  // Flood thresholds — DEMONSTRATION VALUES, not site-verified
  warnLevel: 5.0,
  critLevel: 5.8,

  // Simulation
  simBaseLevel: 3.6,            // equilibrium level (m) with no inflow
  simDurationMin: 5,            // default simulation duration (minutes)
};

export const RISK_ORDER = ['normal', 'warning', 'critical'];

export function classifyRisk(level, warn, crit) {
  if (level === null || level === undefined) return 'normal';
  if (level >= crit) return 'critical';
  if (level >= warn) return 'warning';
  return 'normal';
}

// ---------- config ----------
export function loadConfig() {
  try {
    const raw = localStorage.getItem(CONFIG_KEY);
    if (raw) return { ...DEFAULT_CONFIG, ...JSON.parse(raw) };
  } catch (e) { /* corrupted */ }
  return { ...DEFAULT_CONFIG };
}

export function saveConfig(cfg) {
  try { localStorage.setItem(CONFIG_KEY, JSON.stringify(cfg)); } catch (e) {}
}

// ---------- history ----------
function loadHistory() {
  try {
    const raw = localStorage.getItem(HISTORY_KEY);
    if (raw) {
      const arr = JSON.parse(raw);
      if (Array.isArray(arr)) return arr;
    }
  } catch (e) {}
  return [];
}

let history = loadHistory();
let saveTimer = null;

function persistHistory() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    try { localStorage.setItem(HISTORY_KEY, JSON.stringify(history)); } catch (e) {}
  }, SAVE_DEBOUNCE_MS);
}

export function getHistory() { return history; }

// Replace browser history with readings retrieved from the backend
export function replaceHistory(readings) {
  if (!Array.isArray(readings)) return;

  history = readings.slice(-MAX_HISTORY);

  try {
    localStorage.setItem(HISTORY_KEY, JSON.stringify(history));
  } catch (e) {
    console.error('Unable to save history locally:', e);
  }

  emit('history-loaded', history);
}

export function addReading(reading) {
  history.push(reading);
  if (history.length > MAX_HISTORY) history.splice(0, history.length - MAX_HISTORY);
  persistHistory();
  emit('reading', reading);
}

export function clearHistory() {
  history = [];
  try { localStorage.removeItem(HISTORY_KEY); } catch (e) {}
  emit('history-cleared');
}

export function readingsSince(ts) {
  // binary search friendly enough at our scale: history is time-ordered
  let lo = 0, hi = history.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (history[mid].t < ts) lo = mid + 1; else hi = mid;
  }
  return history.slice(lo);
}

// ---------- runtime status ----------
export const status = {
  esp32: 'connecting',        // 'connecting' | 'online' | 'offline' | 'unconfigured'
  mode: 'SIM',                // 'LIVE' | 'SIM'
  lastReadingAt: null,
  lastReading: null,          // latest accepted reading
  lastDistance: null,
  lastRaw: null,              // raw sensor response for display
  sim: {
    running: false,
    paused: false,
    rainfall: 1,              // 0 low, 1 moderate, 2 heavy
    flow: 1,                  // 0 low, 1 moderate, 2 high
    level: DEFAULT_CONFIG.simBaseLevel,
    durationMin: DEFAULT_CONFIG.simDurationMin,
    elapsedMin: 0,
  },
  lastRisk: 'normal',
};

// ---------- pub/sub ----------
const subs = new Map(); // event -> Set<fn>
export function on(event, fn) {
  if (!subs.has(event)) subs.set(event, new Set());
  subs.get(event).add(fn);
  return () => subs.get(event)?.delete(fn);
}
export function emit(event, payload) {
  const set = subs.get(event);
  if (set) set.forEach(fn => { try { fn(payload); } catch (e) { console.error(e); } });
  emitAll(event, payload);
}
const allSubs = new Set();
export function onAny(fn) { allSubs.add(fn); }
function emitAll(event, payload) { allSubs.forEach(fn => { try { fn(event, payload); } catch (e) {} }); }

export { clamp };

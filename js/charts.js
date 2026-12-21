// charts.js — Chart.js helpers for water-level monitoring
import {
  loadConfig as getConfig,
  getHistory,
  readingsSince,
  classifyRisk,
  status
} from './state.js';
import { fmtTime, fmtNum } from './util.js';

const waterColor = '#00B8FF';
const gridColor = 'rgba(148,163,184,0.12)';
const tickColor = '#94A3B8';

Chart.defaults.font.family = "'Inter', system-ui, sans-serif";
Chart.defaults.font.size = 11;
Chart.defaults.color = tickColor;

// plugin: dashed threshold lines at configured warn/crit levels
const thresholdPlugin = {
  id: 'aquaThresholds',
  beforeDatasetsDraw(chart) {
    if (status.dataSource === 'firebase' && status.calibrated === false) {
      return; 
  }
    const { warnLevel, critLevel } = getConfig();
    const { ctx, chartArea, scales } = chart;
    if (!chartArea) return;
    const y = v => scales.y.getPixelForValue(v);
    const draw = (val, color, label) => {
      if (val < scales.y.min || val > scales.y.max) return;
      const py = y(val);
      ctx.save();
      ctx.strokeStyle = color;
      ctx.lineWidth = 1.5;
      ctx.setLineDash([6, 5]);
      ctx.beginPath();
      ctx.moveTo(chartArea.left, py);
      ctx.lineTo(chartArea.right, py);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = color;
      ctx.font = '600 10px Inter, sans-serif';
      ctx.textAlign = 'right';
      ctx.fillText(`${label} ${val.toFixed(2)}m`, chartArea.right - 6, py - 5);
      ctx.restore();
    };
    draw(warnLevel, '#FACC15', 'WARN');
    draw(critLevel, '#EF4444', 'CRIT');
  },
};

function niceCeil(v) { return Math.ceil(v * 10) / 10; }

// Downsample readings to at most `maxPts` points (min/max/avg bucket)
function downsample(readings, maxPts) {
  // Exclude uncalibrated Firebase readings from water-level charts.
  const validReadings = readings.filter(r =>
    Number.isFinite(r.level) &&
    !(r.raw?.mode === 'DEMO' && r.raw?.calibrated === false)
  );

  if (validReadings.length <= maxPts) return validReadings;

  const bucketSize = Math.ceil(validReadings.length / maxPts);
  const out = [];

  for (let i = 0; i < validReadings.length; i += bucketSize) {
    const chunk = validReadings.slice(i, i + bucketSize);
    const avgT = chunk.reduce((a, r) => a + r.t, 0) / chunk.length;
    const avgL = chunk.reduce((a, r) => a + r.level, 0) / chunk.length;

    out.push({
      t: avgT,
      level: avgL,
      source: chunk[0].source,
      distance: chunk[0].distance
    });
  }

  return out;
}

export function createWaterChart(canvas) {
  const cfg = getConfig();
  const now = Date.now();
  const readings = downsample(readingsSince(now - 3600e3), 300);

  const labels = readings.map(r => r.t);
  const levels = readings.map(r => r.level);

  const isFirebaseDemo =
    status.dataSource === 'firebase' &&
    status.calibrated === false;

  const maxLevel = isFirebaseDemo
    ? Math.max(1, ...levels) + 0.2
    : Math.max(cfg.refHeight, ...levels, cfg.warnLevel, cfg.critLevel) + 0.2;

  return new Chart(canvas, {
    type: 'line',
    data: {
      labels,
      datasets: [{
        label: 'Water Level (m)',
        data: levels,
        borderColor: waterColor,
        backgroundColor: 'rgba(0,184,255,0.08)',
        borderWidth: 2,
        pointRadius: 0,
        pointHoverRadius: 5,
        pointHoverBackgroundColor: waterColor,
        tension: 0.25,
        fill: true,
      }],
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      interaction: { mode: 'index', intersect: false },
      plugins: {
        legend: { display: false },
        tooltip: {
          backgroundColor: '#152B3A',
          borderColor: 'rgba(148,163,184,.25)',
          borderWidth: 1,
          titleColor: '#F8FAFC',
          bodyColor: '#94A3B8',
          padding: 10,
          displayColors: false,
          callbacks: {
            title(items) {
              return fmtTime(items[0].parsed.x);
            },
            label(item) {
              const r = readings[item.dataIndex];
              const risk = classifyRisk(r.level, cfg.warnLevel, cfg.critLevel);
              return [
                `Level: ${fmtNum(r.level)} m`,
                `Distance: ${fmtNum(r.distance * 100, 1)} cm`,
                `Source: ${r.source === 'live' ? 'LIVE SENSOR' : 'SIMULATED'}`,
                `Risk: ${risk.toUpperCase()}`,
              ];
            },
          },
        },
      },
      scales: {
        x: {
          type: 'linear',
          ticks: {
            color: tickColor,
            maxTicksLimit: 8,
            callback(v) { return fmtTime(v); },
          },
          grid: { color: gridColor },
          border: { color: gridColor },
        },
        y: {
          min: 0,
          max: niceCeil(maxLevel),
          ticks: { color: tickColor, callback(v) { return `${v.toFixed(1)} m`; } },
          grid: { color: gridColor },
          border: { display: false },
          title: { display: true, text: 'Water Level (m)', color: tickColor, font: { size: 10 } },
        },
      },
    },
    plugins: [thresholdPlugin],
  });
}

// refresh chart data for the given range without rebuilding
export function refreshWaterChart(chart, rangeMs, maxPts = 400) {
  if (!chart) return;
  const cfg = getConfig();
  const readings = downsample(readingsSince(Date.now() - rangeMs), maxPts);
  chart.data.labels = readings.map(r => r.t);
  chart.data.datasets[0].data = readings.map(r => r.level);

  const isFirebaseDemo =
    status.dataSource === 'firebase' &&
    status.calibrated === false;

const maxLevel = isFirebaseDemo
    ? Math.max(1, ...readings.map(r => r.level)) + 0.2
    : Math.max(
        cfg.refHeight,
        ...readings.map(r => r.level),
        cfg.warnLevel,
        cfg.critLevel
      ) + 0.2;
  chart.options.scales.y.max = niceCeil(maxLevel);

  // keep tooltip callback data in sync
  chart.options.plugins.tooltip.callbacks.label = (item) => {
    const r = readings[item.dataIndex];
    if (!r) return '';
    const risk = classifyRisk(r.level, cfg.warnLevel, cfg.critLevel);
    return [
      `Level: ${fmtNum(r.level)} m`,
      `Distance: ${fmtNum(r.distance * 100, 1)} cm`,
      `Source: ${r.source === 'live' ? 'LIVE SENSOR' : 'SIMULATED'}`,
      `Risk: ${risk.toUpperCase()}`,
    ];
  };
  chart.update('none');
}

// main.js — app bootstrap, router, header clock, notifications UI
import { on, onAny, status } from './state.js';
import { initDataSource } from './dataSource.js';
import {
  getNotifications, unreadCount, ack, ackAll, onNotifications, notifIcon,
} from './notifications.js';
import { fmtDateTime, $, $$ } from './util.js';

import * as dashboard from './pages/dashboard.js';
import * as twin from './pages/twin.js';
import * as history from './pages/history.js';
import * as reports from './pages/reports.js';
import * as sensors from './pages/sensors.js';
import * as settings from './pages/settings.js';

const ROUTES = {
  dashboard: { title: 'Dashboard', module: dashboard },
  twin: { title: 'Digital Twin Environment', module: twin },
  history: { title: 'Monitoring History', module: history },
  reports: { title: 'Reports & Analytics', module: reports },
  sensors: { title: 'Sensor Management', module: sensors },
  settings: { title: 'System Settings', module: settings },
};

let currentRoute = null;
let currentDestroy = null;
let notifPanelOpen = false;

// ---------------- clock ----------------
function tickClock() {
  const el = $('#live-clock');
  if (el) el.textContent = new Date().toLocaleString([], {
    weekday: 'short', month: 'short', day: 'numeric',
    hour: '2-digit', minute: '2-digit', second: '2-digit',
  });
}
setInterval(tickClock, 1000);
tickClock();

// ---------------- connection badge ----------------
function renderConnBadge() {
  const el = $('#conn-badge');
  if (!el) return;
  let cls = 'offline', text = 'OFFLINE';
  if (status.mode === 'LIVE' && status.lastReadingAt && Date.now() - status.lastReadingAt < 20000) {
    cls = 'online'; text = 'ONLINE';
  } else if (status.mode === 'SIM' && status.lastReadingAt && Date.now() - status.lastReadingAt < 20000) {
    // simulation producing fresh data — show SIMULATING, not fake ONLINE
    cls = 'connecting'; text = 'SIMULATING';
  } else if (status.esp32 === 'connecting') {
    cls = 'connecting'; text = 'CONNECTING';
  }
  el.className = `conn-badge ${cls}`;
  $('#conn-text').textContent = text;
}
setInterval(renderConnBadge, 2000);

// ---------------- notifications UI ----------------
function renderNotifBadge() {
  const n = unreadCount();
  const badge = $('#notif-count');
  if (!badge) return;
  badge.textContent = n;
  badge.classList.toggle('hidden', n === 0);
}

function renderNotifList() {
  const list = $('#notif-list');
  if (!list) return;
  const items = getNotifications().slice(0, 40);
  if (!items.length) {
    list.innerHTML = '<div class="notif-empty">No notifications yet.</div>';
    return;
  }
  list.innerHTML = items.map(n => `
    <div class="notif-item ${n.ack ? '' : 'unread'}" data-id="${n.id}">
      <div class="n-icon ${n.severity}">${notifIcon(n.severity)}</div>
      <div style="flex:1;min-width:0">
        <div class="n-title">${n.title}</div>
        <div class="n-desc">${n.desc}</div>
        <div class="n-time">${fmtDateTime(n.t)}</div>
      </div>
      ${n.ack ? '' : '<button class="link-btn ack-btn" data-id="' + n.id + '">Ack</button>'}
    </div>`).join('');

  $$('.ack-btn', list).forEach(b => b.onclick = e => { e.stopPropagation(); ack(b.dataset.id); });
  $$('.notif-item', list).forEach(item => item.onclick = () => ack(item.dataset.id));
}

function toggleNotifPanel(force) {
  notifPanelOpen = force !== undefined ? force : !notifPanelOpen;
  $('#notif-panel').classList.toggle('hidden', !notifPanelOpen);
  if (notifPanelOpen) renderNotifList();
}

$('#notif-btn').onclick = e => { e.stopPropagation(); toggleNotifPanel(); };
$('#notif-clear').onclick = e => { e.stopPropagation(); ackAll(); };
document.addEventListener('click', e => {
  if (notifPanelOpen && !e.target.closest('#notif-panel') && !e.target.closest('#notif-btn')) {
    toggleNotifPanel(false);
  }
});
onNotifications(() => { renderNotifBadge(); if (notifPanelOpen) renderNotifList(); });

// ---------------- router ----------------
function route() {
  const hash = location.hash.replace(/^#\/?/, '') || 'dashboard';
  const name = ROUTES[hash] ? hash : 'dashboard';

  if (name === currentRoute) return;
  currentRoute = name;

  // teardown previous page
  if (currentDestroy) { try { currentDestroy(); } catch (e) { console.error(e); } currentDestroy = null; }

  // nav highlight
  $$('.nav-item').forEach(a => a.classList.toggle('active', a.dataset.route === name));
  $('#page-title').textContent = ROUTES[name].title;

  const content = $('#content');
  content.innerHTML = '';
  const mount = document.createElement('div');
  mount.id = 'page-mount';
  content.appendChild(mount);

  try {
    ROUTES[name].module.render(mount);
    currentDestroy = ROUTES[name].module.destroy || null;
  } catch (err) {
    console.error(`Failed to render ${name}:`, err);
    mount.innerHTML = `<div class="page"><div class="card card-pad" style="color:var(--critical)">Page error: ${err.message}</div></div>`;
  }

  window.scrollTo(0, 0);
  content.scrollTop = 0;
}
window.addEventListener('hashchange', route);

// ---------------- boot ----------------
initDataSource();
on('status', renderConnBadge);
on('reading', renderConnBadge);
renderConnBadge();
renderNotifBadge();
route();

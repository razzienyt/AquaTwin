// notifications.js — alert generation, persistence, UI feed
import { fmtDateTime } from './util.js';

const KEY = 'aquatwin_notifications_v1';
const MAX_NOTIFS = 150;

const ICONS = {
  warn: '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3Z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg>',
  crit: '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/></svg>',
  info: '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><line x1="12" y1="16" x2="12" y2="12"/><line x1="12" y1="8" x2="12.01" y2="8"/></svg>',
};

let notifs = load();
const listeners = new Set();

function load() {
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) return JSON.parse(raw);
  } catch (e) {}
  return [];
}

function persist() {
  try { localStorage.setItem(KEY, JSON.stringify(notifs.slice(0, MAX_NOTIFS))); } catch (e) {}
}

export function getNotifications() { return notifs; }
export function unreadCount() { return notifs.filter(n => !n.ack).length; }

export function onNotifications(fn) { listeners.add(fn); }
function emit() { listeners.forEach(fn => fn(notifs)); }

export function notify(severity, title, desc) {
  // severity: 'info' | 'warn' | 'crit'
  const n = {
    id: `n_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    severity,
    title,
    desc,
    t: Date.now(),
    ack: false,
  };
  notifs.unshift(n);
  if (notifs.length > MAX_NOTIFS) notifs.length = MAX_NOTIFS;
  persist();
  emit();
  return n;
}

export function ack(id) {
  const n = notifs.find(x => x.id === id);
  if (n) { n.ack = true; persist(); emit(); }
}

export function ackAll() {
  notifs.forEach(n => n.ack = true);
  persist(); emit();
}

export function notifIcon(sev) {
  return ICONS[sev] || ICONS.info;
}
export { fmtDateTime };

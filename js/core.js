/* Letter — core: utilities, icons, backend client, toasts, menus, dialogs, theme, shared profile.
   Backed by Supabase project "main" (the same login and database as Daylight, Shelf and Recall). The browser only ever
   holds the publishable key (config.js); every read and write is checked by RLS, and everything that reaches Gmail or
   Outlook goes through the `mail` Edge Function, which keeps the provider tokens. UI primitives are Recall's, which are
   Shelf's, which are Daylight's. */
(() => {
'use strict';
const R = (window.R = window.R || {});

// ---------- Utilities ----------
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const KB = 1024, MB = KB * 1024, GB = MB * 1024;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function fmtSize(b) {
  if (b == null) return '—';
  if (b < KB) return b + ' B';
  if (b < MB) return Math.round(b / KB) + ' KB';
  if (b < GB) return (b / MB).toFixed(b < 10 * MB ? 1 : 0) + ' MB';
  return (b / GB).toFixed(1) + ' GB';
}
const sameDay = (a, b) => new Date(a).toDateString() === new Date(b).toDateString();
function fmtDate(t) {
  const d = new Date(t), now = new Date();
  if (sameDay(d, now)) return 'Today';
  const y = new Date(now); y.setDate(now.getDate() - 1); if (sameDay(d, y)) return 'Yesterday';
  const tm = new Date(now); tm.setDate(now.getDate() + 1); if (sameDay(d, tm)) return 'Tomorrow';
  if (d.getFullYear() === now.getFullYear()) return d.toLocaleDateString([], { month: 'short', day: 'numeric' });
  return d.toLocaleDateString([], { month: 'short', day: 'numeric', year: 'numeric' });
}
const fmtTime = (t) => new Date(t).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
const fmtDay = (t) => new Date(t).toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' });
function fmtAgo(t) {
  const s = (Date.now() - new Date(t).getTime()) / 1000;
  if (s < 60) return 'just now';
  if (s < 3600) return Math.round(s / 60) + ' min ago';
  if (s < 86400) { const h = Math.round(s / 3600); return h + (h === 1 ? ' hour ago' : ' hours ago'); }
  const d = Math.round(s / 86400); return d === 1 ? 'yesterday' : d + ' days ago';
}
function daysUntil(t) { const a = new Date(); a.setHours(0, 0, 0, 0); const b = new Date(t); b.setHours(0, 0, 0, 0); return Math.round((b - a) / 864e5); }
const fmtDur = (ms) => { const t = Math.max(0, Math.round(ms / 1000)); const m = Math.floor(t / 60), s = String(t % 60).padStart(2, '0'); return `${m}:${s}`; };
const initials = (name) => String(name || '').split(/\s+/).map((w) => w.replace(/[^\p{L}\p{N}]/gu, '')).filter(Boolean).slice(0, 2).map((w) => w[0].toUpperCase()).join('') || '?';
const pct = (a, b) => (b ? Math.round((a / b) * 100) : 0);
const shuffle = (a) => { a = a.slice(); for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };
const pl = (n, one, many) => `${n} ${n === 1 ? one : (many || one + 's')}`;
const uuid = () => (crypto.randomUUID ? crypto.randomUUID() : 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => { const r = Math.random() * 16 | 0; return (c === 'x' ? r : (r & 3 | 8)).toString(16); }));
const calmMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

// ---------- Icons (Shelf/Daylight set, plus study icons) ----------
const P = {
  promo: '<path d="M3.5 12.2V5a1.5 1.5 0 0 1 1.5-1.5h7.2a1.5 1.5 0 0 1 1 .4l7.4 7.4a1.5 1.5 0 0 1 0 2.1l-7 7a1.5 1.5 0 0 1-2.1 0l-7.6-7.4a1.5 1.5 0 0 1-.4-.8z"/><path d="m9 15 6-6"/><circle cx="9.5" cy="9.5" r="1"/><circle cx="14.5" cy="14.5" r="1"/>',
  aside: '<path d="M7.5 4h9A1.5 1.5 0 0 1 18 5.5V20l-6-4.2L6 20V5.5A1.5 1.5 0 0 1 7.5 4z"/>',
  translate: '<path d="M3.5 6h9M8 4v2M5 11.5c3 0 5.6-2.4 6-5.5M5.8 8.2c.8 1.8 2.6 3 5 3.3M12 20l4.2-9.5L20.5 20M13.4 17h5.6"/>',
  inbox: '<path d="M3.5 13.5 6 5.5A2 2 0 0 1 7.9 4h8.2A2 2 0 0 1 18 5.5l2.5 8"/><path d="M3.5 13.5V18a2 2 0 0 0 2 2h13a2 2 0 0 0 2-2v-4.5H16l-1.5 2.5h-5L8 13.5z"/>',
  send: '<path d="M21 3 10.5 13.5"/><path d="M21 3 14.5 21l-4-7.5L3 9.5z"/>',
  sent: '<path d="M21 3 10.5 13.5"/><path d="M21 3 14.5 21l-4-7.5L3 9.5z"/>',
  draft: '<path d="M14.5 5.5l4 4M4 20l1-4.5L16 4.5a2 2 0 0 1 3 0l.5.5a2 2 0 0 1 0 3L8.5 19z"/>',
  archive: '<rect x="3" y="4" width="18" height="5" rx="1.5"/><path d="M5 9v9a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V9M10 13h4"/>',
  spam: '<path d="M21 12.5V7a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v10a2 2 0 0 0 2 2h8"/><path d="m4 7 8 6 8-6"/><path d="m16 15.5 5 5M21 15.5l-5 5"/>',
  star: '<path d="m12 3.8 2.5 5.1 5.6.8-4 3.9 1 5.6-5.1-2.7-5 2.7.9-5.6-4-3.9 5.6-.8z"/>',
  snooze: '<circle cx="12" cy="13" r="7.5"/><path d="M12 9.5V13l2.5 1.5M5 3.5 2.5 6M19 3.5 21.5 6"/>',
  label: '<path d="M3.5 12.2V5a1.5 1.5 0 0 1 1.5-1.5h7.2a1.5 1.5 0 0 1 1 .4l7.4 7.4a1.5 1.5 0 0 1 0 2.1l-7 7a1.5 1.5 0 0 1-2.1 0l-7.6-7.4a1.5 1.5 0 0 1-.4-.8z"/><circle cx="8" cy="8" r="1.5"/>',
  clip: '<path d="m20 11.5-8.3 8.3a5 5 0 0 1-7.1-7.1l8.5-8.5a3.3 3.3 0 0 1 4.7 4.7l-8.5 8.5a1.7 1.7 0 0 1-2.4-2.4l7.8-7.8"/>',
  reply: '<path d="M9.5 6.5 4 12l5.5 5.5"/><path d="M4 12h10a6 6 0 0 1 6 6v1"/>',
  replyAll: '<path d="M8 6.5 2.5 12 8 17.5"/><path d="M12.5 6.5 7 12l5.5 5.5"/><path d="M7 12h7.5a6 6 0 0 1 6 6v1"/>',
  forward: '<path d="m14.5 6.5 5.5 5.5-5.5 5.5"/><path d="M20 12H10a6 6 0 0 0-6 6v1"/>',
  mailOpen: '<path d="M3.5 10 12 4l8.5 6v9a1.5 1.5 0 0 1-1.5 1.5H5A1.5 1.5 0 0 1 3.5 19z"/><path d="m3.5 10 8.5 6 8.5-6"/>',
  mail: '<rect x="3" y="5" width="18" height="14" rx="2.5"/><path d="m4 7 8 6 8-6"/>',
  google: '<path d="M20.5 12.2c0-.6-.1-1.2-.2-1.8H12v3.4h4.8a4.1 4.1 0 0 1-1.8 2.7v2.2h2.9c1.7-1.6 2.6-3.9 2.6-6.5z"/><path d="M12 21c2.4 0 4.5-.8 5.9-2.2l-2.9-2.2c-.8.5-1.8.9-3 .9-2.3 0-4.3-1.6-5-3.7H4v2.3A9 9 0 0 0 12 21z"/>',
  cloud: '<path d="M7 18.5h10.5a4 4 0 0 0 .5-8 6 6 0 0 0-11.6 1.5A3.3 3.3 0 0 0 7 18.5z"/>',
  sync: '<path d="M20 12a8 8 0 0 1-14 5.3L4 15.5"/><path d="M4 20v-4.5h4.5"/><path d="M4 12a8 8 0 0 1 14-5.3L20 8.5"/><path d="M20 4v4.5h-4.5"/>',
  unread: '<rect x="3" y="5" width="18" height="14" rx="2.5"/><path d="m4 7 8 6 8-6"/><circle cx="19" cy="6" r="3" fill="currentColor" stroke="none"/>',
  download: '<path d="M12 4v12m0 0-5-5m5 5 5-5M4 18v1a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-1"/>',
  people: '<circle cx="9" cy="8" r="3.2"/><path d="M3 19.5a6 6 0 0 1 12 0"/><path d="M15.5 4.8a3.2 3.2 0 0 1 0 6.4M18 14a6 6 0 0 1 3 5.5"/>',
  keyboard: '<rect x="2.5" y="6" width="19" height="12" rx="2.5"/><path d="M6.5 10h.01M10 10h.01M13.5 10h.01M17 10h.01M7.5 14h9"/>',
  sliders: '<path d="M4 6h10M18 6h2M4 12h4M12 12h8M4 18h12M20 18h0"/><circle cx="16" cy="6" r="2"/><circle cx="10" cy="12" r="2"/><circle cx="18" cy="18" r="2"/>',

  home: '<path d="M4 10.5 12 4l8 6.5V19a1.5 1.5 0 0 1-1.5 1.5H15v-6H9v6H5.5A1.5 1.5 0 0 1 4 19z"/>',
  sets: '<rect x="4" y="7" width="13" height="13" rx="2.5"/><path d="M8 3.5h9.5A2.5 2.5 0 0 1 20 6v9.5"/>',
  quiz: '<circle cx="12" cy="12" r="8.5"/><path d="M9.6 9.4a2.5 2.5 0 0 1 4.8.9c0 1.7-2.4 2.2-2.4 3.7M12 17h.01"/>',
  games: '<path d="M7 8h10a4 4 0 0 1 4 4v2.5a3 3 0 0 1-5.4 1.8L14.5 15h-5l-1.1 1.3A3 3 0 0 1 3 14.5V12a4 4 0 0 1 4-4z"/><path d="M7.5 11v3M6 12.5h3M15.5 12h.01M17.5 13.5h.01"/>',
  review: '<path d="M4 12a8 8 0 1 0 2.4-5.7L4 8.5"/><path d="M4 4v4.5h4.5"/><path d="M12 8v4l2.5 1.5"/>',
  results: '<path d="M4 20V10M10 20V4M16 20v-7M21 20H3"/>',
  gear: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/>',
  shelf: '<g transform="scale(.046875)" fill="currentColor" stroke="none"><path d="M96 120a8 8 0 0 1 8-8h64a8 8 0 0 1 8 8v216H96z"/><path d="M196 184a8 8 0 0 1 8-8h48a8 8 0 0 1 8 8v152h-64z"/><path d="M274 159a8 8 0 0 1 5-10l59-20a8 8 0 0 1 10 5l66 202h-81z"/><rect x="64" y="368" width="384" height="24"/></g>',
  moveTo: '<path d="M3 7.5A2.5 2.5 0 0 1 5.5 5H9l2 2h7.5A2.5 2.5 0 0 1 21 9.5v7a2.5 2.5 0 0 1-2.5 2.5h-13A2.5 2.5 0 0 1 3 16.5z"/><path d="M8.5 13h7M13 10.5l2.5 2.5-2.5 2.5"/>',
  drive: '<path d="M3 7.5A2.5 2.5 0 0 1 5.5 5H9l2 2h7.5A2.5 2.5 0 0 1 21 9.5v7a2.5 2.5 0 0 1-2.5 2.5h-13A2.5 2.5 0 0 1 3 16.5z"/>',
  file: '<path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5"/>',
  pdf: '<path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5"/><path d="M8.5 16.5h7M8.5 13h4"/>',
  doc: '<path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5M8.5 12h7M8.5 15h7M8.5 18h4"/>',
  image: '<rect x="3" y="4" width="18" height="16" rx="3"/><circle cx="9" cy="10" r="1.8"/><path d="m21 16-5-5-9 9"/>',
  text: '<path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5M9 13h6M9 17h6"/>',
  upload: '<path d="M12 16V4m0 0-5 5m5-5 5 5M4 16v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2"/>',
  paste: '<rect x="6" y="4" width="12" height="17" rx="2"/><path d="M9 4V3h6v1M9.5 10h5M9.5 13.5h5M9.5 17h3"/>',
  bulb: '<path d="M9 18h6M10 21h4M12 3a6 6 0 0 0-3.5 10.9c.6.5 1 1.2 1 2V16h5v-.1c0-.8.4-1.5 1-2A6 6 0 0 0 12 3z"/>',
  sparkle: '<path d="M12 3.5 13.8 9l5.7 1.8-5.7 1.9L12 18.5l-1.8-5.8-5.7-1.9L10.2 9z"/><path d="M19 3v3M17.5 4.5h3"/>',
  more: '<circle cx="5.5" cy="12" r="1.3"/><circle cx="12" cy="12" r="1.3"/><circle cx="18.5" cy="12" r="1.3"/>',
  chevR: '<path d="m9 6 6 6-6 6"/>', chevL: '<path d="m15 6-6 6 6 6"/>', chevD: '<path d="m6 9 6 6 6-6"/>', chevU: '<path d="m6 15 6-6 6 6"/>',
  x: '<path d="M6 6l12 12M18 6 6 18"/>', check: '<path d="m5 12.5 4.5 4.5L19 7.5"/>', printer: '<path d="M7 9V4h10v5M7 17H5a2 2 0 0 1-2-2v-4a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v4a2 2 0 0 1-2 2h-2M7 14h10v6H7z"/>',
  check2: '<circle cx="12" cy="12" r="8.5"/><path d="m8.5 12 2.5 2.5 4.5-5"/>', x2: '<circle cx="12" cy="12" r="8.5"/><path d="m9.5 9.5 5 5M14.5 9.5l-5 5"/>',
  eye: '<path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z"/><circle cx="12" cy="12" r="3"/>',
  pencil: '<path d="M14.5 5.5l4 4M4 20l1-4.5L16 4.5a2 2 0 0 1 3 0l.5.5a2 2 0 0 1 0 3L8.5 19z"/>',
  trash: '<path d="M4 7h16M10 11v6M14 11v6M6 7l1 12a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-12M9 7V4h6v3"/>',
  minimize2: '<path d="M4 14h6v6M20 10h-6V4M14 10l7-7M3 21l7-7"/>',
  folder: '<path d="M3 6.5A1.5 1.5 0 0 1 4.5 5H9l2 2h8.5A1.5 1.5 0 0 1 21 8.5v9A1.5 1.5 0 0 1 19.5 19h-15A1.5 1.5 0 0 1 3 17.5z"/>',
  plus: '<path d="M12 5v14M5 12h14"/>', minus: '<path d="M5 12h14"/>',
  refresh: '<path d="M20 12a8 8 0 1 1-2.4-5.7L20 8.5"/><path d="M20 4v4.5h-4.5"/>',
  copy: '<rect x="8" y="8" width="12" height="12" rx="2.5"/><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2"/>',
  info: '<circle cx="12" cy="12" r="8.5"/><path d="M12 11v5M12 8h.01"/>',
  warn: '<path d="M12 4 2.8 19.5h18.4z"/><path d="M12 10v4.5M12 17h.01"/>',
  flag: '<path d="M5 21V4.5M5 4.5h11l-2 3.5 2 3.5H5"/>',
  clock: '<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/>',
  cal: '<rect x="3.5" y="5" width="17" height="15.5" rx="2.5"/><path d="M3.5 10h17M8 3v4M16 3v4"/>',
  calPlus: '<rect x="3.5" y="5" width="17" height="15.5" rx="2.5"/><path d="M3.5 10h17M8 3v4M16 3v4M12 13v5M9.5 15.5h5"/>',
  flame: '<path d="M12 21a6.5 6.5 0 0 0 6.5-6.5c0-4.5-4-6.5-4.5-10.5-2.5 1.5-4 4-4 6.5-1-.5-1.8-1.5-2-2.5-1.6 1.6-2.5 4-2.5 6.5A6.5 6.5 0 0 0 12 21z"/>',
  target: '<circle cx="12" cy="12" r="8.5"/><circle cx="12" cy="12" r="5"/><circle cx="12" cy="12" r="1.5"/>',
  bolt: '<path d="M13 3 5 13.5h6L10 21l8-10.5h-6z"/>',
  layers: '<path d="M12 4 3 8.5l9 4.5 9-4.5z"/><path d="m3 12.5 9 4.5 9-4.5M3 16.5 12 21l9-4.5"/>',
  cards: '<rect x="3" y="6" width="13" height="14" rx="2.5"/><path d="M8 3.5h10.5A2.5 2.5 0 0 1 21 6v11"/>',
  play: '<path d="M8 5.5v13l10.5-6.5z"/>', pause: '<path d="M8.5 5.5v13M15.5 5.5v13"/>',
  vol: '<path d="M4 9.5h3.5L12 5.5v13l-4.5-4H4z"/><path d="M15.5 9a4 4 0 0 1 0 6M18 6.5a7.5 7.5 0 0 1 0 11"/>',
  mute: '<path d="M4 9.5h3.5L12 5.5v13l-4.5-4H4z"/><path d="m16 9.5 5 5M21 9.5l-5 5"/>',
  shield: '<path d="M12 3.5 5 6v5.5c0 4.3 3 7.6 7 9 4-1.4 7-4.7 7-9V6z"/>',
  user: '<circle cx="12" cy="8" r="3.5"/><path d="M5 20a7 7 0 0 1 14 0"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2.5v2M12 19.5v2M4.6 4.6 6 6M18 18l1.4 1.4M2.5 12h2M19.5 12h2M4.6 19.4 6 18M18 6l1.4-1.4"/>',
  moon: '<path d="M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5z"/>',
  plug: '<path d="M9 3v5M15 3v5M6 8h12v3a6 6 0 0 1-12 0zM12 17v4"/>',
  lock: '<rect x="5" y="11" width="14" height="9" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/>',
  key: '<circle cx="8" cy="15" r="4"/><path d="m11 12 9-9M17 6l3 3M15 8l2 2"/>',
  signout: '<path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><path d="m16 17 5-5-5-5"/><path d="M21 12H9"/>',
  menu: '<path d="M4 7h16M4 12h16M4 17h16"/>',
  minus: '<path d="M5 12h14"/>',
  maximize: '<path d="M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7"/>',
  smile: '<circle cx="12" cy="12" r="8.5"/><path d="M8.5 14.5c1.9 2.2 5.1 2.2 7 0M9 9.5v.3M15 9.5v.3"/>',
  indent: '<path d="M4 6h16M11 10h9M11 14h9M4 18h16M4 9.5 7 12l-3 2.5"/>', outdent: '<path d="M4 6h16M11 10h9M11 14h9M4 18h16M7 9.5 4 12l3 2.5"/>',
  alignLeft: '<path d="M4 6h16M4 10h10M4 14h16M4 18h10"/>', alignCenter: '<path d="M4 6h16M7 10h10M4 14h16M7 18h10"/>',
  alignRight: '<path d="M4 6h16M10 10h10M4 14h16M10 18h10"/>', alignJustify: '<path d="M4 6h16M4 10h16M4 14h16M4 18h16"/>',
  marker: '<path d="m9 11-4 4v3h6l3-3"/><path d="m9 11 7-7 5 5-7 7z"/>',
  eraser: '<path d="m7 20-4-4a2 2 0 0 1 0-2.8L13 3.5a2 2 0 0 1 2.8 0l5 5a2 2 0 0 1 0 2.8L12 20z"/><path d="M7 20h14M8.5 8.5l7 7"/>',
  bold: '<path d="M7 5h6a3.5 3.5 0 0 1 0 7H7z"/><path d="M7 12h7a3.5 3.5 0 0 1 0 7H7z"/>',
  italic: '<path d="M14 5h-4M14 19h-4M14 5l-4 14"/>',
  ulist: '<path d="M9 6h11M9 12h11M9 18h11"/><circle cx="4.5" cy="6" r="1"/><circle cx="4.5" cy="12" r="1"/><circle cx="4.5" cy="18" r="1"/>',
  olist: '<path d="M10 6h10M10 12h10M10 18h10"/><path d="M4 5l1-1v4M3.5 14.5a1.2 1.2 0 0 1 2 .9L4 17h2"/>',
  quote: '<path d="M7 7h4v5a4 4 0 0 1-4 4M15 7h4v5a4 4 0 0 1-4 4"/>',
  link: '<path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1"/><path d="M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1"/>',
  ext: '<path d="M14 4h6v6M20 4l-9 9M18 14v4.5A1.5 1.5 0 0 1 16.5 20h-11A1.5 1.5 0 0 1 4 18.5v-11A1.5 1.5 0 0 1 5.5 6H10"/>',
  disk: '<ellipse cx="12" cy="6" rx="8" ry="3"/><path d="M4 6v6c0 1.7 3.6 3 8 3s8-1.3 8-3V6M4 12v6c0 1.7 3.6 3 8 3s8-1.3 8-3v-6"/>',
  search: '<circle cx="11" cy="11" r="6.5"/><path d="m20 20-4.3-4.3"/>',
  collapse: '<path d="m11 17-5-5 5-5"/><path d="m18 17-5-5 5-5"/>', expand: '<path d="m6 17 5-5-5-5"/><path d="m13 17 5-5-5-5"/>',
  dotsV: '<circle cx="12" cy="5" r="1.6" fill="currentColor" stroke="none"/><circle cx="12" cy="12" r="1.6" fill="currentColor" stroke="none"/><circle cx="12" cy="19" r="1.6" fill="currentColor" stroke="none"/>',
  grip: '<circle cx="9" cy="6" r="1.2"/><circle cx="15" cy="6" r="1.2"/><circle cx="9" cy="12" r="1.2"/><circle cx="15" cy="12" r="1.2"/><circle cx="9" cy="18" r="1.2"/><circle cx="15" cy="18" r="1.2"/>',
  rocket: '<path d="M12 15.5 8.5 12C10 7 13.5 4 20 4c0 6.5-3 10-8 11.5z"/><path d="M8.5 12H5l2.5-3.5H11M12 15.5V19l3.5-2.5V13"/><path d="M6.5 16c-1.5.5-2 2.5-2 3.5 1 0 3-.5 3.5-2"/>',
  tower: '<path d="M6 21V9l-1.5-2V3.5h3v2h2v-2h5v2h2v-2h3V7L18 9v12z"/><path d="M10 21v-4a2 2 0 0 1 4 0v4"/>',
  match: '<rect x="3" y="4" width="7" height="7" rx="1.8"/><rect x="14" y="13" width="7" height="7" rx="1.8"/><path d="M10 7.5h3.5a2 2 0 0 1 2 2V13"/>',
  heart: '<path d="M12 20s-7.5-4.6-7.5-10A4.5 4.5 0 0 1 12 7.4 4.5 4.5 0 0 1 19.5 10c0 5.4-7.5 10-7.5 10z"/>',
  timer: '<circle cx="12" cy="13.5" r="7.5"/><path d="M12 9.5v4l2.5 2M9.5 2.5h5M12 2.5V6"/>',
  graph: '<path d="M4 4v16h16"/><path d="m7 15 4-5 3 3 5-6"/>',
  updown: '<path d="m8 9 4-4 4 4M8 15l4 4 4-4"/>',
  ban: '<circle cx="12" cy="12" r="8.5"/><path d="m6 6 12 12"/>',
  truck: '<path d="M3 6.5A1.5 1.5 0 0 1 4.5 5h8A1.5 1.5 0 0 1 14 6.5V16H3z"/><path d="M14 9h3.5l3.5 3.5V16h-7"/><circle cx="7" cy="17.5" r="1.8"/><circle cx="17" cy="17.5" r="1.8"/>',
  shirt: '<path d="M8.5 3 3 6l2 5 2.5-1v11h9V10l2.5 1 2-5-5.5-3a3.5 3.5 0 0 1-7 0z"/>',
  monitor: '<rect x="3" y="4" width="18" height="12" rx="2"/><path d="M9 20h6M12 16v4"/>',
  thumbUp: '<path d="M7 11v9H4v-9zM7 11l4-7c1.3 0 2.2 1 2 2.4L12.5 10H18a2 2 0 0 1 2 2.3l-1 6A2 2 0 0 1 17 20H7"/>',
  thumbDown: '<path d="M17 13V4h3v9zM17 13l-4 7c-1.3 0-2.2-1-2-2.4l.5-3.6H6a2 2 0 0 1-2-2.3l1-6A2 2 0 0 1 7 4h10"/>',
  receipt: '<path d="M6 3h12v18l-2-1.4-2 1.4-2-1.4-2 1.4-2-1.4L6 21z"/><path d="M9 8h6M9 12h6M9 16h3"/>',
  package: '<path d="M12 3 20 7.5v9L12 21l-8-4.5v-9z"/><path d="m4 7.5 8 4.5 8-4.5M12 12v9M8 5.3l8 4.4"/>',
  plane: '<path d="M21 15.5 13.5 11V5a1.5 1.5 0 0 0-3 0v6L3 15.5v2l7.5-2.5v4L8.5 20.5V22l3.5-1 3.5 1v-1.5l-2-1.5v-4l7.5 2.5z"/>',
  money: '<rect x="3" y="6" width="18" height="12" rx="2.5"/><circle cx="12" cy="12" r="2.5"/><path d="M6.5 9.5v.01M17.5 14.5v.01"/>',
  undo: '<path d="M9 14 4 9l5-5"/><path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11"/>',
  shieldX: '<path d="M12 3.5 5 6v5.5c0 4.3 3 7.6 7 9 4-1.4 7-4.7 7-9V6z"/><path d="m9.5 10 5 5M14.5 10l-5 5"/>',
  shieldOk: '<path d="M12 3.5 5 6v5.5c0 4.3 3 7.6 7 9 4-1.4 7-4.7 7-9V6z"/><path d="m9 12 2 2 4-4"/>',
  mailX: '<path d="M20.5 12V7.5A2.5 2.5 0 0 0 18 5H6a2.5 2.5 0 0 0-2.5 2.5v9A2.5 2.5 0 0 0 6 19h7"/><path d="m4 7 8 6 8-6M16 16l5 5M21 16l-5 5"/>',
  pen: '<path d="M12 20h8.5"/><path d="M16.5 4a2.1 2.1 0 0 1 3 3L7.5 19 3.5 20l1-4z"/>',
  sidebar: '<rect x="3" y="4" width="18" height="16" rx="3"/><path d="M9.5 4v16"/>',
  hash: '<path d="M5 9h14M5 15h14M10 4 8 20M16 4l-2 16"/>',
  bell: '<path d="M6 16.5V11a6 6 0 1 1 12 0v5.5l1.5 2h-15z"/><path d="M10 20.5a2 2 0 0 0 4 0"/>',
  contact: '<rect x="4" y="3" width="16" height="18" rx="3"/><circle cx="12" cy="10" r="2.8"/><path d="M7.5 17a4.5 4.5 0 0 1 9 0"/>',
  filter: '<path d="M4 5h16l-6 7.5V19l-4 1.5v-8z"/>',
  zap: '<path d="M13 3 5 13.5h6L10 21l8-10.5h-6z"/>',
  split: '<path d="M4 6h16M4 12h10M4 18h6"/>',
  wand: '<path d="m4 20 11-11M13 7l2-2 4 4-2 2"/><path d="M5 5v2M4 6h2M18 15v2M17 16h2M10 3v1.5"/>',
};
const ic = (name, cls = '') => `<svg class="svg ${cls}" viewBox="0 0 24 24" aria-hidden="true">${P[name] || P.file}</svg>`;
const folderIc = (color, cls = 'fi') => `<svg class="svg ${cls}" viewBox="0 0 24 24" aria-hidden="true" style="color:${color || 'var(--ink2)'}"><path d="M3 7.5A2.5 2.5 0 0 1 5.5 5H9l2 2h7.5A2.5 2.5 0 0 1 21 9.5v7a2.5 2.5 0 0 1-2.5 2.5h-13A2.5 2.5 0 0 1 3 16.5z" fill="currentColor" fill-opacity=".22"/></svg>`;

// ---------- Backend (Supabase) ----------
const CFG0 = window.LETTER_CONFIG || {};
const MISSING = [!CFG0.supabaseUrl && 'LETTER_SUPABASE_URL', !CFG0.supabaseKey && 'LETTER_SUPABASE_PUBLISHABLE_KEY'].filter(Boolean);
const SB_URL = String(CFG0.supabaseUrl || '').replace(/\/+$/, '');
const SB_KEY = CFG0.supabaseKey || '';
const sb = MISSING.length ? null : window.supabase.createClient(SB_URL, SB_KEY, { auth: { flowType: 'pkce', persistSession: true, autoRefreshToken: true, detectSessionInUrl: true, experimental: { passkey: true } } });
const errMsg = (e) => { const m = (e && (e.message || e.error_description || e.error)) || String(e || 'Something went wrong'); return /Failed to fetch|NetworkError|Load failed/i.test(m) ? 'Can’t reach Letter right now. Check your connection.' : m; };
const fail = (e, what, retry) => { console.warn(what, e); toast(`${what ? what + '. ' : ''}${errMsg(e)}`, { err: true, retry }); };
async function q(p) { const { data, error } = await p; if (error) throw error; return data; }
async function authHeaders() { const { data } = await sb.auth.getSession(); const t = data && data.session && data.session.access_token; return { apikey: SB_KEY, Authorization: 'Bearer ' + (t || SB_KEY) }; }

// ---------- State ----------
const SET_KEY = 'letter.settings.v1';
// Device-and-account preferences. Theme applies right away; the rest saves to mail_settings so every device agrees.
const DEF = { theme: 'system', accent: '', rows: 'two', readerWidth: 'default', markRead: 'open', conversation: true, images: 'show', shortcuts: true };
function loadLocal() { try { return { ...DEF, ...JSON.parse(localStorage.getItem(SET_KEY) || '{}') }; } catch (e) { return { ...DEF }; } }
const S = {
  me: { id: null, email: '', name: '', avatarUrl: null }, meta: {},
  cfg: loadLocal(),
  accounts: [], labels: [], config: null, counts: {}, loaded: false,
};
function saveLocal() { try { localStorage.setItem(SET_KEY, JSON.stringify(S.cfg)); } catch (e) {} }
// These are only ever changed one at a time (R.setPref), so a tab that has been open a while can't put back an old away
// reply or AI permission when it saves something else.
const OWN = ['categoryBySender', 'vacation', 'ai', 'templates', 'savedSearches', 'labelColors', 'notify', 'orderMute'];
async function saveSettingsRow(c, changed) {
  if (R.demo) return;
  const now = await q(sb.from('mail_settings').select('prefs').maybeSingle());
  const kept = {}; OWN.forEach((key) => { if (key !== changed && now && now.prefs && now.prefs[key] !== undefined) kept[key] = now.prefs[key]; });
  await q(sb.from('mail_settings').upsert({ user_id: S.me.id, prefs: { ...c, ...kept } }, { onConflict: 'user_id' }));
}

// ---------- Server calls (the `mail` Edge Function) ----------
const FN = SB_URL + '/functions/v1/mail';
class ApiError extends Error { constructor(code, message, extra) { super(message); this.code = code; Object.assign(this, extra || {}); } }
async function api(path, body) {
  if (R.demo) return R.demoApi(path, body);
  // Nothing waits forever: every request gives up and says so.
  const slow = /^(send|sync|unsubscribe|search_remote|retriage|verify|triage|attachment|raw|ai|edit_label|modify|empty_trash|delete_forever|imap_connect|imap_detect|imap_test|create_label)$/.test((body && body.action) || '');
  let r;
  try { r = await fetch(FN + path, { method: 'POST', headers: { ...(await authHeaders()), 'content-type': 'application/json' }, body: JSON.stringify(body || {}), signal: AbortSignal.timeout(slow ? 90_000 : 25_000) }); }
  catch (e) {
    const why = body && body.action === 'send' ? 'Letter didn’t hear back. Check Sent before sending it again.' : e && e.name === 'TimeoutError' ? 'Letter’s server took too long to answer.' : 'Letter couldn’t reach its server. Check your connection.';
    throw new ApiError('network', why, {});
  }
  let j = null; try { j = await r.json(); } catch (e) {}
  if (!r.ok) throw new ApiError((j && j.error) || 'http_' + r.status, (j && (j.message || j.error)) || 'Letter’s server didn’t answer (' + r.status + ')', j || {});
  return j;
}
const mailApi = (action, body = {}) => api('/api', { action, ...body });
// The Google Fonts list comes through its own small function, which holds the API key.
async function fontsApi() {
  if (R.demo) return R.demoApi('/fonts', {});
  const r = await fetch(SB_URL + '/functions/v1/mail-fonts', { method: 'POST', headers: await authHeaders(), signal: AbortSignal.timeout(25_000) });
  const j = await r.json().catch(() => null);
  if (!r.ok || !j) throw new ApiError('fonts', (j && j.message) || 'Couldn’t load the font list.', {});
  return j;
}

// ---------- Theme ----------
function themeOf(pref) { return pref === 'system' ? (matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark') : pref === 'light' ? 'light' : 'dark'; }
function applyTheme(pref) {
  const light = themeOf(pref || S.cfg.theme) === 'light';
  document.documentElement.dataset.theme = light ? 'light' : 'dark';
  if (document.body) { const v = R.lookOf || ((k) => S.cfg[k]); document.body.classList.toggle('one', v('rows') === 'one'); document.body.dataset.fs = v('textSize') || 'm'; document.body.dataset.rw = v('readerWidth') || 'default'; }
  const m = document.querySelector('meta[name="theme-color"]'); if (m) m.content = light ? '#FAFAF8' : '#161616';
}
// ---------- One look for Letter, Daylight and Shelf (js/look.js): the theme and accent are the account's ----------
// Changed here, in Daylight or in Shelf, it is the same everywhere. S.cfg keeps the copy Letter paints with.
function showLook(l) {
  S.cfg = { ...S.cfg, theme: l.mode, accent: l.accent }; saveLocal(); applyTheme();
  if (R.lookChanged) R.lookChanged();
  if (S.loaded && R.paintMail && R.route && R.route.name === 'mail') R.paintMail();
}
R.pickLook = (p) => {
  const mode = p.theme || S.cfg.theme, accent = p.accent != null ? p.accent : S.cfg.accent || '';
  JNLook.pick(mode, accent); showLook({ mode, accent });
};
JNLook.connect({
  own: () => ({ mode: S.cfg.theme, accent: S.cfg.accent }), apply: showLook,
  save: async (data) => { if (R.demo) return; const r = await sb.auth.updateUser({ data }); if (r.error) throw r.error; },
});

// ---------- Browser tab: what you're looking at and the unread count in the title; the icon (favicon.svg) never changes with it ----------
function updateTitle() {
  const M = R.MAIL || {}, route = (R.route || {}).name, n = S.loaded ? (S.counts.inbox || 0) : 0;
  let title = 'Letter';
  if (S.loaded) {
    const head = M.open && M.open.msgs && M.open.msgs.length ? M.open.msgs[M.open.msgs.length - 1] : null;
    let view;
    if (route === 'contacts') view = 'Contacts';
    else if (route === 'mail' && head) view = head.subject || '(no subject)';
    else if (M.q) view = 'Search: ' + M.q;
    else if (M.label) view = ((S.labels || []).find((l) => l.id === M.label) || {}).name || 'Label';
    else view = ((R.FOLDERS || []).find((f) => f[0] === M.folder) || [0, 'Inbox'])[1];
    const count = view === 'Inbox' && route === 'mail' && !head && n ? ` (${n})` : '';
    title = `${view}${count} - Letter`;
  }
  if (document.title !== title) document.title = title;
}
R.updateTitle = updateTitle;
matchMedia('(prefers-color-scheme: light)').addEventListener('change', () => { if ((R.draftTheme || S.cfg.theme) === 'system') applyTheme('system'); });

// ---------- Toasts ----------
function toast(text, undo, opts = {}) {
  const w = $('#toasts'); if (!w) return;
  if (typeof undo === 'object' && undo) { opts = undo; undo = opts.undo || null; }
  const el = document.createElement('div'); el.className = 'toast' + (opts.err ? ' err' : ''); el.setAttribute('role', opts.err ? 'alert' : 'status'); el.dataset.at = Date.now();
  el.innerHTML = `${opts.icon ? `<span class="t-ic">${ic(opts.icon, 'sm')}</span>` : ''}<span>${esc(text)}</span>${undo ? `<button>${esc(opts.undoLabel || 'Undo')}</button>` : ''}${opts.retry ? '<button data-retry>Retry</button>' : ''}`;
  const kill = () => { el.classList.add('out'); setTimeout(() => el.remove(), 220); };
  if (undo) el.querySelector('button').onclick = () => { undo(); kill(); };
  if (opts.retry) el.querySelector('[data-retry]').onclick = () => { opts.retry(); kill(); };
  while (w.children.length > 2) w.firstChild.remove();
  w.appendChild(el);
  setTimeout(kill, opts.ms || (undo || opts.retry ? 7000 : 3400));
  return { close: kill };
}

// ---------- Menus (Shelf's) ----------
let menuEl = null;
function dropMenus() { menuEl = null; $$('body > .menu').forEach((m) => m.remove()); }
function closeMenu() {
  if (!menuEl) return;
  const m = menuEl; menuEl = null;
  if (m._anchor && m._anchor.setAttribute) m._anchor.setAttribute('aria-expanded', 'false');
  if (calmMotion()) return m.remove();
  m.classList.add('out'); m.style.pointerEvents = 'none'; setTimeout(() => m.remove(), 140);
}
// What an account's service is called: Gmail, Outlook, or for any other mail server the service's own name.
const SERVICES = [[/mail\.me\.com$/, 'iCloud'], [/yahoo\.com$/, 'Yahoo'], [/aol\.com$/, 'AOL'], [/fastmail\.com$/, 'Fastmail'], [/zoho\.com$/, 'Zoho'], [/gmx\.(com|net)$/, 'GMX'], [/yandex\.com$/, 'Yandex'], [/hostinger\.com$/, 'Hostinger'], [/privateemail\.com$/, 'Namecheap']];
R.provName = (a) => {
  const p = a && a.provider ? a.provider : a;
  if (p === 'gmail') return 'Gmail'; if (p === 'outlook') return 'Outlook'; if (p !== 'imap') return 'your mail account';
  const host = ((a.server || {}).imap || {}).host || '';
  return (SERVICES.find(([re]) => re.test(host)) || [])[1] || LOGOS[R.provKey(a)] || String(a.email || '').split('@')[1] || 'Mail server';
};
// Accounts on some mail servers can receive in Letter but not send.
R.canSend = (a) => a.provider !== 'imap' || (a.scopes || []).includes('smtp');
// Which service an account (or a picker entry) is, for its logo. The files are in assets/providers, shared with the iPhone app.
const HOSTS = [[/mail\.me\.com$/, 'icloud'], [/(^|\.)yahoo\.com$|\.mail\.yahoo\.com$/, 'yahoo'], [/aol\.com$/, 'aol'], [/fastmail\.com$/, 'fastmail'], [/(^|\.)zoho\.com$/, 'zoho']];
const DOMAINS = { 'icloud.com': 'icloud', 'me.com': 'icloud', 'mac.com': 'icloud', 'yahoo.com': 'yahoo', 'ymail.com': 'yahoo', 'aol.com': 'aol', 'fastmail.com': 'fastmail', 'fastmail.fm': 'fastmail', 'zoho.com': 'zoho' };
const LOGOS = { gmail: 'Gmail', outlook: 'Outlook', icloud: 'iCloud', yahoo: 'Yahoo', fastmail: 'Fastmail', zoho: 'Zoho', aol: 'AOL' };
const TWO = ['yahoo', 'fastmail', 'aol'];   // these have their own file for dark backgrounds
R.provKey = (a) => {
  if (typeof a === 'string') return LOGOS[a] ? a : 'imap';
  if (!a || a.provider !== 'imap') return (a && a.provider) || 'imap';
  const host = ((a.server || {}).imap || {}).host || '';
  return (HOSTS.find(([re]) => re.test(host)) || [])[1] || DOMAINS[String(a.email || '').split('@')[1]] || 'imap';
};
// The providers' marks, small enough to sit on an account row or a list line.
const provLogo = (a) => {
  const k = R.provKey(a);
  if (k === 'imap') return '<svg class="plogo own" viewBox="0 0 24 24" aria-label="Mail" role="img"><rect x="3" y="5" width="18" height="14" rx="2.6" fill="none" stroke="currentColor" stroke-width="1.7"/><path d="M3.8 7.2 12 13l8.2-5.8" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/></svg>';
  const img = (f, c) => `<img${c ? ` class="${c}"` : ''} src="${window.LETTER_BASE || '/'}assets/providers/${f}.svg" alt="">`;
  return `<span class="plogo p-${k}" role="img" aria-label="${LOGOS[k]}">${TWO.includes(k) ? img(k, 'lt') + img(k + '-dark', 'dk') : img(k)}</span>`;
};
const meAv = (cls) => S.me.avatarUrl ? `<span class="av ${cls} pic"><img src="${esc(S.me.avatarUrl)}" alt=""></span>` : `<span class="av ${cls}">${esc(initials(S.me.name || S.me.email))}</span>`;
function openMenu(at, items, opts = {}) {
  if (menuEl && at && menuEl._anchor === at) return closeMenu();
  closeMenu();
  const m = document.createElement('div'); m.className = opts.cls ? `menu ${opts.cls}` : 'menu'; m.setAttribute('role', 'menu');
  const checks = items.some((o) => o && 'check' in o); if (checks) m.classList.add('has-check');
  if (opts.filter) { m.insertAdjacentHTML('beforeend', `<div class="mfilter"><input type="text" placeholder="${esc(opts.filter === true ? 'Filter…' : opts.filter)}" aria-label="Filter"></div>`); }
  const hintHtml = (h) => String(h).length <= 9 && !/\s(to|or)\s/.test(h) ? `<span class="mk">${String(h).split(/\s*\+\s*|\s(?=then\s)/).map((k) => k === 'then' ? '<i>then</i>' : `<kbd>${esc(k)}</kbd>`).join('')}</span>` : `<span class="mk">${esc(h)}</span>`;
  items.filter(Boolean).forEach((o) => {
    if (o.sep) { m.insertAdjacentHTML('beforeend', '<div class="msep"></div>'); return; }
    if (o.head) { m.insertAdjacentHTML('beforeend', `<div class="mh">${esc(o.head)}</div>`); return; }
    if (o.who) { m.classList.add('acct'); m.insertAdjacentHTML('beforeend', `<div class="mwho">${meAv('s36')}<span class="who"><b>${esc(o.who.name || '')}</b>${o.who.email ? `<span>${esc(o.who.email)}</span>` : ''}</span></div>`); return; }
    if (o.inline) {
      const row = document.createElement('div'); row.className = 'mrow-inline'; row.setAttribute('role', 'group'); if (o.label) row.setAttribute('aria-label', o.label);
      o.inline.forEach((x) => { const b = document.createElement('button'); b.className = 'mi-in' + (x.on ? ' on' : ''); b.setAttribute('aria-pressed', !!x.on); b.innerHTML = (x.icon ? ic(x.icon, 'xs') : '') + esc(x.label); b.onclick = (e) => { e.stopPropagation(); if (o.keep) { row.querySelectorAll('button').forEach((y) => { y.classList.toggle('on', y === b); y.setAttribute('aria-pressed', y === b); }); x.run && x.run(); } else { closeMenu(); x.run && x.run(); } }; row.appendChild(b); });
      m.appendChild(row); return;
    }
    const b = document.createElement('button'); b.className = `mi ${o.danger ? 'danger' : ''} ${o.sub ? 'two' : ''}`; b.setAttribute('role', 'check' in o ? 'menuitemradio' : 'menuitem'); if ('check' in o) b.setAttribute('aria-checked', !!o.check);
    if (o.disabled) b.disabled = true;
    b.dataset.text = String(o.label + ' ' + (o.sub || '')).toLowerCase();
    const lead = o.lead ? o.lead : o.prov ? provLogo(o.prov) : o.acc ? `<i class="acc-av" style="--c:${o.acc.color}">${esc(o.acc.initial)}</i>` : o.av ? o.av : o.dot ? `<i class="cdot" style="--c:${o.dot}"></i>` : o.icon ? ic(o.icon, 'sm') : '';
    b.innerHTML = `<span class="mic">${lead}</span><span class="ml">${esc(o.label)}${o.sub ? `<span class="msub">${esc(o.sub)}</span>` : ''}</span>${o.hint ? hintHtml(o.hint) : ''}${o.check ? `<span class="mck">${ic('check', 'sm')}</span>` : checks ? '<span class="mck" aria-hidden="true"></span>' : ''}`;
    b.onclick = (e) => { e.stopPropagation(); closeMenu(); o.run && o.run(); };
    m.appendChild(b);
  });
  const fi = m.querySelector('.mfilter input');
  if (fi) fi.oninput = () => { const v = fi.value.trim().toLowerCase(); m.querySelectorAll('.mi').forEach((x) => { x.hidden = !!v && !x.dataset.text.includes(v); }); };
  if (fi) fi.onkeydown = (e) => { if (e.key === 'Enter') { const f = [...m.querySelectorAll('.mi')].find((x) => !x.hidden && !x.disabled); if (f) { e.preventDefault(); f.click(); } } if (e.key === 'ArrowDown') { const f = [...m.querySelectorAll('.mi')].find((x) => !x.hidden && !x.disabled); if (f) { e.preventDefault(); e.stopPropagation(); f.focus(); } } };
  // Type a letter to jump to the first item that starts with it (Notion, macOS menus)
  m.addEventListener('keydown', (e) => { if (e.target === fi || e.key.length !== 1 || e.metaKey || e.ctrlKey) return; const its = [...m.querySelectorAll('.mi:not([hidden]):not(:disabled)')]; const i = its.indexOf(document.activeElement); const nx = [...its.slice(i + 1), ...its.slice(0, i + 1)].find((x) => x.dataset.text.startsWith(e.key.toLowerCase())); if (nx) { e.preventDefault(); nx.focus(); } });
  const isEl = !!at.getBoundingClientRect;
  const col = isEl && at.closest ? at.closest('#sidebar, .main, .dialog, .cs') : null;
  const side = !!col && col.id === 'sidebar';
  const cb = col && (side || col.classList.contains('main') || col.classList.contains('cs')) ? col.getBoundingClientRect() : { left: 0, right: innerWidth };
  const lo = Math.max(8, cb.left + 8), hi = Math.min(innerWidth - 8, cb.right - 8);
  m.style.maxWidth = Math.max(200, Math.min(300, hi - lo)) + 'px';
  document.body.appendChild(m); menuEl = m; m._ev = window.event; m._anchor = isEl ? at : null;
  if (isEl && at.setAttribute) at.setAttribute('aria-expanded', 'true');
  const r = isEl ? at.getBoundingClientRect() : { left: at.x, right: at.x, top: at.y, bottom: at.y };
  const mw = m.offsetWidth, mh = m.offsetHeight, vh = innerHeight;
  let x = !isEl || side || opts.left ? r.left : r.right - mw;
  if (x < lo) x = Math.min(r.left, hi - mw); if (x + mw > hi) x = hi - mw; if (x < lo) x = lo;
  let y = r.bottom + 4, up = false;
  if (y + mh > vh - 8) { if (r.top - mh - 4 >= 8) { y = r.top - mh - 4; up = true; } else y = Math.max(8, vh - 8 - mh); }
  // The New menu opens next to the sidebar, level with its button, so it never covers the nav or the Review badge.
  if (opts.besideTop && side && innerWidth > 860) { const sbr = col.getBoundingClientRect(); x = Math.min(sbr.right + 8, innerWidth - mw - 8); y = Math.max(8, Math.min(r.top, vh - mh - 8)); up = false; }
  if (opts.beside && side && innerWidth > 860) { const sbr = col.getBoundingClientRect(); x = Math.min(sbr.right + 8, innerWidth - mw - 8); y = Math.max(8, Math.min(r.bottom - mh, vh - mh - 8)); up = true; }
  // Toolbars at the bottom of a sheet open their menus upwards whenever there is room.
  if (opts.up && isEl && r.top - mh - 4 >= 8) { y = r.top - mh - 4; up = true; }
  // Above its trigger and exactly as wide (the profile menu sits on the profile block).
  if (opts.above && isEl && r.width >= 200) { m.style.width = m.style.maxWidth = m.style.minWidth = Math.round(r.width) + 'px'; x = r.left; y = Math.max(8, r.top - m.offsetHeight - 6); up = true; }
  // Dropped from its trigger: left edges line up, and only the window (never the sidebar's inset) can move it.
  if (opts.under && isEl) { m.style.maxWidth = ''; x = Math.max(4, Math.min(r.left, innerWidth - m.offsetWidth - 8)); y = r.bottom + 4; up = false; }
  m.style.left = Math.round(x) + 'px'; m.style.top = Math.round(y) + 'px';
  const ox = Math.max(0, Math.min(mw, (isEl ? (r.left + r.right) / 2 : r.left) - x));
  m.style.transformOrigin = `${Math.round(ox)}px ${up ? '100%' : '0'}`;
  if (opts.keepFocus) { m.onmousedown = (e) => e.preventDefault(); return; }
  const first = fi || m.querySelector('.mi:not(:disabled)'); if (first) first.focus({ preventScroll: true });
}

// ---------- Dialogs (Shelf's) ----------
const layers = [];
function dropLayer(wrap) {
  if (calmMotion()) return wrap.remove();
  wrap.classList.add('closing'); wrap.style.pointerEvents = 'none'; setTimeout(() => wrap.remove(), 170);
}
function openDialog({ title, body, foot, cls = '', onMount, onClose, noClose }) {
  const wrap = document.createElement('div');
  wrap.innerHTML = `<div class="scrim"></div><div class="dialog ${cls}" role="dialog" aria-modal="true" aria-label="${esc(title)}">
    <div class="dlg-h"><h2>${esc(title)}</h2>${noClose ? '' : `<button class="icon-btn sm" data-x aria-label="Close">${ic('x')}</button>`}</div>
    <div class="dlg-b">${body}</div>${foot != null ? `<div class="dlg-f">${foot}</div>` : ''}</div>`;
  wrap.style.cssText = `position:relative;z-index:${100 + layers.length}`;
  $('#layer').appendChild(wrap);
  const close = () => { if (!wrap.isConnected || wrap.classList.contains('closing')) return; dropLayer(wrap); const i = layers.indexOf(entry); if (i > -1) layers.splice(i, 1); onClose && onClose(); };
  const entry = { close, el: wrap, sticky: !!noClose };
  layers.push(entry);
  if (!noClose) { wrap.querySelector('.scrim').onclick = close; wrap.querySelector('[data-x]').onclick = close; }
  $$('[data-cancel]', wrap).forEach((b) => b.onclick = close);
  const d = wrap.querySelector('.dialog');
  // A dialog never opens under a menu, and its button waits until the required fields are filled in.
  closeMenu(); if (R.closeSearchPop) R.closeSearchPop();
  onMount && onMount(d, close);
  const need = $$('[data-require]', d), okBtn = d.querySelector('[data-ok]');
  if (need.length && okBtn) {
    const check = () => { okBtn.disabled = need.some((i) => !i.value.trim() || (i.type === 'email' && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(i.value.trim()))); };
    need.forEach((i) => i.addEventListener('input', check)); check();
  }
  const f = d.querySelector('input:not([type=hidden]):not([type=file]), textarea, [autofocus]'); if (f) setTimeout(() => { f.focus(); if (f.select && f.dataset.sel !== 'no') f.select(); }, 30);
  return { el: d, close };
}
function confirmDialog({ title, text, ok = 'Delete', danger = true, run }) {
  openDialog({ title, body: `<p>${esc(text)}</p>`, foot: `<button class="btn ghost" data-cancel>Cancel</button><button class="btn ${danger ? 'danger solid' : 'primary'}" data-ok>${esc(ok)}</button>`,
    onMount: (d, close) => { const b = d.querySelector('[data-ok]'); b.onclick = () => { close(); run(); }; setTimeout(() => b.focus(), 30); } });
}
const tog = (key, on, extra = '') => `<button class="tog ${on ? 'on' : ''}" role="switch" aria-checked="${on}" data-tog="${key}" ${extra}></button>`;
const seg = (key, val, opts) => `<div class="seg" role="radiogroup">${opts.map(([v, l]) => `<button class="${String(val) === String(v) ? 'on' : ''}" data-seg="${key}" data-v="${v}" role="radio" aria-checked="${String(val) === String(v)}">${l}</button>`).join('')}</div>`;
const emptyHtml = (icon, title, sub, btns = '') => `<div class="es"><span class="es-badge">${ic(icon, 'lg')}</span><div class="es-title">${esc(title)}</div>${sub ? `<div class="es-sub">${sub}</div>` : ''}${btns ? `<div class="es-btns">${btns}</div>` : ''}</div>`;

// ---------- Profile (shared account: user_metadata.full_name / avatar_url, the same fields Daylight and Shelf use) ----------
const sharedName = () => String((S.meta && (S.meta.full_name || S.meta.name)) || '').trim();
const sharedAvatar = () => { const u = S.meta && S.meta.avatar_url; return typeof u === 'string' && /^https:\/\//.test(u) && S.me.id && u.includes('/' + S.me.id + '/') ? u : null; };
function applyProfile() { S.me.name = sharedName() || (S.me.email || '').split('@')[0] || 'You'; S.me.avatarUrl = sharedAvatar(); }
// ---------- One profile for Daylight, Shelf, Recall and Letter ----------
// public.account_profiles (id, email, full_name, avatar_url) is the shared record: an edit in any app lands there (a trigger copies the
// account's auth metadata into it) and every app reads it back. Letter loads it, listens for changes over Realtime, and looks again
// whenever the tab comes back into focus or every 30 s while visible (in case a socket dropped).
let profChan = null, profPoll = 0, profUid = null, profListening = false;
const ownsAvatar = (u) => typeof u === 'string' && /^https:\/\//.test(u) && !!S.me.id && u.includes('/avatars/' + S.me.id + '/');
function applyAccountProfile(p) {
  if (!p || !S.me.id || p.id !== S.me.id) return false;
  const name = String(p.full_name || '').trim(), av = ownsAvatar(p.avatar_url) ? p.avatar_url : null;
  let changed = false;
  if (name && name !== S.me.name) { S.me.name = name; changed = true; }
  if ((av || null) !== (S.me.avatarUrl || null)) { S.me.avatarUrl = av; changed = true; }
  if (p.email && p.email !== S.me.email) { S.me.email = p.email; changed = true; }
  if (changed) { S.meta = { ...S.meta, full_name: S.me.name, avatar_url: av }; R.renderSide && R.renderSide(); R.rerender && R.rerender(); }
  return changed;
}
async function fetchAccountProfile() {
  const r = await sb.from('account_profiles').select('id,email,full_name,avatar_url').eq('id', S.me.id).maybeSingle();
  return r && !r.error ? r.data : null;
}
function stopProfileSync() { clearInterval(profPoll); profPoll = 0; profUid = null; if (profChan) { try { sb.removeChannel(profChan); } catch (e) {} profChan = null; } }
function startProfileSync() {
  const uid = S.me.id; if (!uid || (profUid === uid && profChan)) return;
  stopProfileSync(); profUid = uid;
  let askedAt = 0;   // changes arrive over Realtime; this catches one that was missed
  const refetch = () => { if (S.me.id !== uid || Date.now() - askedAt < 30000) return; askedAt = Date.now(); fetchAccountProfile().then(applyAccountProfile, () => {}); };
  try { profChan = sb.channel('account-profile-' + uid).on('postgres_changes', { event: '*', schema: 'public', table: 'account_profiles', filter: 'id=eq.' + uid }, (m) => applyAccountProfile(m && m.new)).subscribe(); } catch (e) { profChan = null; }
  profPoll = setInterval(() => { if (!document.hidden) refetch(); }, 5 * 60000);
  if (!profListening) { profListening = true; document.addEventListener('visibilitychange', () => { if (!document.hidden && profUid) refetch(); }); window.addEventListener('focus', () => { if (profUid) refetch(); }); }
  refetch();
}
async function avatarPng(file) {
  let src;
  try { src = await createImageBitmap(file); }
  catch (e) { src = await new Promise((res, rej) => { const im = new Image(); im.onload = () => res(im); im.onerror = () => rej(new Error('bad image')); im.src = URL.createObjectURL(file); }); }
  const w = src.width, h = src.height, side = Math.min(w, h); if (!side) throw new Error('bad image');
  const c = document.createElement('canvas'); c.width = c.height = Math.min(256, side);
  const g = c.getContext('2d'); g.imageSmoothingQuality = 'high';
  g.drawImage(src, (w - side) / 2, (h - side) / 2, side, side, 0, 0, c.width, c.height);
  return new Promise((r) => c.toBlob(r, 'image/png'));
}
async function setAvatar(file) {
  let blob; try { blob = await avatarPng(file); } catch (e) { return toast('Couldn’t read that image. Try a JPG, PNG or WebP.'); }
  toast('Uploading your photo…');
  const path = `${S.me.id}/avatar.png`, store = sb.storage.from('avatars');
  try {
    const { error } = await store.upload(path, blob, { upsert: true, contentType: 'image/png', cacheControl: '3600' }); if (error) throw error;
    const pub = store.getPublicUrl(path).data.publicUrl, url = pub + (pub.indexOf('?') === -1 ? '?' : '&') + 'v=' + Date.now();
    const r = await sb.auth.updateUser({ data: { avatar_url: url } }); if (r.error) throw r.error;
    S.meta = (r.data && r.data.user && r.data.user.user_metadata) || { ...S.meta, avatar_url: url };
    applyProfile(); R.renderSide && R.renderSide(); R.rerender && R.rerender();
    toast('Profile photo updated in Letter, Daylight, Shelf and Recall');
  } catch (e) { fail(e, 'Couldn’t update your photo'); }
}
async function removeAvatar() {
  try {
    const r = await sb.auth.updateUser({ data: { avatar_url: null } }); if (r.error) throw r.error;
    S.meta = (r.data && r.data.user && r.data.user.user_metadata) || { ...S.meta, avatar_url: null };
    sb.storage.from('avatars').remove([`${S.me.id}/avatar.png`]).catch(() => {});
    applyProfile(); R.renderSide && R.renderSide(); R.rerender && R.rerender();
    toast('Profile photo removed');
  } catch (e) { fail(e, 'Couldn’t remove your photo'); }
}


function pickFile(accept, multiple) {
  return new Promise((res) => {
    const inp = document.createElement('input'); inp.type = 'file'; inp.accept = accept || ''; inp.multiple = !!multiple;
    inp.onchange = () => res([...(inp.files || [])]); inp.click();
  });
}

const ROUTES = [];
Object.assign(R, {
  ROUTES, addRoute: (re, name, fn) => ROUTES.push({ re, name, fn }),
  $, $$, esc, pl, KB, MB, GB, sleep, fmtSize, fmtDate, fmtTime, fmtDay, fmtAgo, initials, pct, uuid, calmMotion,
  P, ic, folderIc,
  SB_URL, SB_KEY, MISSING, sb, errMsg, fail, q, authHeaders, FN, api, mailApi, fontsApi, ApiError,
  S, DEF, saveLocal, themeOf, applyTheme, toast, menu: { open: openMenu, close: closeMenu, drop: dropMenus, get el() { return menuEl; } },
  openMenu, closeMenu, dropMenus, layers, openDialog, confirmDialog, tog, seg, emptyHtml, meAv, provLogo, saveSettingsRow,
  sharedName, sharedAvatar, applyProfile, applyAccountProfile, startProfileSync, stopProfileSync, setAvatar, removeAvatar, pickFile,
});
// Tooltips are drawn on the page itself, so no sheet, menu or scrolling area can clip or cover them.
let tip = null, tipFor = null, tipT = 0;
const hideTip = () => { clearTimeout(tipT); tipFor = null; if (tip) { tip.remove(); tip = null; } };
function showTip(el) {
  if (!el.isConnected || el.getAttribute('aria-expanded') === 'true') return;
  tip = document.createElement('div'); tip.className = 'tipx'; tip.setAttribute('role', 'tooltip'); tip.textContent = el.dataset.tip;
  document.body.appendChild(tip);
  const r = el.getBoundingClientRect(), w = tip.offsetWidth, h = tip.offsetHeight;
  const above = el.hasAttribute('data-tip-up') ? r.top - h - 6 >= 4 : r.bottom + 6 + h > innerHeight - 4;
  tip.style.left = Math.round(Math.max(6, Math.min(innerWidth - w - 6, r.left + r.width / 2 - w / 2))) + 'px';
  tip.style.top = Math.round(above ? r.top - h - 6 : r.bottom + 6) + 'px';
}
document.addEventListener('pointerover', (e) => {
  if (e.pointerType === 'touch') return;
  const el = e.target.closest && e.target.closest('[data-tip]');
  if (el === tipFor) return;
  hideTip();
  if (el) { tipFor = el; tipT = setTimeout(() => showTip(el), 380); }
});
['pointerdown', 'keydown', 'scroll'].forEach((t) => document.addEventListener(t, () => { clearTimeout(tipT); if (tip) { tip.remove(); tip = null; } }, true));
})();

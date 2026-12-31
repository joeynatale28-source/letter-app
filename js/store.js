/* Letter — the mail this browser keeps. List rows (never message text) live here and in IndexedDB, so every mailbox opens
   from what is already on the device. After that Supabase is asked one question, "what changed since last time?"
   (mail_changes), instead of being asked for each list, count, order and setting again.
   The newest CAP messages are kept. A mailbox that goes further back reads the rest page by page as you scroll. */
(() => {
'use strict';
const R = window.R;
const { S, sb, q } = R;
const CAP = 3000, PAGE = 300;
const ST = (R.store = { on: true, rows: new Map(), complete: false, ready: false });
let cursor = null, floor = null, meta = {}, sorted = null, uidOf = null;
const PAGES = new Map();   // view -> { at, id } to read before, or null when there is nothing older

// ---------- The browser's copy ----------
let db = null;
const open = () => db || (db = new Promise((ok, no) => {
  const rq = indexedDB.open('letter-mail', 1);
  rq.onupgradeneeded = () => { rq.result.createObjectStore('rows', { keyPath: 'id' }); rq.result.createObjectStore('meta', { keyPath: 'k' }); };
  rq.onsuccess = () => { rq.result.onversionchange = () => { rq.result.close(); db = null; }; ok(rq.result); };
  rq.onerror = rq.onblocked = () => no(rq.error || new Error('blocked'));
}));
const read = (store, key) => open().then((d) => new Promise((ok, no) => { const o = d.transaction(store).objectStore(store), rq = key ? o.get(key) : o.getAll(); rq.onsuccess = () => ok(rq.result); rq.onerror = () => no(rq.error); }));
// Rows and the point they are read up to are saved together, so the copy never claims to be newer than it is.
function keep(put, gone, clear) {
  const uid = uidOf; if (!uid || S.me.id !== uid) return;
  const m = { ...meta, k: 'mail', uid, cursor, floor, complete: ST.complete };
  open().then((d) => { if (uidOf !== uid) return; const t = d.transaction(['rows', 'meta'], 'readwrite'), r = t.objectStore('rows'); if (clear) r.clear(); put.forEach((x) => r.put(x)); gone.forEach((id) => r.delete(id)); t.objectStore('meta').put(m); }).catch(() => {});
}
const reset = () => { ST.rows = new Map(); ST.complete = false; ST.ready = false; cursor = floor = sorted = null; meta = {}; PAGES.clear(); };
ST.drop = () => { reset(); uidOf = null; try { if (db) db.then((d) => d.close()).catch(() => {}); db = null; indexedDB.deleteDatabase('letter-mail'); } catch (e) {} };
// What was known last time, or null on a first visit (or when someone else used this browser).
ST.open = async (uid) => {
  reset(); uidOf = uid; if (!ST.on) return null;
  try {
    const slow = new Promise((ok) => setTimeout(ok, 1500, null));
    const got = await Promise.race([Promise.all([read('meta', 'mail'), read('rows')]), slow]);
    if (!got || uidOf !== uid) return null;
    const [m, rows] = got;
    if (!m || m.uid !== uid) { if (m || rows.length) keep([], [], true); return null; }
    if (!m.cursor || !(m.accounts || []).length) return null;
    cursor = m.cursor; floor = m.floor; ST.complete = !!m.complete; meta = { accounts: m.accounts, labels: m.labels, prefs: m.prefs, drafts: m.drafts, orders: m.orders, senders: m.senders, dismissals: m.dismissals };
    ST.rows = new Map(rows.map((x) => [x.id, x])); ST.ready = true;
    return meta;
  } catch (e) { return null; }
};
// Contacts are kept too: read again once a day, and after an edit.
ST.contacts = () => (ST.on && S.me.id ? read('meta', 'contacts').then((c) => (c && c.uid === S.me.id ? c : null)).catch(() => null) : Promise.resolve(null));
ST.keepContacts = (rows) => { const uid = S.me.id; if (ST.on && uid && uid === uidOf) open().then((d) => d.transaction('meta', 'readwrite').objectStore('meta').put({ k: 'contacts', uid, at: Date.now(), rows })).catch(() => {}); };

// Newest first, the same order the server pages in.
ST.all = () => sorted || (sorted = [...ST.rows.values()].sort((x, y) => (x.received_at < y.received_at ? 1 : x.received_at > y.received_at ? -1 : x.id < y.id ? 1 : -1)));
// A change this browser just made, before the server repeats it back.
ST.patch = (ids, fn) => { const put = []; for (const id of ids) { const m = ST.rows.get(id); if (m) { const x = fn(m); ST.rows.set(id, x); put.push(x); } } if (put.length) { sorted = null; keep(put, []); } };
ST.forget = (ids) => { const gone = ids.filter((id) => ST.rows.delete(id)); if (gone.length) { sorted = null; keep([], gone); } };

// ---------- What changed ----------
async function run(full) {
  const uid = S.me.id; if (!uid) return { changed: false };
  uidOf = uid;
  let changed = false, all = full, last = null;
  for (let i = 0; i < 200; i++) {
    const first = !cursor;
    const r = await q(sb.rpc('mail_changes', { p_since: cursor, p_full: !!all, p_limit: PAGE }));
    if (S.me.id !== uid || uidOf !== uid) return { changed: false };
    if (r.reset) { reset(); all = true; continue; }
    const put = [], gone = [];
    for (const m of r.rows) { const had = ST.rows.get(m.id); if (!had || had.updated_at !== m.updated_at) { ST.rows.set(m.id, m); put.push(m); } }
    for (const id of r.gone) if (ST.rows.delete(id)) gone.push(id);
    if (put.length || gone.length) { changed = true; sorted = null; }
    if (first) { const end = r.rows[r.rows.length - 1]; ST.complete = !r.more; floor = r.more && end ? { at: end.received_at, id: end.id } : null; }
    cursor = r.next; last = r;
    const orders = first || all ? r.orders : r.orders.length ? [...r.orders, ...(meta.orders || []).filter((o) => !r.orders.some((x) => x.id === o.id))] : meta.orders;
    meta = { ...meta, accounts: r.accounts, labels: r.labels, prefs: r.prefs, drafts: r.drafts, orders, ...(r.senders ? { senders: r.senders, dismissals: r.dismissals } : {}) };
    keep(put, gone, first); ST.ready = true; all = false;
    if (first || !r.more) break;
  }
  if (last && ST.took) ST.took({ ...meta, full: !!last.senders });
  return { changed };
}
// Calls made together share one request. A call made while one is running gets a new one, because it may follow a change.
let running = null, waiting = null;
R.pull = (full) => {
  if (!ST.on || !S.me.id) return Promise.resolve({ changed: false });
  if (waiting) { waiting.full = waiting.full || full; return waiting.p; }
  const w = (waiting = { full, p: null });
  w.p = (async () => {
    if (running) await running.catch(() => {}); else await null;
    waiting = null; ST.at = Date.now();
    const mine = (running = run(w.full)); try { return await mine; } finally { if (running === mine) running = null; }
  })();
  return w.p;
};

// ---------- Mail further back ----------
const add = (rows) => { const put = rows.filter((m) => !ST.rows.has(m.id)); put.forEach((m) => ST.rows.set(m.id, m)); if (put.length) sorted = null; return put; };
let filling = null;
// Behind the first screen: the rest of the mail, newest first, up to the cap. Past it, only what a count badge needs.
ST.fill = () => filling || (filling = (async () => {
  const uid = S.me.id; let n = 0;
  while (!ST.complete && floor && ST.rows.size < CAP && S.me.id === uid && uidOf === uid) {
    const r = await q(sb.rpc('mail_page', { p_before: floor.at, p_before_id: floor.id, p_limit: PAGE }));
    if (S.me.id !== uid || uidOf !== uid) return 0;
    const put = add(r.rows); n += put.length; floor = r.next; ST.complete = !r.next; keep(put, []);
  }
  if (!ST.complete && floor && !meta.badged) {
    for (let from = 0; from < 5000; from += 1000) {
      const rows = await q(sb.from('mail_list').select('*').eq('older', false).lte('received_at', floor.at).or(`folder.in.(inbox,spam),and(folder.eq.trash,is_read.eq.false),is_starred.is.true,snoozed_until.gt.${new Date().toISOString()},and(labels.neq.{},is_read.eq.false)`).order('received_at', { ascending: false }).order('id').range(from, from + 999));
      if (S.me.id !== uid || uidOf !== uid) return 0;
      const put = add(rows); n += put.length; keep(put, []); if (rows.length < 1000) break;
    }
    meta.badged = true; keep([], []);
  }
  return n;
})().finally(() => { filling = null; }));
// False on a first visit until the whole Inbox has been read, so a part of it is never shown as all of it.
ST.filled = () => !ST.on || ST.complete || !!meta.badged;
// Everything in the Inbox, Starred and Snoozed is always here; other mailboxes may continue on the server.
const whole = (v) => ST.complete || ['inbox', 'starred', 'snoozed'].includes(v.folder) && !v.label;
const keyOf = (v) => [v.folder, v.account || '', v.label || ''].join('|');
ST.more = (v) => ST.on && !v.q && !whole(v) && PAGES.get(keyOf(v)) !== null;
// How far back a mailbox has been read without a gap. Anything kept from before that waits its turn.
ST.edge = (v) => (ST.more(v) ? PAGES.get(keyOf(v)) || floor : null);
ST.older = async (v, pids) => {
  const uid = S.me.id, k = keyOf(v), at = PAGES.get(k) || floor; if (!at) return 0;
  const r = await q(sb.rpc('mail_page', { p_folder: v.label ? 'all' : v.folder, p_account: v.account || null, p_labels: v.label ? pids : null, p_before: at.at, p_before_id: at.id, p_limit: 100 }));
  if (S.me.id !== uid) return 0;
  PAGES.set(k, r.next); return add(r.rows).length;
};
})();

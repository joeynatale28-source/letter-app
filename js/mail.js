/* Letter — mail: data, the unified list, conversations, the reading pane, triage, shortcuts, live updates.
   Reads come straight from Supabase (RLS: your rows only). Anything that must change Gmail or Outlook goes through
   the `mail` Edge Function (R.mailApi), which updates the provider first and then Letter's copy. */
(() => {
'use strict';
const R = window.R;
const { $, $$, esc, ic, S, sb, q, toast, fail, openMenu, openDialog, errMsg } = R;
const BASE = window.LETTER_BASE || '/';

// ---------- Mailboxes ----------
R.FOLDERS = [['inbox', 'Inbox', 'inbox'], ['starred', 'Starred', 'star'], ['snoozed', 'Snoozed', 'snooze'],
  ['sent', 'Sent', 'send'], ['drafts', 'Drafts', 'draft'], ['archive', 'Archive', 'archive'], ['spam', 'Spam', 'spam'], ['trash', 'Trash', 'trash']];
const FOLDER_NAME = Object.fromEntries(R.FOLDERS.map(([k, l]) => [k, l])); FOLDER_NAME.all = 'All mail';
const LIST_COLS = 'id,account_id,thread_key,folder,labels,subject,from_name,from_email,to_addrs,cc_addrs,snippet,received_at,is_read,is_starred,has_attachments,is_invite,snoozed_until';
const STALE_MS = 10 * 60 * 1000; // the scheduled sync runs every 2 minutes; 10 minutes without a good sync is a problem
const nowIso = () => new Date().toISOString();

// ---------- Search operators (Gmail-style): from: to: subject: has:attachment is:unread|read|starred|snoozed
// in:inbox|archive|sent|drafts|trash|spam|all  label:  account:  before:/after: YYYY-MM-DD  newer_than:/older_than: 7d|2w|3m|1y
const FOLDER_ALIAS = { inbox: 'inbox', archive: 'archive', archived: 'archive', sent: 'sent', drafts: 'drafts', draft: 'drafts', trash: 'trash', bin: 'trash', spam: 'spam', junk: 'spam', all: 'all', anywhere: 'any', starred: 'starred', snoozed: 'snoozed' };
function parseQuery(raw) {
  const out = { text: [], from: [], to: [], subject: [], has: [], is: [], in: null, label: [], account: [], before: null, after: null, bad: [] };
  const re = /(-?)(\w+):("([^"]*)"|\S+)|"([^"]*)"|(\S+)/g; let m;
  const day = (v) => { const d = new Date(v.replace(/\//g, '-') + 'T00:00:00'); return isNaN(d) ? null : d; };
  const rel = (v) => { const x = /^(\d+)([dwmy])$/.exec(v); if (!x) return null; const d = new Date(); const n = +x[1]; ({ d: () => d.setDate(d.getDate() - n), w: () => d.setDate(d.getDate() - 7 * n), m: () => d.setMonth(d.getMonth() - n), y: () => d.setFullYear(d.getFullYear() - n) })[x[2]](); return d; };
  while ((m = re.exec(String(raw || '')))) {
    if (m[2]) {
      const k = m[2].toLowerCase(), v = (m[4] !== undefined ? m[4] : m[3]).trim(), vl = v.toLowerCase();
      if (!v) continue;
      if (k === 'from' || k === 'to' || k === 'subject' || k === 'label' || k === 'account') out[k].push(vl);
      else if (k === 'cc') out.to.push(vl);
      else if (k === 'has') out.has.push(vl);
      else if (k === 'is') out.is.push(vl);
      else if (k === 'in') { if (FOLDER_ALIAS[vl]) out.in = FOLDER_ALIAS[vl]; else out.label.push(vl); }
      else if (k === 'before' || k === 'after') { const d = day(v); if (d) out[k] = d; else out.bad.push(m[0]); }
      else if (k === 'newer_than' || k === 'older_than') { const d = rel(vl); if (d) out[k === 'newer_than' ? 'after' : 'before'] = d; else out.bad.push(m[0]); }
      else out.text.push(m[0]);
    } else out.text.push(m[5] !== undefined ? `"${m[5]}"` : m[6]);
  }
  out.text = out.text.join(' ').trim();
  return out;
}
R.parseQuery = parseQuery;
const ilk = (v) => '%' + v.replace(/[%_,()\\]/g, ' ').trim() + '%';
// Accounts and labels named in the query, matched by label, email or name
function qAccounts(pq) { return pq.account.length ? S.accounts.filter((a) => pq.account.some((x) => (a.label || '').toLowerCase().includes(x) || a.email.toLowerCase().includes(x) || provName(a.provider).toLowerCase() === x)).map((a) => a.id) : null; }
function qLabels(pq) { return pq.label.map((x) => S.labels.filter((l) => l.name.toLowerCase() === x || l.name.toLowerCase().replace(/\s+/g, '-') === x).map((l) => l.provider_id)); }
const addrText = (m) => [...(m.to_addrs || []), ...(m.cc_addrs || [])].map((x) => typeof x === 'string' ? x : (x.name || '') + ' ' + (x.email || x.address || '')).join(' ').toLowerCase();
// Checks one row against the parts of a query the database can't (to:/cc: live in JSON). demo.js uses it for everything.
R.matchesQuery = (m, pq, full) => {
  if (pq.to.length && !pq.to.every((x) => addrText(m).includes(x))) return false;
  if (!full) return true;
  const hay = (m.subject + ' ' + m.from_name + ' ' + m.from_email + ' ' + m.snippet).toLowerCase();
  if (pq.text && !pq.text.replace(/"/g, '').toLowerCase().split(/\s+/).filter((w) => w && w !== 'or').every((w) => w.startsWith('-') ? !hay.includes(w.slice(1)) : hay.includes(w))) return false;
  if (pq.from.length && !pq.from.every((x) => (m.from_name + ' ' + m.from_email).toLowerCase().includes(x))) return false;
  if (pq.subject.length && !pq.subject.every((x) => (m.subject || '').toLowerCase().includes(x))) return false;
  if (pq.has.includes('attachment') && !m.has_attachments) return false;
  if (pq.has.includes('invite') && !m.is_invite) return false;
  if (pq.is.includes('unread') && m.is_read) return false;
  if (pq.is.includes('read') && !m.is_read) return false;
  if (pq.is.includes('starred') && !m.is_starred) return false;
  if (pq.is.includes('snoozed') && !(m.snoozed_until > nowIso())) return false;
  const ac = qAccounts(pq); if (ac && !ac.includes(m.account_id)) return false;
  for (const ids of qLabels(pq)) if (!ids.some((id) => (m.labels || []).includes(id))) return false;
  if (pq.before && new Date(m.received_at) >= pq.before) return false;
  if (pq.after && new Date(m.received_at) < pq.after) return false;
  return true;
};
// Where a search looks: in:folder when given, otherwise everywhere but Trash and Spam
const searchFolder = (pq) => pq.in || (pq.is.includes('starred') ? 'starred' : pq.is.includes('snoozed') ? 'snoozed' : 'all');
R.searchFolder = searchFolder;

// ---------- Data (Supabase). js/demo.js swaps this for sample data on localhost. ----------
const D = {
  async accounts() { return q(sb.from('mail_accounts').select('id,provider,email,display_name,label,color,position,status,status_detail,account_kind,last_sync_at,last_sync_ok_at,last_error,signature_html,created_at,sync_state').order('position').order('created_at')); },
  async labels() { return q(sb.from('mail_labels').select('id,account_id,provider_id,name,color,kind').order('name')); },
  async settings() { return q(sb.from('mail_settings').select('prefs').maybeSingle()); },
  async unread(accountId) {
    let x = sb.from('mail_messages').select('id', { count: 'exact', head: true }).eq('folder', 'inbox').eq('is_read', false).or(`snoozed_until.is.null,snoozed_until.lt.${nowIso()}`);
    if (accountId) x = x.eq('account_id', accountId);
    const { count, error } = await x; if (error) throw error; return count || 0;
  },
  async drafts() { const { count } = await sb.from('mail_messages').select('id', { count: 'exact', head: true }).eq('folder', 'drafts'); return count || 0; },
  async list(v) {
    let x = sb.from('mail_messages').select(LIST_COLS);
    const pq = v.q ? parseQuery(v.q) : null;
    if (pq) {
      if (pq.text) x = x.textSearch('search', pq.text, { type: 'websearch', config: 'simple' });
      for (const f of pq.from) x = x.or(`from_email.ilike.${ilk(f)},from_name.ilike.${ilk(f)}`);
      for (const f of pq.subject) x = x.ilike('subject', ilk(f));
      if (pq.has.includes('attachment')) x = x.eq('has_attachments', true);
      if (pq.has.includes('invite')) x = x.eq('is_invite', true);
      if (pq.is.includes('unread')) x = x.eq('is_read', false);
      if (pq.is.includes('read')) x = x.eq('is_read', true);
      if (pq.is.includes('starred')) x = x.eq('is_starred', true);
      const ac = qAccounts(pq); if (ac) x = x.in('account_id', ac.length ? ac : ['00000000-0000-0000-0000-000000000000']);
      for (const ids of qLabels(pq)) x = x.overlaps('labels', ids.length ? ids : ['\u0000none']);
      if (pq.before) x = x.lt('received_at', pq.before.toISOString());
      if (pq.after) x = x.gte('received_at', pq.after.toISOString());
    }
    if (v.account) x = x.eq('account_id', v.account);
    if (v.label) { const l = S.labels.find((y) => y.id === v.label); if (l) x = x.contains('labels', [l.provider_id]); }
    const f = pq ? searchFolder(pq) : v.folder;
    if (f === 'inbox') x = x.eq('folder', 'inbox').or(`snoozed_until.is.null,snoozed_until.lt.${nowIso()}`);
    else if (f === 'starred') x = x.eq('is_starred', true).not('folder', 'in', '(trash,spam)');
    else if (f === 'snoozed') x = x.gt('snoozed_until', nowIso());
    else if (f === 'all') x = x.not('folder', 'in', '(trash,spam)');
    else if (f !== 'any') x = x.eq('folder', f);
    const rows = await q(x.order('received_at', { ascending: false }).limit(400));
    return pq && pq.to.length ? rows.filter((m) => R.matchesQuery(m, pq)) : rows;
  },
  async thread(accountId, key, inTrash) {
    let x = sb.from('mail_messages').select(LIST_COLS + ',reply_to,internet_id,attachments').eq('account_id', accountId).eq('thread_key', key);
    if (!inTrash) x = x.neq('folder', 'trash');
    return q(x.order('received_at', { ascending: true }).limit(100));
  },
  async message(id) { return q(sb.from('mail_messages').select('id,account_id,thread_key,folder').eq('id', id).maybeSingle()); },
  async snooze(ids, until) { return q(sb.from('mail_messages').update({ snoozed_until: until }).in('id', ids)); },
  async nextWake() { const r = await q(sb.from('mail_messages').select('snoozed_until').gt('snoozed_until', nowIso()).order('snoozed_until').limit(1)); return r && r[0] ? r[0].snoozed_until : null; },
};
R.D = D;

// ---------- Accounts: health in plain words ----------
R.isStale = (a) => a.status === 'active' && !!a.last_sync_ok_at && Date.now() - new Date(a.last_sync_ok_at).getTime() > STALE_MS;
R.acctProblem = (a) => a.status === 'reauth' ? 'Sign in again to keep this inbox up to date'
  : a.status === 'error' ? (a.status_detail || 'Sync is failing')
  : R.isStale(a) ? `Not synced since ${R.fmtAgo(a.last_sync_ok_at)}` : '';
R.syncLine = (a) => a.status === 'reauth' ? 'Needs you to sign in again' : !a.last_sync_ok_at ? (a.last_error ? 'First sync failed' : 'First sync running…') : `Synced ${R.fmtAgo(a.last_sync_ok_at)}`;
const acctOf = (id) => S.accounts.find((a) => a.id === id);
const provName = (p) => (p === 'gmail' ? 'Gmail' : 'Outlook');

async function loadCounts() {
  const per = await Promise.all(S.accounts.map((a) => R.D.unread(a.id).catch(() => 0)));
  const counts = { inbox: per.reduce((x, y) => x + y, 0), drafts: await R.D.drafts().catch(() => 0) };
  S.accounts.forEach((a, i) => { counts['a:' + a.id] = per[i]; });
  S.counts = counts;
  S.nextWake = await R.D.nextWake().catch(() => null);
}
async function loadAll() {
  const [accounts, labels, set] = await Promise.all([R.D.accounts(), R.D.labels().catch(() => []), R.D.settings().catch(() => null)]);
  S.accounts = accounts; S.labels = labels;
  if (set && set.prefs) { S.cfg = { ...R.DEF, ...S.cfg, ...set.prefs, theme: S.cfg.theme }; R.saveLocal(); }
  await loadCounts();
  S.loaded = true;
  R.mailApi('config').then((c) => { S.config = c; }).catch(() => {});
  // Opening Letter asks for a sync of anything older than 3 minutes, so the inbox is fresh even between scheduled runs.
  const old = S.accounts.filter((a) => a.status !== 'reauth' && (!a.last_sync_at || Date.now() - new Date(a.last_sync_at).getTime() > 180_000));
  if (old.length && !R.demo) R.mailApi('sync').catch(() => {});
}
R.loadAll = loadAll;
R.reloadAccounts = async () => { S.accounts = await R.D.accounts(); S.labels = await R.D.labels().catch(() => S.labels); await loadCounts(); R.renderSide(); };

// ---------- View state ----------
const MAIL = (R.MAIL = { folder: 'inbox', account: null, label: null, q: '', filter: 'all', open: null, list: [], threads: [], loading: false, sel: 0, err: '' });
function urlFor(v, openId) {
  const p = new URLSearchParams(); if (v.account) p.set('a', v.account); if (v.label) p.set('l', v.label); if (v.q) p.set('q', v.q);
  const path = (v.folder === 'inbox' ? '' : v.folder) + (openId ? (v.folder === 'inbox' ? 'inbox/' : '/') + openId : '');
  return path + (p.toString() ? '?' + p : '');
}
R.showMail = (v) => { Object.assign(MAIL, v); MAIL.open = null; MAIL.sel = 0; R.go(urlFor(MAIL)); };
R.search = (text) => {
  const t = String(text || '').trim();
  if (t === MAIL.q) return;
  MAIL.q = t; MAIL.open = null; MAIL.sel = 0;
  history.replaceState(null, '', BASE + urlFor(MAIL));
  if (R.route.name !== 'mail') return R.go(urlFor(MAIL));
  paint(true); fetchList();
};

// ---------- Threads ----------
function threadsOf(rows) {
  const map = new Map();
  for (const m of rows) {
    const k = m.account_id + '|' + m.thread_key;
    let t = map.get(k);
    if (!t) { t = { key: k, account_id: m.account_id, thread_key: m.thread_key, last: m, ids: [], labels: [], at: '', unread: false, starred: false, att: false, invite: false, n: 0, people: [] }; map.set(k, t); }
    t.ids.push(m.id); t.n++;
    const at = wokeAt(m); if (at > (t.at || '')) t.at = at;
    for (const l of m.labels || []) if (!t.labels.includes(l)) t.labels.push(l);
    if (!m.is_read) t.unread = true; if (m.is_starred) t.starred = true; if (m.has_attachments) t.att = true; if (m.is_invite) t.invite = true;
    const who = m.folder === 'sent' ? 'me' : (m.from_name || m.from_email);
    if (who && !t.people.includes(who)) t.people.push(who);
  }
  let list = [...map.values()];
  // Mail back from snooze goes to the top of the Inbox, like Gmail
  if (!MAIL.q && MAIL.folder === 'inbox') list.sort((x, y) => (x.at < y.at ? 1 : x.at > y.at ? -1 : 0));
  if (MAIL.filter === 'unread') list = list.filter((t) => t.unread);
  if (MAIL.filter === 'starred') list = list.filter((t) => t.starred);
  if (MAIL.filter === 'attachments') list = list.filter((t) => t.att);
  return list;
}

function wokeAt(m) { return m.snoozed_until && m.snoozed_until <= nowIso() && m.snoozed_until > m.received_at && m.folder === 'inbox' ? m.snoozed_until : m.received_at; }

// ---------- Formatting ----------
function when(t) {
  const d = new Date(t), now = new Date();
  if (d.toDateString() === now.toDateString()) return R.fmtTime(t);
  const y = new Date(now); y.setDate(now.getDate() - 1); if (d.toDateString() === y.toDateString()) return 'Yesterday';
  if (now - d < 6 * 864e5) return d.toLocaleDateString([], { weekday: 'short' });
  if (d.getFullYear() === now.getFullYear()) return d.toLocaleDateString([], { month: 'short', day: 'numeric' });
  return d.toLocaleDateString([], { month: 'short', day: 'numeric', year: 'numeric' });
}
const headWhen = (t) => { const d = new Date(t); return d.toLocaleString([], { month: 'short', day: 'numeric', ...(d.getFullYear() !== new Date().getFullYear() ? { year: 'numeric' } : {}), hour: 'numeric', minute: '2-digit' }); };
const fullWhen = (t) => new Date(t).toLocaleString([], { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' });
const HUES = ['#4C8DFF', '#E5534B', '#4DBDB3', '#E0AE57', '#A58BEF', '#E57FA6', '#7CB86A', '#5FB7E5'];
function personAv(name, email, cls = 's32') {
  let h = 0; for (const ch of String(email || name)) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return `<span class="av ${cls} person" style="--pc:${HUES[h % HUES.length]}" aria-hidden="true">${esc(R.initials(name || (email || '?').split('@')[0]))}</span>`;
}
const fromLabel = (m) => m.folder === 'sent' || m.folder === 'drafts' ? 'To: ' + ((m.to_addrs || []).map((a) => a.name || a.email).join(', ') || '(no recipients)') : (m.from_name || m.from_email || '(unknown sender)');
const peopleLabel = (t) => {
  if (MAIL.folder === 'sent' || MAIL.folder === 'drafts') return fromLabel(t.last);
  const p = t.people.map((x) => x === 'me' ? 'me' : String(x).split(/[\s@]/)[0] || x);
  return p.length > 2 ? `${p[0]} … ${p[p.length - 1]}` : p.length === 2 ? p.join(', ') : (t.last.from_name || t.last.from_email || '(unknown sender)');
};

// ---------- Rendering ----------
const paneOn = () => S.cfg.readingPane !== 'off';
function title() { return MAIL.q ? 'Search' : MAIL.label ? ((S.labels.find((l) => l.id === MAIL.label) || {}).name || 'Label') : MAIL.account ? ((acctOf(MAIL.account) || {}).label || (acctOf(MAIL.account) || {}).email || 'Inbox') : FOLDER_NAME[MAIL.folder] || 'Inbox'; }
function toolbar() {
  R.renderToolbar(title(), '', { q: MAIL.q, tools: toolsHtml() });
}
// The top bar's mail tools (Daylight's header pattern): segmented All/Unread/Starred, the account picker, refresh.
function toolsHtml() {
  const f = (v, l) => `<button class="fseg-b ${MAIL.filter === v ? 'on' : ''}" data-m="chip-filter" data-v="${v}" aria-pressed="${MAIL.filter === v}">${l}</button>`;
  const cur = acctOf(MAIL.account);
  const accts = S.accounts.length > 1 ? `<button class="acct-pick ${cur ? 'on' : ''}" data-m="acct-menu" aria-haspopup="menu" title="Show one account">${cur ? `<span class="acc-sq" style="--c:${cur.color}"></span>${esc(cur.label || cur.email)}` : 'All accounts'}${ic('chevD', 'xs')}</button>` : '';
  return `<div class="fseg" role="group" aria-label="Show">${f('all', 'All') + f('unread', 'Unread') + f('starred', 'Starred')}</div>${accts}<button class="icon-btn tb-sync ${S.syncing ? 'spinning' : ''}" data-m="sync" aria-label="Check for new mail" title="Check for new mail">${ic('refresh')}</button>`;
}
function paintTools(hide) {
  const tb = $('#toolbar'); if (!tb || !tb.querySelector('#tb-q')) return toolbar();
  const h = tb.querySelector('.tb-title'); if (h) h.textContent = title();
  const t = tb.querySelector('.tb-tools'); if (t) { t.innerHTML = toolsHtml(); t.hidden = !!hide; }
}
const SEL = (MAIL.picked = new Set());
let lastPick = null;
function bulkHtml() {
  const n = SEL.size, all = MAIL.threads.length && MAIL.threads.every((t) => SEL.has(t.key));
  const ts = MAIL.threads.filter((t) => SEL.has(t.key)), anyUnread = ts.some((t) => t.unread), allStar = ts.length && ts.every((t) => t.starred);
  const inArch = MAIL.folder === 'archive' && !MAIL.q;
  const b = (m, icn, l, extra = '') => `<button class="icon-btn sm" data-m="${m}" title="${l}" aria-label="${l}"${extra}>${ic(icn, 'sm')}</button>`;
  return `<button class="bk-all ${all ? 'on' : n ? 'some' : ''}" data-m="pick-all" aria-label="${all ? 'Clear selection' : 'Select all'}" title="${all ? 'Clear selection' : 'Select all'}">${ic(all ? 'check' : 'minus', 'xs')}</button>
    <span class="bk-n">${n} selected</span>
    <span class="bk-acts">${b('bulk-' + (inArch ? 'inbox' : 'archive'), inArch ? 'inbox' : 'archive', inArch ? 'Move to Inbox (e)' : 'Archive (e)')}${b('bulk-trash', 'trash', 'Move to Trash (#)')}${b('bulk-read', anyUnread ? 'mailOpen' : 'unread', anyUnread ? 'Mark as read (Shift+I)' : 'Mark as unread (Shift+U)')}${b('bulk-star', 'star', allStar ? 'Unstar (s)' : 'Star (s)')}${b('bulk-snooze', 'snooze', 'Snooze (b)')}${b('bulk-label', 'label', 'Label (l)')}${b('bulk-move', 'folder', 'Move to (v)')}${b('bulk-spam', 'spam', 'Mark as spam (!)')}</span>
    <button class="btn sm ghost bk-x" data-m="pick-none">Clear</button>`;
}
function searchNote() {
  if (!MAIL.q) return '';
  const pq = parseQuery(MAIL.q), where = searchFolder(pq);
  const scope = where === 'any' ? 'every folder' : where === 'all' ? 'every folder except Trash and Spam' : (FOLDER_NAME[where] || where);
  const st = MAIL.remote;
  const btn = st && st.q === MAIL.q ? (st.busy ? `<span class="sn-busy">${ic('refresh', 'xs')}Asking ${provList()}…</span>` : `<span class="sn-done">${st.found ? `Found ${st.found} older message${st.found === 1 ? '' : 's'}` : 'No older matches'}${st.errs ? ` · ${st.errs} account${st.errs === 1 ? '' : 's'} didn’t answer` : ''}</span>`)
    : `<button class="sn-btn" data-m="search-remote">Search older mail in ${provList()}</button>`;
  return `<div class="snote" role="status"><span class="sn-t">${MAIL.threads.length} result${MAIL.threads.length === 1 ? '' : 's'} in ${esc(scope)}${pq.bad.length ? ` · ignored ${esc(pq.bad.join(' '))}` : ''}</span>${S.accounts.length ? btn : ''}</div>`;
}
function provList() { const p = [...new Set(S.accounts.filter((a) => a.status !== 'reauth').map((a) => provName(a.provider)))]; return p.join(' and ') || 'your accounts'; }
async function searchRemote() {
  const q0 = MAIL.q; MAIL.remote = { q: q0, busy: true }; paint(true);
  try {
    const r = await R.mailApi('search_remote', { q: q0, ...(MAIL.account ? { account_id: MAIL.account } : {}) });
    MAIL.remote = { q: q0, busy: false, found: r.found || 0, errs: (r.results || []).filter((x) => x.error).length };
    if (MAIL.q === q0) await fetchList();
  } catch (e) { MAIL.remote = null; fail(e, 'Couldn’t search older mail'); }
  if (MAIL.q === q0) paint(true);
}
function chipsHtml() { return SEL.size ? bulkHtml() : ''; }
function banners() {
  const show = S.accounts.filter((a) => (!MAIL.account || a.id === MAIL.account) && (a.status !== 'active' || R.isStale(a)));
  return show.map((a) => `<div class="mbanner ${a.status === 'reauth' ? 'warn' : ''}" role="status"><span class="cls-dot" style="--c:${a.color}"></span><div class="mb-t"><b>${esc(a.email)}</b><span>${esc(R.acctProblem(a))}${a.status === 'error' || R.isStale(a) ? ' · last good sync ' + esc(a.last_sync_ok_at ? R.fmtAgo(a.last_sync_ok_at) : 'never') : ''}</span></div>${a.status === 'reauth' ? `<button class="btn sm primary" data-m="reconnect" data-id="${a.id}">Sign in again</button>` : `<button class="btn sm" data-m="sync-one" data-id="${a.id}">${ic('refresh', 'sm')}Sync now</button>`}</div>`).join('');
}
function rowHtml(t, i) {
  const m = t.last, a = acctOf(t.account_id) || { color: 'var(--ink3)', email: '' };
  const sel = MAIL.open && MAIL.open.key === t.key, picked = SEL.has(t.key);
  const subj = m.subject || '(no subject)';
  const labs = labelsOn(t).slice(0, 2).map((l) => `<span class="mr-lab"><i style="--c:${l.color || 'var(--ink3)'}"></i>${esc(l.name)}</span>`).join('');
  const snip = cleanSnip(m, subj);
  const pip = S.accounts.length > 1 && !MAIL.account ? `<span class="mr-pip" style="--c:${a.color}" title="${esc(a.email)}"></span>` : '';
  const woke = MAIL.folder === 'inbox' && !MAIL.q && t.at && t.at !== m.received_at;
  const hov = `<span class="mr-acts" aria-hidden="false">
      <button class="icon-btn sm" data-m="${m.folder === 'archive' ? 'inbox' : 'archive'}" data-k="${esc(t.key)}" title="${m.folder === 'archive' ? 'Move to Inbox' : 'Archive'} (e)" aria-label="${m.folder === 'archive' ? 'Move to Inbox' : 'Archive'}">${ic(m.folder === 'archive' ? 'inbox' : 'archive', 'sm')}</button>
      <button class="icon-btn sm" data-m="trash" data-k="${esc(t.key)}" title="Move to Trash (#)" aria-label="Move to Trash">${ic('trash', 'sm')}</button>
      <button class="icon-btn sm" data-m="toggle-read" data-k="${esc(t.key)}" title="${t.unread ? 'Mark as read' : 'Mark as unread'}" aria-label="${t.unread ? 'Mark as read' : 'Mark as unread'}">${ic(t.unread ? 'mailOpen' : 'unread', 'sm')}</button>
      <button class="icon-btn sm" data-m="snooze" data-k="${esc(t.key)}" title="Snooze (b)" aria-label="Snooze">${ic('snooze', 'sm')}</button>
      <button class="icon-btn sm ${t.starred ? 'on-star' : ''}" data-m="star" data-k="${esc(t.key)}" title="${t.starred ? 'Unstar' : 'Star'} (s)" aria-label="${t.starred ? 'Unstar' : 'Star'}">${ic('star', 'sm' + (t.starred ? ' filled' : ''))}</button></span>`;
  const star = `<button class="mr-star ${t.starred ? 'on' : ''}" data-m="star" data-k="${esc(t.key)}" aria-label="${t.starred ? 'Unstar' : 'Star'}" title="${t.starred ? 'Unstar' : 'Star'} (s)">${ic('star', 'sm' + (t.starred ? ' filled' : ''))}</button>`;
  const meta = `${t.starred ? `<span class="mr-starred" title="Starred">${ic('star', 'xs filled')}</span>` : ''}${t.att ? `<span class="mr-ic" title="Has attachments">${ic('clip', 'xs')}</span>` : ''}${t.invite ? `<span class="mr-ic" title="Calendar invitation">${ic('cal', 'xs')}</span>` : ''}`;
  const snz = m.snoozed_until && new Date(m.snoozed_until) > new Date() ? `<span class="mr-snz">${ic('snooze', 'xs')}${esc(when(m.snoozed_until))}</span>` : '';
  return `<div class="mrow ${t.unread ? 'unread' : ''} ${sel ? 'sel' : ''} ${picked ? 'picked' : ''} ${i === MAIL.sel && MAIL.kb ? 'kb' : ''}" data-open="${esc(t.key)}" role="option" aria-selected="${sel}">
    <button class="hit" data-open="${esc(t.key)}" aria-label="${esc(peopleLabel(t))}: ${esc(subj)}"></button>
    ${t.unread ? '<span class="mr-dot" title="Unread"></span>' : ''}
    <button class="mr-chk ${picked ? 'on' : ''}" data-m="pick" data-k="${esc(t.key)}" role="checkbox" aria-checked="${picked}" aria-label="Select" title="Select (x)">${picked ? ic('check', 'xs') : ''}</button>
    <span class="mr-who"><span class="ell">${esc(peopleLabel(t))}</span>${t.n > 1 ? `<span class="mr-n">${t.n}</span>` : ''}</span>
    <span class="mr-text">${woke ? `<span class="mr-lab woke">${ic('snooze', 'xs')}Back</span>` : ''}${labs}<span class="mr-subj">${esc(subj)}</span>${snip ? `<span class="mr-sep" aria-hidden="true">·</span><span class="mr-snip">${esc(snip)}</span>` : ''}</span>
    <span class="mr-meta">${meta}${snz}${pip}<span class="mr-time" title="${esc(fullWhen(m.received_at))}">${esc(rowWhen(t.at || m.received_at))}</span></span>
    ${hov}
  </div>`;
}
const skRows = (n) => Array.from({ length: n }, (_, i) => `<div class="mrow sk-row" aria-hidden="true"><span class="mr-dot sk"></span><span class="mr-who"><span class="sk sk-line" style="width:${55 + (i * 17) % 35}%"></span></span><span class="mr-text"><span class="sk sk-line" style="width:${45 + (i * 23) % 45}%"></span></span><span class="mr-meta"><span class="sk sk-line sm" style="width:42px"></span></span></div>`).join('');
function listHtml() {
  if (!S.accounts.length) return `<div class="mlist-empty">${R.emptyHtml('mail', 'Connect your first account', 'Add Gmail and Outlook accounts. Every inbox shows up here together.', `<button class="btn primary" data-m="add" data-p="gmail">${ic('mail', 'sm')}Add Gmail</button><button class="btn" data-m="add" data-p="outlook">${ic('mail', 'sm')}Add Outlook</button>`)}</div>`;
  if (MAIL.loading && !MAIL.list.length) return skRows(12);
  if (MAIL.err) return `<div class="mlist-empty">${R.emptyHtml('warn', 'Couldn’t load mail', esc(MAIL.err), '<button class="btn" data-m="retry">Try again</button>')}</div>`;
  if (!MAIL.threads.length) {
    const firstSync = S.accounts.some((a) => !a.last_sync_ok_at && a.status === 'active');
    const msg = MAIL.q ? ['search', 'No results', `Nothing matches “${esc(MAIL.q)}”. Try fewer words, or search older mail.`] : firstSync ? ['sync', 'Bringing in your mail', 'The first sync copies the last 60 days. Messages appear as they arrive.']
      : MAIL.filter === 'unread' ? ['mailOpen', 'No unread mail', 'Everything here has been read.'] : MAIL.filter === 'starred' ? ['star', 'No starred mail here', 'Press s on a conversation to star it.']
      : (EMPTY[MAIL.folder] || EMPTY.inbox);
    return `<div class="mlist-empty">${R.emptyHtml(msg[0], msg[1], msg[2])}</div>`;
  }
  let last = '';
  return MAIL.threads.map((t, i) => { const g = groupOf(t.at || t.last.received_at); const h = g !== last ? `<div class="mgroup" role="presentation">${g}</div>` : ''; last = g; return h + rowHtml(t, i); }).join('');
}
const EMPTY = {
  inbox: ['check2', 'You’re all caught up', 'New mail shows up here as soon as it syncs.'],
  starred: ['star', 'No starred mail', 'Star a conversation with s to keep it here.'],
  snoozed: ['snooze', 'Nothing snoozed', 'Snooze a conversation with b and it comes back to the Inbox when you choose.'],
  sent: ['send', 'No sent mail yet', 'Mail you send from any account appears here.'],
  drafts: ['draft', 'No drafts', 'Unsent messages wait here.'],
  archive: ['archive', 'Archive is empty', 'Archive a conversation with e to clear it from the Inbox without deleting it.'],
  spam: ['spam', 'No spam', 'Mail your providers flag as spam lands here.'],
  trash: ['trash', 'Trash is empty', 'Deleted mail stays here until your provider clears it.'],
  all: ['inbox', 'No mail', 'Nothing here yet.'],
};
// Today / Yesterday / This week / This month / the month name / the year
function groupOf(iso) {
  const d = new Date(iso), now = new Date(), day = (x) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const diff = Math.round((day(now) - day(d)) / 864e5);
  if (diff <= 0) return 'Today';
  if (diff === 1) return 'Yesterday';
  if (diff < 7) return 'This week';
  if (d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth()) return 'This month';
  if (d.getFullYear() === now.getFullYear()) return d.toLocaleString([], { month: 'long' });
  return String(d.getFullYear());
}
function paint(listOnly) {
  const c = $('#content'); if (!c || R.route.name !== 'mail') return;
  let shell = c.querySelector('.mail');
  const fresh = !shell;
  if (!shell) {
    c.innerHTML = `<div class="mail ${paneOn() ? 'pane' : 'nopane'}"><div class="mcol"><div class="mchips" role="toolbar" aria-label="Filter"></div><div class="mbanners"></div><div class="mlist" role="listbox" aria-label="Conversations"></div></div><section class="reader" aria-label="Conversation"></section></div>`;
    shell = c.querySelector('.mail');
  }
  if (fresh) toolbar();
  shell.classList.toggle('pane', paneOn()); shell.classList.toggle('nopane', !paneOn());
  shell.classList.toggle('reading', !!MAIL.open);
  for (const k of [...SEL]) if (!MAIL.threads.some((t) => t.key === k)) SEL.delete(k);
  const chips = shell.querySelector('.mchips'); chips.innerHTML = chipsHtml(); chips.classList.toggle('bulk', SEL.size > 0);
  const voidBox = !MAIL.loading && !MAIL.err && !MAIL.threads.length && MAIL.filter === 'all' && !MAIL.q && !MAIL.account;
  chips.hidden = !SEL.size; paintTools(voidBox || !S.accounts.length); shell.classList.toggle('void', !MAIL.loading && !MAIL.threads.length);
  shell.classList.toggle('picking', SEL.size > 0);
  shell.querySelector('.mbanners').innerHTML = searchNote() + banners();
  const list = shell.querySelector('.mlist'), keep = list.scrollTop;
  list.innerHTML = listHtml(); list.scrollTop = keep;
  if (!listOnly || !MAIL.open) paintReader();
}
R.paintMail = paint;

// ---------- Loading the list ----------
let listSeq = 0;
async function fetchList() {
  const seq = ++listSeq;
  if (!S.accounts.length) { MAIL.list = []; MAIL.threads = []; MAIL.loading = false; return paint(true); }
  MAIL.loading = true; MAIL.err = '';
  try {
    const rows = await R.D.list(MAIL);
    if (seq !== listSeq) return;
    MAIL.list = rows; MAIL.threads = threadsOf(rows);
    if (MAIL.open) { const t = MAIL.threads.find((x) => x.key === MAIL.open.key); if (t) MAIL.sel = MAIL.threads.indexOf(t); }
    MAIL.sel = Math.min(MAIL.sel, Math.max(0, MAIL.threads.length - 1));
  } catch (e) { if (seq !== listSeq) return; MAIL.err = errMsg(e); }
  MAIL.loading = false; paint(true);
}
R.refreshList = fetchList;

// ---------- The reading pane ----------
const BODY = new Map();   // message id -> {html, text, attachments} | Promise
function emptyReader() {
  if (!MAIL.threads.length) return '';   // the list already explains an empty mailbox
  return `<div class="reader-empty"><div class="rq"><span class="ring">${ic('mail')}</span><b>No conversation selected</b><span>Choose one from the list, or use <kbd>j</kbd> <kbd>k</kbd> to move and <kbd>Enter</kbd> to open.</span></div></div>`;
}
const paneSkeleton = () => `<div class="rd-skel" aria-hidden="true"><div class="rd-col"><span class="sk sk-line" style="width:62%;height:18px"></span><span class="sk sk-line sm" style="width:28%"></span><div class="rd-skel-h"><span class="av s36 sk"></span><span class="sk sk-line" style="width:180px"></span></div>${bodySk()}</div></div>`;
// The pane stays on one skeleton until the conversation and its open bodies are ready, then shows everything at once.
function revealReader() {
  const box = $('#content .reader'); if (!box || !box.classList.contains('rd-wait')) return;
  const pending = $$('#content .reader .rd-body').some((b) => b.dataset.ready !== '1' && b.dataset.ready !== 'err');
  if (!pending) { box.classList.remove('rd-wait'); clearTimeout(box._rt); }
}
async function openThread(key, opts = {}) {
  const t = MAIL.threads.find((x) => x.key === key);
  const [accountId, threadKey] = key.split('|');
  MAIL.open = { key, account_id: accountId, thread_key: threadKey, msgs: null, expanded: new Set() };
  if (t) MAIL.sel = MAIL.threads.indexOf(t);
  if (!opts.noUrl) history.replaceState(null, '', BASE + urlFor(MAIL, t ? t.last.id : (opts.id || '')));
  paint();
  try {
    const msgs = await R.D.thread(accountId, threadKey, MAIL.folder === 'trash');
    if (!MAIL.open || MAIL.open.key !== key) return;
    MAIL.open.msgs = msgs;
    // The newest message and every unread one start open; the rest show as one line each.
    msgs.forEach((m, i) => { if (i === msgs.length - 1 || !m.is_read) MAIL.open.expanded.add(m.id); });
    paintReader();
    const unread = msgs.filter((m) => !m.is_read).map((m) => m.id);
    if (unread.length && S.cfg.markRead !== 'manual') modify(unread, { read: true }, { quiet: true });
  } catch (e) { fail(e, 'Couldn’t open the conversation'); }
}
function paintReader() {
  const box = $('#content .reader'); if (!box) return;
  const o = MAIL.open;
  box.classList.toggle('is-empty', !o);
  if (!o) { box.classList.remove('rd-wait'); box.innerHTML = paneOn() ? emptyReader() : ''; return; }
  if (!o.msgs) { box.classList.add('rd-wait'); box.innerHTML = paneSkeleton(); return; }
  const a = acctOf(o.account_id) || { color: 'var(--ink3)', email: '' };
  const msgs = o.msgs;
  const head = msgs ? msgs[msgs.length - 1] : (MAIL.threads.find((x) => x.key === o.key) || {}).last;
  const subj = (head && head.subject) || '(no subject)';
  const anyUnread = msgs && msgs.some((m) => !m.is_read), starred = msgs && msgs.some((m) => m.is_starred);
  const folder = head ? head.folder : 'inbox';
  const labels = [...new Set((msgs || (head ? [head] : [])).flatMap((m) => m.labels || []))].map((pid) => S.labels.find((l) => l.account_id === o.account_id && l.provider_id === pid && l.kind === 'user')).filter(Boolean);
  const btn = (m, icon, label, extra = '') => `<button class="icon-btn" data-m="${m}" data-k="${esc(o.key)}" title="${label}" aria-label="${label}" ${extra}>${ic(icon, 'sm')}</button>`;
  const wasWaiting = box.classList.contains('rd-wait') || !box.querySelector('.rd-scroll');
  box.innerHTML = `${wasWaiting ? paneSkeleton() : ''}<div class="rd-bar"><div class="rd-col">${barInner(o, folder, anyUnread, starred)}</div></div>
    <div class="rd-scroll"><div class="rd-inner">
      <h2 class="rd-subj">${esc(subj)}</h2>
      <div class="rd-tags"><span class="tag acct"><span class="cls-dot" style="--c:${a.color}"></span>${esc(a.label || a.email)}</span><span class="tag">${esc(FOLDER_NAME[folder] || folder)}</span>${labels.map((l) => `<span class="tag lab">${ic('label', 'xs')}${esc(l.name)}<button class="tag-x" data-m="unlabel" data-name="${esc(l.name)}" aria-label="Remove label ${esc(l.name)}" title="Remove label">${ic('x', 'xs')}</button></span>`).join('')}${msgs ? `<button class="tag add" data-m="label" data-k="${esc(o.key)}" title="Label (l)">${ic('plus', 'xs')}Label</button>` : ''}</div>
      <div class="rd-msgs">${msgs ? msgs.map((m) => msgHtml(m, o)).join('') : msgSkeleton()}</div>
    </div></div>
${R.SEND_READY ? `<div class="rd-foot"><div class="rd-col"><button class="btn" data-m="reply">${ic('reply', 'sm')}Reply</button><button class="btn" data-m="reply-all">${ic('replyAll', 'sm')}Reply all</button><button class="btn" data-m="forward">${ic('forward', 'sm')}Forward</button></div></div>` : ''}`;
  if (wasWaiting) { box.classList.add('rd-wait'); clearTimeout(box._rt); box._rt = setTimeout(() => box.classList.remove('rd-wait'), 2500); }
  msgs.filter((m) => o.expanded.has(m.id)).forEach((m) => loadBody(m));
  revealReader();
}
function refreshBar() {
  const o = MAIL.open, bar = $('#content .reader .rd-bar'); if (!o || !o.msgs || !bar) return paintReader();
  const head = o.msgs[o.msgs.length - 1];
  bar.innerHTML = '<div class="rd-col">' + barInner(o, head.folder, o.msgs.some((m) => !m.is_read), o.msgs.some((m) => m.is_starred)) + '</div>';
}
function barInner(o, folder, anyUnread, starred) {
  const btn = (m, icon, label, extra = '') => `<button class="icon-btn" data-m="${m}" data-k="${esc(o.key)}" title="${label}" aria-label="${label}" ${extra}>${ic(icon, 'sm')}</button>`;
  return `
      ${paneOn() ? '' : `<button class="btn sm ghost" data-m="close">${ic('chevL', 'sm')}Back</button>`}
      <span class="spacer"></span>
      ${btn(folder === 'archive' ? 'inbox' : 'archive', folder === 'archive' ? 'inbox' : 'archive', folder === 'archive' ? 'Move to Inbox' : 'Archive (e)')}
      ${btn(folder === 'trash' ? 'inbox' : 'trash', folder === 'trash' ? 'inbox' : 'trash', folder === 'trash' ? 'Move to Inbox' : 'Move to Trash (#)')}
      ${btn(anyUnread ? 'read' : 'unread', anyUnread ? 'mailOpen' : 'unread', anyUnread ? 'Mark as read' : 'Mark as unread (Shift+U)')}
      ${btn('snooze', 'snooze', 'Snooze (b)')}
      <button class="icon-btn ${starred ? 'on-star' : ''}" data-m="star" data-k="${esc(o.key)}" title="${starred ? 'Unstar' : 'Star'} (s)" aria-label="${starred ? 'Unstar' : 'Star'}">${ic('star', 'sm' + (starred ? ' filled' : ''))}</button>
      ${btn('more', 'more', 'More')}
      ${paneOn() ? btn('close', 'x', 'Close (Esc)') : ''}`;
}
const msgSkeleton = () => `<article class="rd-msg open" aria-hidden="true"><div class="rd-mh"><span class="av s32 sk"></span><div class="rd-who"><span class="sk sk-line" style="width:180px"></span><span class="sk sk-line sm" style="width:240px"></span></div></div><div class="rd-body"><div class="rd-body-sk">${bodySk()}</div></div></article>`;
const bodySk = () => [92, 86, 95, 60, 0, 88, 72].map((w) => w ? `<span class="sk sk-line" style="width:${w}%"></span>` : '<span class="sk-gap"></span>').join('');
function addrList(list) { return (list || []).map((x) => esc(x.name ? `${x.name} <${x.email}>` : x.email)).join(', '); }
function msgHtml(m, o) {
  const open = o.expanded.has(m.id);
  const who = m.from_name || m.from_email || '(unknown sender)';
  if (!open) return `<article class="rd-msg closed" data-m="expand" data-id="${m.id}" tabindex="0">${personAv(m.from_name, m.from_email, 's32')}<span class="rd-cl-who ell ${m.is_read ? '' : 'unread'}">${esc(who)}</span><span class="rd-cl-snip ell">${esc(m.snippet)}</span><span class="rd-cl-time">${esc(when(m.received_at))}</span></article>`;
  const atts = (m.attachments && m.attachments.length ? m.attachments : null);
  return `<article class="rd-msg open" data-id="${m.id}">
    <div class="rd-mh" data-m="collapse" data-id="${m.id}">${personAv(m.from_name, m.from_email, 's36')}
      <div class="rd-who"><div class="rd-from"><b>${esc(who)}</b>${m.from_name ? `<span class="rd-email">&lt;${esc(m.from_email)}&gt;</span>` : ''}</div>
        <div class="rd-to ell">to ${addrList(m.to_addrs) || 'undisclosed recipients'}${(m.cc_addrs || []).length ? ' · cc ' + addrList(m.cc_addrs) : ''}</div></div>
      <time class="rd-time" datetime="${esc(m.received_at)}" title="${esc(fullWhen(m.received_at))}">${esc(headWhen(m.received_at))}</time></div>
    <div class="rd-body" id="b-${m.id}"><div class="rd-body-sk">${bodySk()}</div></div>
    <div class="rd-atts" id="at-${m.id}">${atts ? attsHtml(m, atts) : ''}</div>
  </article>`;
}
const extOf = (n) => (String(n || '').match(/\.([a-z0-9]{1,5})$/i) || [])[1] || '';
function attIcon(x) { return /^image\//.test(x.mime) ? 'image' : /pdf/.test(x.mime) ? 'pdf' : x.calendar ? 'cal' : /word|document|text/.test(x.mime) ? 'doc' : 'file'; }
function attsHtml(m, atts) {
  return atts.map((x) => `<button class="att" data-m="att" data-id="${m.id}" data-att="${esc(x.id || '')}" title="${esc(x.name)} · ${esc(R.fmtSize(x.size))}" ${x.id ? '' : 'disabled'}>
    <span class="att-th" data-thumb="${/^image\/(png|jpe?g|gif|webp)$/.test(x.mime) && x.size < 3e6 && x.id ? '1' : ''}">${ic(attIcon(x), 'sm')}</span>
    <span class="att-t"><b class="ell">${esc(x.name || 'attachment')}</b><small>${esc((extOf(x.name) || (x.mime || '').split('/')[1] || 'file').toUpperCase())} · ${esc(R.fmtSize(x.size))}</small></span></button>`).join('');
}
async function loadBody(m) {
  const box = $('#b-' + m.id); if (!box || box.dataset.ready) return;
  box.dataset.ready = 'loading';
  let b = BODY.get(m.id);
  if (!b) { b = R.mailApi('body', { id: m.id }); BODY.set(m.id, b); }
  try {
    const res = await b; BODY.set(m.id, Promise.resolve(res));
    const el = $('#b-' + m.id); if (!el) return;
    renderBody(el, res);
    if (res.attachments && res.attachments.length) { m.attachments = res.attachments; const at = $('#at-' + m.id); if (at) { at.innerHTML = attsHtml(m, res.attachments); thumbs(at, m); } }
  } catch (e) {
    BODY.delete(m.id);
    const el = $('#b-' + m.id); if (!el) return;
    el.dataset.ready = 'err'; setTimeout(revealReader, 0);
    el.innerHTML = `<div class="rd-body-err">${ic('warn', 'sm')}<span>${esc(e.code === 'reauth' ? e.message : 'Couldn’t open this message: ' + errMsg(e))}</span><button class="btn sm" data-m="body-retry" data-id="${m.id}">Try again</button></div>`;
  }
}
// The message itself goes in a sandboxed frame: no scripts, no forms, links open in a new tab, the page can't reach Letter.
function frameDoc(res) {
  const dark = document.documentElement.dataset.theme !== 'light';
  const base = `<base target="_blank"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src https: http: data:; style-src 'unsafe-inline' https:; font-src https: data:; media-src https: data:">`;
  const css = `<style>html,body{margin:0;padding:0;background:transparent}body{font:14.5px/1.6 Inter,ui-sans-serif,system-ui,-apple-system,"Segoe UI",sans-serif;color:${dark ? '#E0E0E0' : '#191817'};overflow-wrap:anywhere;word-break:break-word}a{color:${dark ? '#8FB6FF' : '#1F5FD6'}}img{max-width:100%;height:auto}table{max-width:100%}pre{white-space:pre-wrap}blockquote{margin:0 0 0 .6em;padding-left:.8em;border-left:2px solid ${dark ? '#3A3A3A' : '#D2CFC6'};color:${dark ? '#A0A0A0' : '#6C6A64'}}.plain{white-space:pre-wrap;font:inherit;margin:0}html.paper,html.paper body{background:#fff!important}html.paper body{color:#191817;padding:18px 20px}html.paper a{color:#1F5FD6}html.paper blockquote{border-left-color:#D2CFC6;color:#6C6A64}</style>`;
  const qcss = `<style>details.lq{margin:10px 0 0}details.lq>summary{display:inline-flex;align-items:center;justify-content:center;width:30px;height:16px;border-radius:8px;background:${dark ? 'rgba(255,255,255,.08)' : 'rgba(0,0,0,.06)'};color:${dark ? '#9C9A97' : '#6E6C68'};font-size:11px;line-height:1;cursor:pointer;list-style:none;letter-spacing:1px}details.lq>summary::-webkit-details-marker{display:none}details.lq[open]>summary{margin-bottom:8px}</style>`;
  if (res.html) return `<!doctype html><html><head><meta charset="utf-8">${base}${css}${qcss}</head><body>${collapseQuotes(res.html)}</body></html>`;
  const text = esc(res.text || '').replace(/(https?:\/\/[^\s<]+[^\s<.,;:!?)\]'"])/g, '<a href="$1" rel="noopener noreferrer">$1</a>');
  return `<!doctype html><html><head><meta charset="utf-8">${base}${css}</head><body><pre class="plain">${text || '<span style="opacity:.6">(This message has no text.)</span>'}</pre></body></html>`;
}
// Quoted history (Gmail, Outlook, Apple Mail) folds behind a small ••• toggle, like Apple Mail and Superhuman.
function collapseQuotes(html) {
  try {
    const doc = new DOMParser().parseFromString(html, 'text/html');
    const q = doc.querySelector('.gmail_quote, blockquote[type="cite"], #appendonsend, #divRplyFwdMsg, .yahoo_quoted, #mail-editor-reference-message-container');
    if (!q || !q.parentNode) return html;
    let start = q;
    if (q.id === 'appendonsend' || q.id === 'divRplyFwdMsg') { const hr = q.previousElementSibling; if (hr && hr.tagName === 'HR') start = hr; }
    const det = doc.createElement('details'); det.className = 'lq';
    const sum = doc.createElement('summary'); sum.textContent = '•••'; sum.title = 'Show quoted text'; det.appendChild(sum);
    start.parentNode.insertBefore(det, start);
    let n = start; while (n) { const nx = n.nextSibling; det.appendChild(n); n = nx; }
    return doc.body.innerHTML;
  } catch (e) { return html; }
}
function renderBody(el, res) {
  if (el.querySelector('iframe')) return;
  el.dataset.ready = 'frame';
  const f = document.createElement('iframe');
  f.className = 'rd-frame'; f.title = 'Message'; f.setAttribute('sandbox', 'allow-same-origin allow-popups allow-popups-to-escape-sandbox');
  f.setAttribute('referrerpolicy', 'no-referrer'); f.loading = 'eager';
  const sk = el.querySelector('.rd-body-sk');
  f.style.height = (sk ? sk.offsetHeight : 160) + 'px';
  f.srcdoc = frameDoc(res);
  f.onload = () => {
    const d = f.contentDocument; if (!d) return;
    const fit = () => { const h = Math.max(d.documentElement.scrollHeight, d.body ? d.body.scrollHeight : 0); f.style.height = Math.min(h + 2, 40000) + 'px'; };
    nativeBody(d, f);
    fit(); try { new ResizeObserver(fit).observe(d.body); } catch (e) {}
    el.dataset.ready = '1';
    $$('img', d).forEach((im) => { if (!im.complete) im.addEventListener('load', fit, { once: true }); });
    if (sk) { sk.remove(); }
    f.classList.add('in'); revealReader();
  };
  el.appendChild(f);
}
// Make an HTML email sit in the pane like Letter's own text: no gray page wrapper behind it, the design aligned to the
// left edge with the sender's name, and in dark mode a designed email shown on its own light paper (rounded), never a
// gray slab. Only presentation changes; the message is untouched.
function nativeBody(d, f) {
  try {
    const W = d.body.clientWidth || 1;
    const light = (c) => { const m = /rgba?\((\d+),\s*(\d+),\s*(\d+)(?:,\s*([\d.]+))?/.exec(c || ''); if (!m || (m[4] !== undefined && +m[4] === 0)) return null; const l = (0.299 * m[1] + 0.587 * m[2] + 0.114 * m[3]) / 255; return l; };
    const win = d.defaultView;
    // Outer wrappers: full-width elements in the first few levels lose a plain light-gray/white page background
    const walk = (el, depth) => {
      if (!el || depth > 5) return;
      for (const c of el.children) {
        if (!(c instanceof win.HTMLElement)) continue;
        const wide = c.offsetWidth >= W * 0.94;
        if (!wide) {
          // the email's own column: put it on the left edge instead of centered in the pane
          if (/^(TABLE|DIV|CENTER)$/.test(c.tagName) && c.offsetWidth > 120) { c.style.marginLeft = '0'; c.style.marginRight = 'auto'; if (c.getAttribute('align') === 'center') c.setAttribute('align', 'left'); const p = c.parentElement; if (p && p.getAttribute && p.getAttribute('align') === 'center') p.setAttribute('align', 'left'); if (p && win.getComputedStyle(p).textAlign === 'center') p.style.textAlign = 'left'; }
          continue;
        }
        const bg = win.getComputedStyle(c).backgroundColor, l = light(bg);
        if (l !== null && l > 0.86) { c.style.backgroundColor = 'transparent'; c.removeAttribute('bgcolor'); }
        if (c.tagName === 'CENTER') c.style.textAlign = 'left';
        if (c.getAttribute('align') === 'center') c.setAttribute('align', 'left');
        walk(c, depth + 1);
      }
    };
    for (const x of [d.documentElement, d.body]) { x.removeAttribute('bgcolor'); x.style.backgroundColor = 'transparent'; }
    walk(d.body, 0);
    // A designed email (its own colors) in dark mode reads on light paper; plain mail keeps Letter's dark text.
    const designed = !!d.querySelector('[bgcolor],[background],table[width],[style*="background-image"],[style*="url("]');
    if (document.documentElement.dataset.theme !== 'light' && designed) { d.documentElement.classList.add('paper'); f.classList.add('paper'); }
  } catch (e) {}
}
// Image attachments: a small preview fades into the box that was reserved for it (no jump).
async function thumbs(at, m) {
  for (const box of $$('.att-th[data-thumb="1"]', at)) {
    const btn = box.closest('.att');
    try {
      const r = await R.mailApi('attachment', { id: m.id, att: btn.dataset.att });
      const im = new Image(); im.alt = ''; im.className = 'att-img';
      im.onload = () => { box.appendChild(im); requestAnimationFrame(() => im.classList.add('in')); };
      im.src = `data:${r.mime};base64,${r.data}`;
    } catch (e) {}
  }
}
async function downloadAtt(id, attId) {
  toast('Downloading…');
  try {
    const r = await R.mailApi('attachment', { id, att: attId });
    const bin = atob(r.data); const u8 = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
    const url = URL.createObjectURL(new Blob([u8], { type: r.mime || 'application/octet-stream' }));
    const a = document.createElement('a'); a.href = url; a.download = r.name || 'attachment'; document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 30000);
  } catch (e) { fail(e, 'Couldn’t download the attachment'); }
}

// ---------- Triage ----------
// Applies a change to Letter's copy at once (so the list answers instantly), asks the server to make it in Gmail or
// Outlook, and puts things back with a clear message if the provider refuses.
async function modify(ids, change, opts = {}) {
  if (!ids.length) return;
  const touched = MAIL.list.filter((m) => ids.includes(m.id)).map((m) => ({ ...m }));
  const apply = (m) => {
    if ('read' in change) m.is_read = change.read; if ('starred' in change) m.is_starred = change.starred; if (change.move) m.folder = change.move;
    if (change.addLabels || change.removeLabels) m.labels = [...new Set([...(m.labels || []).filter((l) => !(change.removeLabels || []).includes(l)), ...(change.addLabels || [])])];
  };
  MAIL.list.forEach((m) => { if (ids.includes(m.id)) apply(m); });
  if (MAIL.open && MAIL.open.msgs) MAIL.open.msgs.forEach((m) => { if (ids.includes(m.id)) apply(m); });
  if (change.move && !opts.keepOpen) {
    const leaving = MAIL.threads.findIndex((t) => t.ids.some((i) => ids.includes(i)));
    MAIL.list = MAIL.list.filter((m) => !ids.includes(m.id) || keepsIn(m));
    MAIL.threads = threadsOf(MAIL.list);
    if (MAIL.open && MAIL.open.msgs && MAIL.open.msgs.every((m) => ids.includes(m.id))) {
      const next = MAIL.threads[Math.min(leaving, MAIL.threads.length - 1)];
      MAIL.open = null;
      if (next && paneOn() && opts.advance !== false) { MAIL.sel = MAIL.threads.indexOf(next); }
    }
  } else MAIL.threads = threadsOf(MAIL.list);
  if (MAIL.open) { paint(true); (change.addLabels || change.removeLabels) ? paintReader() : refreshBar(); } else paint();
  bumpCounts(touched, change);
  try {
    const r = await R.mailApi('modify', { ids, ...(('read' in change) ? { read: change.read } : {}), ...(('starred' in change) ? { starred: change.starred } : {}), ...(change.move ? { move: change.move } : {}), ...(change.addLabels ? { add_labels: change.addLabels } : {}), ...(change.removeLabels ? { remove_labels: change.removeLabels } : {}) });
    if (r.failed && r.failed.length) {
      const reauth = r.failed.some((f) => f.error === 'reauth');
      toast(reauth ? 'An account needs you to sign in again before Letter can change its mail.' : `${r.failed.length} message${r.failed.length === 1 ? '' : 's'} couldn’t be changed. Letter will re-sync them.`);
      fetchList(); loadCounts().then(R.renderSide);
    } else if (!opts.quiet && change.move) {
      const verb = { archive: 'Archived', trash: 'Moved to Trash', inbox: 'Moved to Inbox', spam: 'Marked as spam' }[change.move];
      const n = new Set(touched.map((m) => m.account_id + '|' + m.thread_key)).size;
      // Undo puts every message back in the folder it came from
      const back = {}; touched.forEach((m) => { if (m.folder !== change.move) (back[m.folder] = back[m.folder] || []).push(m.id); });
      toast(n > 1 ? `${verb} ${n} conversations` : verb, Object.keys(back).length ? () => Promise.all(Object.entries(back).map(([f, list]) => modify(list, { move: f }, { quiet: true, advance: false }))).then(fetchList) : null);
    }
  } catch (e) {
    // Put Letter's copy back the way the provider has it.
    fail(e, 'Couldn’t change that in ' + (S.accounts.length > 1 ? 'your mail account' : provName((S.accounts[0] || {}).provider)));
    fetchList(); loadCounts().then(R.renderSide);
  }
}
function keepsIn(m) {
  const f = MAIL.q ? 'all' : MAIL.folder;
  if (f === 'starred') return m.is_starred && m.folder !== 'trash' && m.folder !== 'spam';
  if (f === 'all') return m.folder !== 'trash' && m.folder !== 'spam';
  if (f === 'snoozed') return false;
  return m.folder === f;
}
function bumpCounts(before, change) {
  let d = 0; const per = {};
  for (const m of before) {
    const wasUnreadInbox = m.folder === 'inbox' && !m.is_read;
    const after = { ...m }; if ('read' in change) after.is_read = change.read; if (change.move) after.folder = change.move;
    const isUnreadInbox = after.folder === 'inbox' && !after.is_read;
    const k = 'a:' + m.account_id; const delta = (isUnreadInbox ? 1 : 0) - (wasUnreadInbox ? 1 : 0);
    d += delta; per[k] = (per[k] || 0) + delta;
  }
  S.counts.inbox = Math.max(0, (S.counts.inbox || 0) + d);
  for (const [k, v] of Object.entries(per)) S.counts[k] = Math.max(0, (S.counts[k] || 0) + v);
  R.renderSide();
}
// The preview line: drop a repeat of the subject or the sender at its start (common in notifications)
function cleanSnip(m, subj) {
  let x = String(m.snippet || '').replace(/\s+/g, ' ').trim();
  const strip = (h) => { h = String(h || '').trim(); if (h.length > 3 && x.toLowerCase().startsWith(h.toLowerCase())) x = x.slice(h.length).replace(/^[\s:\-–—|·,.]+/, ''); };
  strip(subj); strip(m.from_name); strip(subj);
  return x.replace(/\.\.\.$|…$/, '').trim();
}
// Row time follows its date header: Today and Yesterday show the time, this week the day, older the date.
function rowWhen(iso) {
  const g = groupOf(iso), d = new Date(iso);
  if (g === 'Today' || g === 'Yesterday') return R.fmtTime(iso);
  if (g === 'This week') return d.toLocaleDateString([], { weekday: 'short' });
  return d.toLocaleDateString([], { month: 'short', day: 'numeric', ...(d.getFullYear() === new Date().getFullYear() ? {} : { year: 'numeric' }) });
}
function labelsOn(t) { return (t.labels || []).map((pid) => S.labels.find((l) => l.account_id === t.account_id && l.provider_id === pid && l.kind === 'user')).filter(Boolean); }
const threadByKey = (k) => MAIL.threads.find((t) => t.key === k);
const idsOf = (k) => { const t = threadByKey(k); if (t) return t.ids; if (MAIL.open && MAIL.open.key === k && MAIL.open.msgs) return MAIL.open.msgs.map((m) => m.id); return []; };
// ---------- Labels: Gmail labels and Outlook categories, applied per account ----------
const msgsOf = (ids) => { const all = [...MAIL.list, ...((MAIL.open && MAIL.open.msgs) || [])]; return ids.map((id) => all.find((m) => m.id === id)).filter(Boolean); };
function labelMenu(at, ids) {
  const msgs = msgsOf(ids); if (!msgs.length) return;
  const accts = [...new Set(msgs.map((m) => m.account_id))];
  const names = [...new Set(S.labels.filter((l) => l.kind === 'user' && accts.includes(l.account_id)).map((l) => l.name))].sort((a, b) => a.localeCompare(b));
  const has = (name) => { const pids = S.labels.filter((l) => l.name === name).map((l) => l.provider_id); return msgs.every((m) => (m.labels || []).some((x) => pids.includes(x))); };
  openMenu(at, [{ head: 'Label as' }, ...(names.length ? names.map((nm) => ({ label: nm, check: has(nm), dot: (S.labels.find((l) => l.name === nm) || {}).color || undefined, run: () => setLabel(ids, nm, !has(nm)) })) : [{ label: 'No labels yet', disabled: true }]), { sep: 1 }, { label: 'New label…', icon: 'plus', run: () => newLabel(ids) }]);
}
async function setLabel(ids, name, on) {
  const by = {}; msgsOf(ids).forEach((m) => { (by[m.account_id] = by[m.account_id] || []).push(m.id); });
  const skipped = [];
  for (const [aid, list] of Object.entries(by)) {
    const l = S.labels.find((x) => x.account_id === aid && x.name === name && x.kind === 'user');
    if (!l) { skipped.push(aid); continue; }
    await modify(list, on ? { addLabels: [l.provider_id] } : { removeLabels: [l.provider_id] }, { quiet: true });
  }
  if (MAIL.label && !on) fetchList();
  toast(skipped.length ? `“${name}” isn’t a label in ${skipped.map((a) => (acctOf(a) || {}).email).join(', ')}, so those messages were left as they are.` : on ? `Labeled “${name}”` : `Removed “${name}”`);
}
function newLabel(ids) {
  const accts = [...new Set(msgsOf(ids).map((m) => m.account_id))].map(acctOf).filter(Boolean);
  openDialog({
    title: 'New label',
    body: `<input class="inp" id="nl-name" maxlength="100" autocomplete="off" placeholder="Label name" aria-label="Label name"><p class="dlg-note">Made in ${esc(accts.map((a) => `${a.email} (${a.provider === 'gmail' ? 'a Gmail label' : 'an Outlook category'})`).join(' and '))}, then applied.</p>`,
    foot: '<button class="btn ghost" data-cancel>Cancel</button><button class="btn primary" data-ok>Create and apply</button>',
    onMount: (dl, close) => {
      const inp = dl.querySelector('#nl-name'), ok = dl.querySelector('[data-ok]'); setTimeout(() => inp.focus(), 30);
      const go = async () => {
        const nm = inp.value.trim(); if (!nm) return inp.focus();
        ok.disabled = true;
        try {
          for (const a of accts) if (!S.labels.some((l) => l.account_id === a.id && l.name === nm)) S.labels.push(await R.mailApi('create_label', { account_id: a.id, name: nm }));
          S.labels.sort((x, y) => x.name.localeCompare(y.name)); close(); R.renderSide(); await setLabel(ids, nm, true);
        } catch (e) { ok.disabled = false; fail(e, 'Couldn’t make that label'); }
      };
      ok.onclick = go; inp.onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); go(); } };
    },
  });
}
function moveMenu(at, ids) {
  const here = (msgsOf(ids)[0] || {}).folder;
  openMenu(at, [{ head: 'Move to' }, ...[['inbox', 'Inbox', 'inbox'], ['archive', 'Archive', 'archive'], ['spam', 'Spam', 'spam'], ['trash', 'Trash', 'trash']].map(([f, l, i]) => ({ label: l, icon: i, disabled: here === f && msgsOf(ids).every((m) => m.folder === f), run: () => modify(ids, { move: f }) }))]);
}
const pickedIds = () => MAIL.threads.filter((t) => SEL.has(t.key)).flatMap((t) => t.ids);
function pick(k, range) {
  if (range && lastPick && lastPick !== k) {
    const a = MAIL.threads.findIndex((t) => t.key === lastPick), b = MAIL.threads.findIndex((t) => t.key === k);
    if (a >= 0 && b >= 0) { const on = !SEL.has(k); MAIL.threads.slice(Math.min(a, b), Math.max(a, b) + 1).forEach((t) => (on ? SEL.add(t.key) : SEL.delete(t.key))); lastPick = k; return paint(true); }
  }
  SEL.has(k) ? SEL.delete(k) : SEL.add(k); lastPick = k; paint(true);
}
function bulk(act, at) {
  const ids = pickedIds(); if (!ids.length) return;
  const ts = MAIL.threads.filter((t) => SEL.has(t.key));
  const done = () => { SEL.clear(); };
  if (act === 'archive' || act === 'trash' || act === 'inbox' || act === 'spam') { done(); return modify(ids, { move: act }, { advance: false }); }
  if (act === 'read') { const on = ts.some((t) => t.unread); return modify(ids, { read: on }); }
  if (act === 'star') { const on = !ts.every((t) => t.starred); return modify(on ? ts.map((t) => t.ids[t.ids.length - 1]) : ids, { starred: on }); }
  if (act === 'snooze') return snoozeMenu(at, ids, done);
  if (act === 'label') return labelMenu(at, ids);
  if (act === 'move') return moveMenu(at, ids);
}
R.MAIL_SEL = SEL;
function snoozeMenu(at, ids, after) {
  const d = (days, h) => { const x = new Date(); x.setDate(x.getDate() + days); x.setHours(h, 0, 0, 0); return x; };
  const later = new Date(Date.now() + 3 * 3600e3); later.setMinutes(0, 0, 0);
  const mon = (() => { const x = d(1, 8); while (x.getDay() !== 1) x.setDate(x.getDate() + 1); return x; })();
  const sat = (() => { const x = d(1, 9); while (x.getDay() !== 6) x.setDate(x.getDate() + 1); return x; })();
  const opt = (label, t) => ({ label, hint: t.toLocaleString([], { weekday: 'short', hour: 'numeric', minute: t.getMinutes() ? '2-digit' : undefined }), icon: 'snooze', run: () => { after && after(); snooze(ids, t); } });
  openMenu(at, [{ head: 'Snooze until' }, opt('Later today', later), opt('Tomorrow', d(1, 8)), opt('This weekend', sat), opt('Next week', mon), { sep: true }, { label: 'Pick a date and time…', icon: 'cal', run: () => { after && after(); pickSnooze(ids); } }]);
}
async function snooze(ids, t) {
  try {
    await R.D.snooze(ids, t.toISOString());
    MAIL.list = MAIL.list.filter((m) => !ids.includes(m.id) || MAIL.folder !== 'inbox'); MAIL.threads = threadsOf(MAIL.list);
    if (MAIL.open && MAIL.open.msgs && MAIL.open.msgs.some((m) => ids.includes(m.id))) MAIL.open = null;
    paint(); loadCounts().then(R.renderSide);
    toast(`Snoozed until ${t.toLocaleString([], { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}`, () => R.D.snooze(ids, null).then(fetchList));
  } catch (e) { fail(e, 'Couldn’t snooze'); }
}
function pickSnooze(ids) {
  const x = new Date(Date.now() + 864e5); x.setHours(8, 0, 0, 0);
  const v = new Date(x.getTime() - x.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
  openDialog({ title: 'Snooze until', body: `<p class="dlg-note">The conversation leaves your Inbox in Letter and comes back at this time. Gmail and Outlook still show it in their own apps.</p><input class="inp" type="datetime-local" id="snz-at" value="${v}" min="${v.slice(0, 10)}T00:00">`,
    foot: '<button class="btn ghost" data-cancel>Cancel</button><button class="btn primary" data-ok>Snooze</button>',
    onMount: (dl, close) => { dl.querySelector('[data-ok]').onclick = () => { const t = new Date(dl.querySelector('#snz-at').value); if (isNaN(t) || t < new Date()) return toast('Pick a time in the future'); close(); snooze(ids, t); }; } });
}
async function syncNow(accountId) {
  if (S.syncing) return; S.syncing = true; toolbar();
  try {
    const r = await R.mailApi('sync', accountId ? { account_id: accountId } : {});
    await R.reloadAccounts(); await fetchList();
    const bad = (r.results || []).filter((x) => !x.ok);
    toast(bad.length ? `Sync finished with ${bad.length} problem${bad.length === 1 ? '' : 's'}: ${bad[0].error}` : 'Up to date');
  } catch (e) { fail(e, 'Couldn’t check for new mail'); }
  S.syncing = false; toolbar();
}

// ---------- Clicks ----------
async function onClick(e) {
  const segB = e.target.closest('[data-seg="mfilter"]');
  if (segB) { MAIL.filter = segB.dataset.v; MAIL.threads = threadsOf(MAIL.list); MAIL.sel = 0; return paint(true), toolbar(); }
  const b = e.target.closest('[data-m]');
  if (b) {
    const k = b.dataset.k, act = b.dataset.m;
    e.preventDefault(); e.stopPropagation();
    if (act === 'pick') return pick(k, e.shiftKey);
    if (act === 'pick-all') { const all = MAIL.threads.every((t) => SEL.has(t.key)); all ? SEL.clear() : MAIL.threads.forEach((t) => SEL.add(t.key)); return paint(true); }
    if (act === 'pick-none') { SEL.clear(); return paint(true); }
    if (act.startsWith('bulk-')) return bulk(act.slice(5), b);
    if (act === 'search-remote') return searchRemote();
    if (act === 'label') return labelMenu(b, idsOf(k || (MAIL.open && MAIL.open.key)));
    if (act === 'move') return moveMenu(b, idsOf(k || (MAIL.open && MAIL.open.key)));
    if (act === 'unlabel') return setLabel(idsOf(MAIL.open.key), b.dataset.name, false);
    if (act === 'chip-filter') { MAIL.filter = b.dataset.v; MAIL.threads = threadsOf(MAIL.list); MAIL.sel = 0; return paint(true); }
    if (act === 'acct-menu') return openMenu(b, [{ label: 'All accounts', check: !MAIL.account, run: () => R.showMail({ folder: MAIL.label ? 'all' : MAIL.folder, account: null, label: null, q: MAIL.q }) }, { sep: 1 }, ...S.accounts.map((a) => ({ label: a.label || a.email, dot: a.color, check: MAIL.account === a.id, run: () => R.showMail({ folder: MAIL.label ? 'all' : MAIL.folder, account: a.id, label: null, q: MAIL.q }) }))], { left: true });
    if (act === 'chip-acct') return R.showMail({ folder: MAIL.label ? 'all' : MAIL.folder, account: b.dataset.id || null, label: null, q: MAIL.q });
    if (act === 'archive' || act === 'trash' || act === 'inbox' || act === 'spam') return modify(idsOf(k || (MAIL.open && MAIL.open.key)), { move: act });
    if (act === 'star') { const t = threadByKey(k) || {}; const on = MAIL.open && MAIL.open.key === k && MAIL.open.msgs ? MAIL.open.msgs.some((m) => m.is_starred) : t.starred; const ids = idsOf(k); return modify(on ? ids : ids.slice(-1), { starred: !on }); }
    if (act === 'toggle-read') { const t = threadByKey(k); return modify(t.ids, { read: t.unread }); }
    if (act === 'read') return modify(idsOf(k), { read: true });
    if (act === 'unread') { const ids = idsOf(k); MAIL.open = null; return modify(ids.slice(-1), { read: false }); }
    if (act === 'snooze') return snoozeMenu(b, idsOf(k));
    if (act === 'close') { MAIL.open = null; history.replaceState(null, '', BASE + urlFor(MAIL)); return paint(); }
    if (act === 'expand') { MAIL.open.expanded.add(b.dataset.id); return paintReader(); }
    if (act === 'collapse') { if (MAIL.open.msgs.length > 1) { MAIL.open.expanded.delete(b.dataset.id); paintReader(); } return; }
    if (act === 'att') return downloadAtt(b.dataset.id, b.dataset.att);
    if (act === 'body-retry') { const m = MAIL.open.msgs.find((x) => x.id === b.dataset.id); const el = $('#b-' + m.id); el.innerHTML = `<div class="rd-body-sk">${bodySk()}</div>`; return loadBody(m); }
    if (act === 'sync') return syncNow();
    if (act === 'sync-one') return syncNow(b.dataset.id);
    if (act === 'reconnect') return R.connectAccount(acctOf(b.dataset.id).provider, b.dataset.id);
    if (act === 'add') return R.connectAccount(b.dataset.p);
    if (act === 'retry') return fetchList();
    if (act === 'more') { const t = MAIL.open; return openMenu(b, [{ label: 'Label…', icon: 'label', hint: 'l', run: () => labelMenu(b, idsOf(t.key)) }, { label: 'Move to…', icon: 'folder', hint: 'v', run: () => moveMenu(b, idsOf(t.key)) }, { sep: 1 }, { label: 'Mark as spam', icon: 'spam', hint: '!', run: () => modify(idsOf(t.key), { move: 'spam' }) }, { label: 'Open in ' + provName((acctOf(t.account_id) || {}).provider), icon: 'ext', run: () => openInProvider(t) }]); }
    return;
  }
  const row = e.target.closest('[data-open]');
  if (row && (e.metaKey || e.ctrlKey || e.shiftKey || SEL.size)) { e.preventDefault(); return pick(row.dataset.open, e.shiftKey); }
  if (row) { e.preventDefault(); return openThread(row.dataset.open); }
}
function openInProvider(t) {
  const a = acctOf(t.account_id) || {};
  const url = a.provider === 'gmail' ? `https://mail.google.com/mail/u/${encodeURIComponent(a.email)}/#all/${encodeURIComponent(t.thread_key)}` : 'https://outlook.live.com/mail/';
  window.open(url, '_blank', 'noopener');
}

// ---------- Keyboard shortcuts (Gmail-style; Settings → Shortcuts turns them off) ----------
const SHORTCUTS = [['j / k', 'Next / previous conversation'], ['Enter or o', 'Open conversation'], ['u or Esc', 'Back to the list'], ['e', 'Archive'], ['#', 'Move to Trash'], ['s', 'Star or unstar'], ['Shift + U', 'Mark as unread'], ['Shift + I', 'Mark as read'], ['b', 'Snooze'], ['l', 'Label'], ['v', 'Move to'], ['!', 'Mark as spam'], ['x', 'Select conversation'], ['Shift + x', 'Select a range'], ['c', 'Compose'], ['/', 'Search'], ['g then i', 'Go to Inbox'], ['g then s', 'Go to Starred'], ['g then t', 'Go to Sent'], ['?', 'Show shortcuts']];
R.SHORTCUTS = SHORTCUTS;
R.shortcutsDialog = () => openDialog({ title: 'Keyboard shortcuts', cls: 'kbd-dlg', body: `<div class="kbd-list">${SHORTCUTS.map(([k, l]) => `<div class="kbd-row"><span>${esc(l)}</span><span class="kbd-keys">${k.split(' ').map((x) => /^(\/|or|then)$/.test(x) ? `<i>${esc(x)}</i>` : `<kbd>${esc(x)}</kbd>`).join('')}</span></div>`).join('')}</div>`, foot: '<button class="btn primary" data-cancel>Done</button>' });
let gPending = 0;
document.addEventListener('keydown', (e) => {
  if (!S.loaded || !S.cfg.shortcuts || R.route.name !== 'mail' || R.layers.length || R.menu.el) return;
  if (e.metaKey || e.ctrlKey || e.altKey) return;
  const ae = document.activeElement || {};
  if (/^(INPUT|TEXTAREA|SELECT)$/.test(ae.tagName || '') || ae.isContentEditable) return;
  const k = e.key, cur = MAIL.threads[MAIL.sel];
  const key = cur ? cur.key : null, openKey = MAIL.open ? MAIL.open.key : key;
  if (gPending && Date.now() - gPending < 1200) {
    gPending = 0; const to = { i: 'inbox', s: 'starred', t: 'sent', d: 'drafts', a: 'archive' }[k];
    if (to) { e.preventDefault(); R.showMail({ folder: to, account: null, label: null, q: '' }); } return;
  }
  MAIL.kb = true;
  const move = (d) => { if (!MAIL.threads.length) return; MAIL.sel = Math.max(0, Math.min(MAIL.threads.length - 1, MAIL.sel + d)); if (MAIL.open && paneOn()) openThread(MAIL.threads[MAIL.sel].key); else { paint(true); const r = $$('#content .mrow')[MAIL.sel]; if (r) r.scrollIntoView({ block: 'nearest' }); } };
  const anchor = () => $('#content .mrow.kb') || $('#content .mrow.sel') || { x: innerWidth / 2, y: 160 };
  if (SEL.size) {
    const bk = { e: () => bulk(MAIL.folder === 'archive' && !MAIL.q ? 'inbox' : 'archive'), '#': () => bulk('trash'), '!': () => bulk('spam'), I: () => modify(pickedIds(), { read: true }), U: () => modify(pickedIds(), { read: false }), s: () => bulk('star'), l: () => bulk('label', $('.mchips [data-m="bulk-label"]')), v: () => bulk('move', $('.mchips [data-m="bulk-move"]')), b: () => bulk('snooze', $('.mchips [data-m="bulk-snooze"]')), Escape: () => { SEL.clear(); paint(true); } };
    if (bk[k]) { e.preventDefault(); return bk[k](); }
  }
  const run = {
    x: () => key && pick(key, e.shiftKey), X: () => key && pick(key, true),
    l: () => openKey && labelMenu(anchor(), idsOf(openKey)),
    v: () => openKey && moveMenu(anchor(), idsOf(openKey)),
    '!': () => openKey && modify(idsOf(openKey), { move: 'spam' }),
    j: () => move(1), k: () => move(-1), ArrowDown: () => move(1), ArrowUp: () => move(-1),
    o: () => key && openThread(key), Enter: () => key && openThread(key),
    e: () => openKey && modify(idsOf(openKey), { move: MAIL.folder === 'archive' ? 'inbox' : 'archive' }),
    '#': () => openKey && modify(idsOf(openKey), { move: 'trash' }),
    s: () => { if (!openKey) return; const t = threadByKey(openKey); const on = t ? t.starred : false; modify(on ? idsOf(openKey) : idsOf(openKey).slice(-1), { starred: !on }); },
    U: () => openKey && (MAIL.open = null, modify(idsOf(openKey).slice(-1), { read: false })),
    I: () => openKey && modify(idsOf(openKey), { read: true }),
    b: () => { if (!openKey) return; const r = $('#content .mrow.kb') || $('#content .reader .icon-btn[data-m="snooze"]'); snoozeMenu(r || { x: innerWidth / 2, y: 160 }, idsOf(openKey)); },
    c: () => R.ACT.compose(), '?': () => R.shortcutsDialog(), g: () => { gPending = Date.now(); },
    Escape: () => { if (MAIL.open) { MAIL.open = null; history.replaceState(null, '', BASE + urlFor(MAIL)); paint(); } },
  };
  run.u = run.Escape;
  const fn = run[k]; if (!fn) return;
  e.preventDefault(); fn();
});

// ---------- Snooze wake-up: when a snooze ends, the conversation comes back to the top of the Inbox ----------
setInterval(() => {
  if (!S.loaded || !S.nextWake || S.nextWake > nowIso() || document.hidden) return;
  S.nextWake = null;
  loadCounts().then(R.renderSide);
  if (R.route.name === 'mail' && MAIL.folder === 'inbox' && !MAIL.q) { fetchList(); toast('A snoozed conversation is back in your Inbox'); }
}, 20000);

// ---------- Live: new mail and changes appear without a reload ----------
let chan = null, liveT = 0, healthT = 0;
function bump() { clearTimeout(liveT); liveT = setTimeout(() => { if (R.route.name === 'mail' && !MAIL.loading) fetchList(); loadCounts().then(R.renderSide); }, 600); }
R.startLive = () => {
  R.stopLive();
  if (!R.demo && S.me.id) {
    try {
      chan = sb.channel('letter-mail-' + S.me.id)
        .on('postgres_changes', { event: '*', schema: 'public', table: 'mail_messages', filter: 'user_id=eq.' + S.me.id }, bump)
        .on('postgres_changes', { event: '*', schema: 'public', table: 'mail_accounts', filter: 'user_id=eq.' + S.me.id }, () => { R.reloadAccounts().then(() => { if (R.route.name === 'mail') paint(true); }); })
        .subscribe();
    } catch (e) { chan = null; }
  }
  // A safety net under Realtime: look again every minute while visible, so the inbox and the sync health are never silently stale.
  healthT = setInterval(() => { if (document.visibilityState === 'visible' && S.loaded) { R.reloadAccounts().then(() => { if (R.route.name === 'mail') fetchList(); }).catch(() => {}); } }, 60_000);
};
R.stopLive = () => { clearInterval(healthT); if (chan) { try { sb.removeChannel(chan); } catch (e) {} chan = null; } };
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && S.loaded) bump(); });

// ---------- Route ----------
// /, /starred, /sent, … and /<folder>/<message id> to open a conversation. ?a=<account> ?l=<label> ?q=<search>
R.addRoute(/^(?:(inbox|starred|snoozed|sent|drafts|archive|spam|trash|all))?(?:\/([0-9a-f-]{36}))?$/, 'mail', (c, folder, openId) => {
  const p = new URLSearchParams(location.search);
  const next = { folder: folder || 'inbox', account: p.get('a') || null, label: p.get('l') || null, q: p.get('q') || '' };
  const changed = ['folder', 'account', 'label', 'q'].some((k) => (MAIL[k] || null) !== (next[k] || null));
  Object.assign(MAIL, next);
  R.title = title();
  c.onclick = onClick;
  if (changed || !MAIL.list.length) { MAIL.open = null; MAIL.list = []; MAIL.threads = []; MAIL.loading = true; MAIL.sel = 0; }
  paint();
  if (changed || !MAIL.threads.length) fetchList().then(() => { if (openId) openById(openId); });
  else if (openId && (!MAIL.open || !MAIL.open.msgs || !MAIL.open.msgs.some((m) => m.id === openId))) openById(openId);
});
async function openById(id) {
  const t = MAIL.threads.find((x) => x.ids.includes(id));
  if (t) return openThread(t.key, { noUrl: true });
  try { const m = await R.D.message(id); if (m) openThread(m.account_id + '|' + m.thread_key, { noUrl: true, id }); } catch (e) {}
}

// ---------- Compose: a floating document sheet (Superhuman). Sending stays off until phase 3 and Joey's approval. ----------
// The draft is kept on this device while you write (and survives minimize and reload); server drafts arrive with sending.
const DRAFT_KEY = 'letter.draft.v1';
const loadDraft = () => { try { return JSON.parse(localStorage.getItem(DRAFT_KEY) || 'null'); } catch (e) { return null; } };
const EMAIL_RE = /^[^\s@<>(),;:"]+@[^\s@<>(),;:"]+\.[^\s@<>(),;:"]{2,}$/;
let CS = null;   // { el, scrim, dock, d (draft) }
R.compose = function compose() {
  if (CS && CS.dock) return restoreSheet();
  if (CS) return;
  const accts = S.accounts.filter((a) => a.status === 'active');
  const d = loadDraft() || { from: accts[0] ? accts[0].id : '', to: [], cc: [], bcc: [], subject: '', html: '' };
  if (!accts.some((a) => a.id === d.from)) d.from = accts[0] ? accts[0].id : '';
  // Docked bottom-right over the inbox (you can still read and click mail); Expand makes it a centered sheet.
  const scrim = document.createElement('div'); scrim.className = 'cs-scrim'; scrim.hidden = true;
  const el = document.createElement('section'); el.className = 'csheet docked'; el.setAttribute('role', 'dialog'); el.setAttribute('aria-modal', 'false'); el.setAttribute('aria-label', 'New message');
  const from = accts.map((a) => `<option value="${a.id}" ${a.id === d.from ? 'selected' : ''}>${esc((a.display_name ? a.display_name + ' · ' : '') + a.email)}</option>`).join('') || '<option value="">Connect an account first</option>';
  const tool = (icon, label, extra = '') => `<button type="button" class="icon-btn" data-fmt="${icon}" title="${label}" aria-label="${label}" ${extra}>${ic(icon, 'sm')}</button>`;
  const rcpt = (k, label, hidden) => `<div class="cs-row" data-row="${k}" ${hidden ? 'hidden' : ''}><label for="cs-${k}">${label}</label><div class="cs-rcpt" data-list="${k}"><input id="cs-${k}" type="text" autocomplete="off" spellcheck="false" aria-label="${label}"></div>${k === 'to' ? `<button type="button" class="cs-cc" data-cc ${d.cc.length || d.bcc.length ? 'hidden' : ''}>Cc Bcc</button>` : '<span></span>'}</div>`;
  const acct = accts.find((a) => a.id === d.from);
  el.innerHTML = `<div class="cs-h"><b>New message</b><button class="icon-btn" data-cs="min" title="Minimize" aria-label="Minimize">${ic('minus', 'sm')}</button><button class="icon-btn" data-cs="big" title="Expand" aria-label="Expand">${ic('maximize', 'sm')}</button><button class="icon-btn" data-cs="close" title="Close (Esc). The draft stays on this device." aria-label="Close">${ic('x', 'sm')}</button></div>
    <div class="cs-row"><label for="cs-from">From</label><div class="cs-from"><span class="cls-dot" data-dot style="--c:${acct ? acct.color : 'var(--ink3)'}"></span><select id="cs-from">${from}</select><span class="chev">${ic('chevD', 'xs')}</span></div><span></span></div>
    ${rcpt('to', 'To')}${rcpt('cc', 'Cc', !d.cc.length && !d.bcc.length)}${rcpt('bcc', 'Bcc', !d.cc.length && !d.bcc.length)}
    <div class="cs-row"><label for="cs-subj">Subject</label><input id="cs-subj" class="subj" type="text" autocomplete="off" value="${esc(d.subject)}"><span></span></div>
    <div class="cs-body" contenteditable="true" role="textbox" aria-multiline="true" aria-label="Message" data-ph="Write your message"></div>
    <div class="cs-foot"><button class="cs-send" disabled title="Sending isn’t turned on yet. Your draft is kept on this device.">${ic('send', 'sm')}Send</button>
      ${tool('bold', 'Bold (⌘B)')}${tool('italic', 'Italic (⌘I)')}${tool('link', 'Link')}${tool('ulist', 'Bulleted list')}${tool('olist', 'Numbered list')}${tool('quote', 'Quote')}<span class="sep"></span>
      <button type="button" class="icon-btn" disabled title="Attach from Shelf (not available yet)" aria-label="Attach from Shelf">${ic('clip', 'sm')}</button>
      <span class="spacer"></span><span class="cs-saved" aria-live="polite">${loadDraft() ? 'Draft on this device' : ''}</span>
      <button type="button" class="icon-btn" data-cs="discard" title="Discard draft" aria-label="Discard draft">${ic('trash', 'sm')}</button></div>`;
  document.body.append(scrim, el);
  CS = { el, scrim, dock: null, d };
  const body = el.querySelector('.cs-body'); body.innerHTML = d.html || '';
  const saved = el.querySelector('.cs-saved');
  let t = 0;
  const save = () => {
    saved.textContent = 'Saving…'; clearTimeout(t);
    t = setTimeout(() => { d.subject = el.querySelector('#cs-subj').value; d.html = body.innerHTML; d.from = el.querySelector('#cs-from').value;
      const empty = !d.to.length && !d.cc.length && !d.bcc.length && !d.subject.trim() && !body.textContent.trim();
      try { if (empty) localStorage.removeItem(DRAFT_KEY); else localStorage.setItem(DRAFT_KEY, JSON.stringify(d)); } catch (e) {}
      saved.textContent = empty ? '' : 'Draft saved on this device'; }, 500);
  };
  // Recipients become chips on Enter, comma, Tab or leaving the field
  const paintList = (k) => { const box = el.querySelector(`[data-list="${k}"]`), inp = box.querySelector('input'); box.querySelectorAll('.rchip').forEach((c) => c.remove()); d[k].forEach((v, i) => { const c = document.createElement('span'); c.className = 'rchip' + (EMAIL_RE.test(v) ? '' : ' bad'); c.innerHTML = `<span>${esc(v)}</span><button type="button" aria-label="Remove ${esc(v)}" data-rm="${k}:${i}">${ic('x', 'xs')}</button>`; box.insertBefore(c, inp); }); };
  ['to', 'cc', 'bcc'].forEach((k) => {
    paintList(k);
    const inp = el.querySelector('#cs-' + k);
    const commit = () => { const parts = inp.value.split(/[,;\s]+/).map((x) => x.trim().replace(/^<|>$/g, '')).filter(Boolean); if (parts.length) { d[k].push(...parts); inp.value = ''; paintList(k); save(); } };
    inp.onkeydown = (e) => { if (e.key === 'Enter' || e.key === ',' || (e.key === 'Tab' && inp.value)) { e.preventDefault(); commit(); } else if (e.key === 'Backspace' && !inp.value && d[k].length) { d[k].pop(); paintList(k); save(); } };
    inp.onblur = commit;
    inp.onpaste = () => setTimeout(commit, 0);
  });
  el.querySelectorAll('[data-list]').forEach((box) => box.onclick = (e) => { const rm = e.target.closest('[data-rm]'); if (rm) { const [k, i] = rm.dataset.rm.split(':'); d[k].splice(+i, 1); paintList(k); save(); } else box.querySelector('input').focus(); });
  el.querySelector('[data-cc]') && (el.querySelector('[data-cc]').onclick = (e) => { el.querySelectorAll('[data-row="cc"], [data-row="bcc"]').forEach((r) => r.hidden = false); e.currentTarget.hidden = true; el.querySelector('#cs-cc').focus(); });
  const sel = el.querySelector('#cs-from'); sel.onchange = () => { const a = accts.find((x) => x.id === sel.value); el.querySelector('[data-dot]').style.setProperty('--c', a ? a.color : 'var(--ink3)'); save(); };
  el.querySelector('#cs-subj').oninput = save; body.oninput = save;
  const cmd = { bold: 'bold', italic: 'italic', ulist: 'insertUnorderedList', olist: 'insertOrderedList' };
  el.querySelectorAll('[data-fmt]').forEach((b) => b.onmousedown = (e) => { e.preventDefault(); body.focus(); const k = b.dataset.fmt; if (cmd[k]) document.execCommand(cmd[k]); else if (k === 'quote') document.execCommand('formatBlock', false, 'blockquote'); else if (k === 'link') { const u = prompt('Link address'); if (u && /^(https?:|mailto:)/i.test(u.trim())) document.execCommand('createLink', false, u.trim()); } save(); });
  el.querySelector('[data-cs="min"]').onclick = minimizeSheet;
  el.querySelector('[data-cs="big"]').onclick = () => { const big = el.classList.toggle('big'); el.classList.toggle('docked', !big); scrim.hidden = !big; el.setAttribute('aria-modal', String(big)); const b = el.querySelector('[data-cs="big"]'); b.title = big ? 'Dock' : 'Expand'; b.setAttribute('aria-label', b.title); b.innerHTML = ic(big ? 'minimize2' : 'maximize', 'sm'); };
  el.querySelector('[data-cs="close"]').onclick = closeSheet;
  scrim.onclick = minimizeSheet;
  el.querySelector('[data-cs="discard"]').onclick = () => { try { localStorage.removeItem(DRAFT_KEY); } catch (e) {} closeSheet(); toast('Draft discarded'); };
  el.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeSheet(); }
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); toast('Sending isn’t turned on yet. Your draft is saved on this device.'); }
  });
  setTimeout(() => (d.to.length ? (d.subject ? body : el.querySelector('#cs-subj')) : el.querySelector('#cs-to')).focus(), 30);
};
function minimizeSheet() {
  if (!CS || CS.dock) return;
  CS.el.hidden = true; CS.scrim.hidden = true;
  const dock = document.createElement('div'); dock.className = 'cdock'; dock.setAttribute('role', 'button'); dock.tabIndex = 0;
  dock.innerHTML = `<b>${esc(CS.el.querySelector('#cs-subj').value || 'New message')}</b><button class="icon-btn" data-up aria-label="Open draft" title="Open">${ic('maximize', 'sm')}</button><button class="icon-btn" data-x aria-label="Close" title="Close (the draft stays on this device)">${ic('x', 'sm')}</button>`;
  dock.onclick = (e) => { if (e.target.closest('[data-x]')) { e.stopPropagation(); return closeSheet(); } restoreSheet(); };
  document.body.appendChild(dock); CS.dock = dock;
}
function restoreSheet() { if (!CS) return; if (CS.dock) { CS.dock.remove(); CS.dock = null; } CS.el.hidden = false; CS.scrim.hidden = !CS.el.classList.contains('big'); CS.el.querySelector('.cs-body').focus(); }
function closeSheet() { if (!CS) return; CS.el.remove(); CS.scrim.remove(); if (CS.dock) CS.dock.remove(); CS = null; }
})();

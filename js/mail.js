/* Letter — mail: data, the unified list, conversations, the reading pane, triage, shortcuts, live updates.
   Lists, counts and search are answered from the rows this browser keeps (js/store.js), which ask Supabase only for what
   changed (RLS: your rows only). Anything that must change Gmail or Outlook goes through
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
const STALE_MS = 10 * 60 * 1000; // the scheduled sync runs every 2 minutes; 10 minutes without a good sync is a problem
const nowIso = () => new Date().toISOString();

// ---------- Search operators (Gmail-style): from: to: subject: has:attachment is:unread|read|starred|snoozed
// in:inbox|archive|sent|drafts|trash|spam|all  folder: (or label:)  account:  before:/after: YYYY-MM-DD  newer_than:/older_than: 7d|2w|3m|1y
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
      if (k === 'folder') { if (FOLDER_ALIAS[vl]) out.in = FOLDER_ALIAS[vl]; else out.label.push(vl); }
      else if (k === 'from' || k === 'to' || k === 'subject' || k === 'label' || k === 'account') out[k].push(vl);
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
function qAccounts(pq) { return pq.account.length ? S.accounts.filter((a) => pq.account.some((x) => (a.label || '').toLowerCase().includes(x) || a.email.toLowerCase().includes(x) || provName(a).toLowerCase() === x)).map((a) => a.id) : null; }
function qLabels(pq) { return pq.label.map((x) => S.labels.filter((l) => l.name.toLowerCase() === x || l.name.toLowerCase().replace(/\s+/g, '-') === x).map((l) => l.provider_id)); }
// Words and "phrases" to find anywhere in sender, subject or preview; -word leaves those out. Used to query and to highlight.
function searchTerms(text) {
  const pos = [], neg = [];
  for (const raw of String(text || '').match(/-?"[^"]*"|\S+/g) || []) {
    const no = raw.startsWith('-'), w = raw.replace(/^-/, '').replace(/[%_,()"\\*]/g, ' ').replace(/\s+/g, ' ').trim();
    if (w && w.toLowerCase() !== 'or') (no ? neg : pos).push(w);
  }
  return { pos, neg };
}
R.searchTerms = searchTerms;
// A word matches where a word begins: here, and the same way in the database (mail_search).
const wordRe = (t, flags = 'i') => new RegExp((/^[a-z0-9]/i.test(t) ? '(?<![\\p{L}\\p{N}])' : '') + t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), flags + 'u');
R.hasWord = (hay, t) => wordRe(t).test(hay);
const addrText = (m) => [...(m.to_addrs || []), ...(m.cc_addrs || [])].map((x) => typeof x === 'string' ? x : (x.name || '') + ' ' + (x.email || x.address || '')).join(' ').toLowerCase();
// Checks one row against the parts of a query the database can't (to:/cc: live in JSON). demo.js uses it for everything.
R.matchesQuery = (m, pq, full) => {
  if (pq.to.length && !pq.to.every((x) => addrText(m).includes(x))) return false;
  if (!full) return true;
  const hay = (m.subject + ' ' + m.from_name + ' ' + m.from_email + ' ' + m.snippet).toLowerCase();
  if (pq.text && !pq.text.replace(/"/g, '').toLowerCase().split(/\s+/).filter((w) => w && w !== 'or').every((w) => w.startsWith('-') ? !R.hasWord(hay, w.slice(1)) : R.hasWord(hay, w))) return false;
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

// ---------- One mailbox or search, out of the rows kept here ----------
// New mail waits until it has been sorted, so it shows up once, in the right tab. After a minute it shows regardless.
const SORT_WAIT = 60_000;
let sortT = 0;
R.sorting = (m) => {
  if (m.category || m.older || m.folder !== 'inbox') return false;
  const left = SORT_WAIT - (Date.now() - Date.parse(m.updated_at || 0));
  if (!(left > 0)) return false;
  if (!sortT) sortT = setTimeout(() => { sortT = 0; R.fetchList(); R.loadCounts && R.loadCounts().then(R.renderSide); }, left + 500);
  return true;
};
const labelPids = (id) => { const l = S.labels.find((y) => y.id === id); return l ? S.labels.filter((y) => y.kind === 'user' && y.name.toLowerCase() === l.name.toLowerCase()).map((y) => y.provider_id) : null; };
const inFolder = (f) => {
  const now = nowIso();
  return f === 'inbox' ? (m) => m.folder === 'inbox' && !(m.snoozed_until && m.snoozed_until >= now)
    : f === 'starred' ? (m) => m.is_starred && m.folder !== 'trash' && m.folder !== 'spam'
    : f === 'snoozed' ? (m) => !!m.snoozed_until && m.snoozed_until > now
    : f === 'all' ? (m) => m.folder !== 'trash' && m.folder !== 'spam'
    : f === 'any' ? () => true : (m) => m.folder === f;
};
function queryTest(pq) {
  const { pos, neg } = searchTerms(pq.text), yes = pos.map((t) => wordRe(t)), no = neg.map((t) => wordRe(t));
  const at = (re, m) => re.test(m.subject || '') || re.test(m.from_name || '') || re.test(m.from_email || '') || re.test(m.snippet || '');
  const has = (v, x) => String(v || '').toLowerCase().includes(x);
  const rest = { ...pq, text: '', from: [], subject: [], is: pq.is.filter((x) => x !== 'snoozed') };
  return (m) => yes.every((re) => at(re, m)) && !no.some((re) => at(re, m)) && pq.from.every((x) => has(m.from_email, x) || has(m.from_name, x)) && pq.subject.every((x) => has(m.subject, x)) && R.matchesQuery(m, rest, true);
}
// The rows of a view, or null when only the server can answer (a search that has to look past what is kept here).
function localRows(v, folder) {
  if (!R.store.on || !R.store.ready || (v.q && !R.store.complete)) return null;
  const pq = v.q ? parseQuery(v.q) : null, olderToo = pq && MAIL.remote && MAIL.remote.q === v.q;
  const pids = v.label ? labelPids(v.label) : null, inF = inFolder(folder || (pq ? searchFolder(pq) : v.folder)), ok = pq ? queryTest(pq) : null;
  const edge = v.q || folder ? null : R.store.edge(v);
  return R.store.all().filter((m) => !(edge && (m.received_at < edge.at || (m.received_at === edge.at && m.id < edge.id))) && (olderToo || !m.older) && (!v.account || m.account_id === v.account) && inF(m) && !R.sorting(m) && (!pids || (m.labels || []).some((l) => pids.includes(l))) && (!ok || ok(m))).map((m) => ({ ...m }));
}
const searchArgs = (v) => {
  const pq = parseQuery(v.q), t = searchTerms(pq.text), ac = qAccounts(pq), labels = qLabels(pq), is = (x) => pq.is.includes(x);
  if (v.label) labels.push(labelPids(v.label) || []);
  return { p_words: t.pos, p_without: t.neg, p_from: pq.from, p_subject: pq.subject, p_to: pq.to, p_folder: searchFolder(pq), p_accounts: v.account ? (ac && !ac.includes(v.account) ? [] : [v.account]) : ac, p_labels: labels,
    p_read: is('unread') ? false : is('read') ? true : null, p_starred: is('starred') || null, p_attachments: pq.has.includes('attachment') || null, p_invite: pq.has.includes('invite') || null,
    p_after: pq.after ? pq.after.toISOString() : null, p_until: pq.before ? pq.before.toISOString() : null, p_older: !!(MAIL.remote && MAIL.remote.q === v.q), p_limit: v.all ? 300 : 100 };
};

// ---------- Data (Supabase). js/demo.js swaps this for sample data on localhost. ----------
const D = {
  // Logos are read for the senders named; with none named, for every sender. domainIndex is the same list without the pictures.
  async domains(only) { let x = sb.from('mail_domains').select('domain,official,logo,logo_source,dmarc,logo_key'); if (only) x = x.in('domain', only); return q(x.limit(2000)); },
  async domainIndex() { return q(sb.from('mail_domains').select('domain,official,logo_source,dmarc,logo_key').limit(2000)); },
  // Everything a count badge can be about: the Inbox and Spam, unread Trash and folder mail, starred and snoozed mail.
  async countRows() { const now = nowIso(); return R.store.all().filter((m) => !m.older && !R.sorting(m) && (m.folder === 'inbox' || m.folder === 'spam' || (!m.is_read && (m.folder === 'trash' || (m.labels || []).length)) || m.is_starred || m.snoozed_until > now)).map((m) => ({ ...m })); },
  async accountEmails(id) { const r = await q(sb.rpc('mail_account_emails', { p_account: id })); return r.map((x) => typeof x === 'string' ? x : x.mail_account_emails); },
  async letterDrafts() { return q(sb.from('mail_drafts').select('*').in('status', ['draft', 'scheduled', 'failed', 'sending', 'trashed', 'archived']).order('updated_at', { ascending: false }).limit(200)); },
  async saveDraft(d) { const row = { ...d, user_id: S.me.id, updated_at: new Date().toISOString() }; return q(sb.from('mail_drafts').upsert(row).select('*').single()); },
  async deleteDraft(id) { return q(sb.from('mail_drafts').delete().eq('id', id)); },
  async setDraftStatus(ids, status) { return q(sb.from('mail_drafts').update({ status, send_at: null, updated_at: new Date().toISOString() }).in('id', ids)); },
  async senders() { return q(sb.from('mail_senders').select('*').order('created_at', { ascending: false })); },
  async rules() { return q(sb.from('mail_rules').select('*').order('created_at')); },
  async saveRule(r) { return q(sb.from('mail_rules').upsert({ ...r, user_id: S.me.id }).select('*').single()); },
  async deleteRule(id) { return q(sb.from('mail_rules').delete().eq('id', id)); },
  async dismiss(message_id, kind, answer) { return q(sb.from('mail_dismissals').upsert({ user_id: S.me.id, message_id, kind, answer }, { onConflict: 'user_id,message_id,kind' })); },
  // Addresses merged into someone else come along as that person's other addresses.
  async contacts() {
    const [rows, merged] = await Promise.all([q(sb.from('mail_contacts').select('*').is('merged_into', null).order('last_at', { ascending: false }).limit(2000)), q(sb.from('mail_contacts').select('id,email,merged_into').not('merged_into', 'is', null).limit(1000))]);
    const also = new Map(); for (const m of merged) also.set(m.merged_into, [...(also.get(m.merged_into) || []), m.email]);
    return rows.map((c) => (also.has(c.id) ? { ...c, also: also.get(c.id) } : c));
  },
  async mergeContact(id, into) { return q(sb.from('mail_contacts').update({ merged_into: into }).eq('id', id)); },
  async saveContact(c) { return q(sb.from('mail_contacts').upsert({ ...c, user_id: S.me.id }, { onConflict: 'user_id,email' }).select('*').single()); },
  async grants() { return q(sb.from('mail_mcp_grants').select('*').order('granted_at', { ascending: false })); },
  async audit() { return q(sb.from('mail_mcp_audit').select('*').order('created_at', { ascending: false }).limit(500)); },
  async shelfFiles(qs) { let x = sb.from('shelf_files').select('id,name,mime,size,library,updated_at,owner').is('trashed_at', null).eq('ready', true).order('updated_at', { ascending: false }).limit(120); if (qs) x = x.ilike('name', '%' + qs.replace(/[%,]/g, '') + '%'); return q(x); },
  async recentPeople() { return R.store.all().slice(0, 600); },
  async list(v) {
    const here = localRows(v); if (here) return here;
    let rows = [], args = searchArgs(v), r;
    do { r = await q(sb.rpc('mail_search', args)); rows = rows.concat(r.rows); if (r.next) args = { ...args, p_before: r.next.at, p_before_id: r.next.id }; } while (v.all && r.next && rows.length < 5000);
    v.elsewhere = r.elsewhere; v.cut = !!r.next; return rows;
  },
  async thread(accountId, key, inTrash) { return (await D.threads([key])).filter((m) => m.account_id === accountId && (inTrash || m.folder !== 'trash')).slice(-100); },
  async threads(keys) {
    if (R.store.complete) { const want = new Set(keys); return R.store.all().filter((m) => want.has(m.thread_key)).reverse().map((m) => ({ ...m })); }
    return q(sb.from('mail_list').select('*').in('thread_key', keys).order('received_at', { ascending: true }).limit(1000));
  },
  async message(id) { return R.store.rows.get(id) || q(sb.from('mail_messages').select('id,account_id,thread_key,folder').eq('id', id).maybeSingle()); },
  async snooze(ids, until) { await q(sb.from('mail_messages').update({ snoozed_until: until }).in('id', ids)); R.store.patch(ids, (m) => ({ ...m, snoozed_until: until })); },
  async exportList(accountId) {
    const rows = [];
    for (let from = 0; from < 20000; from += 1000) {
      let x = sb.from('mail_messages').select('id,account_id,folder,from_email,received_at,labels');
      if (accountId) x = x.eq('account_id', accountId);
      const page = await q(x.order('received_at', { ascending: true }).order('id').range(from, from + 999));
      rows.push(...page); if (page.length < 1000) break;
    }
    return rows;
  },
  async storage() { return q(sb.rpc('mail_storage')); },
};
R.D = D; R.P3 = R.P4 = R.P5 = true;

// ---------- Accounts: health in plain words ----------
R.isStale = (a) => a.status === 'active' && !!a.last_sync_ok_at && !!S.acctAt && Date.now() - S.acctAt < 330_000 && S.acctAt - new Date(a.last_sync_ok_at).getTime() > STALE_MS;
R.acctProblem = (a) => a.status === 'reauth' ? 'Sign in again to keep this inbox up to date'
  : a.status === 'error' ? (a.status_detail || 'Sync is failing')
  : R.isStale(a) ? `Not synced since ${R.fmtAgo(a.last_sync_ok_at)}` : '';
R.syncLine = (a) => a.status === 'reauth' ? 'Needs you to sign in again' : !a.last_sync_ok_at ? (a.last_error ? 'First sync failed' : 'First sync running…') : loadingIn(a) ? 'Still loading' : behind(a) ? `Last answered ${clock(a.last_sync_ok_at)}` : `Complete · checked ${clock(a.last_sync_ok_at)}`;
const acctOf = (id) => S.accounts.find((a) => a.id === id);
// The time of a check; with its date when that was not today.
const clock = (t) => (new Date(t).toDateString() === new Date().toDateString() ? R.fmtTime(t) : `${new Date(t).toLocaleDateString([], { month: 'short', day: 'numeric' })}, ${R.fmtTime(t)}`);
// An account that should be answering and isn't. One that needs a new sign-in is said separately.
const behind = (a) => a.status === 'error' || R.isStale(a);
// An account whose first copy is still coming in. The server brings in a few hundred messages per run, newest first, so
// just after connecting it is done only once mail from near the start of its 60 days is here (or it holds few messages).
function loadingIn(a) {
  if (a.status !== 'active') return false;
  if (!a.last_sync_ok_at) return !a.last_error;
  const born = Date.parse(a.created_at);
  if (!R.store.on || !(Date.now() - born < 15 * 60_000)) return false;
  const mine = R.store.all().filter((m) => m.account_id === a.id);
  return mine.length >= 290 && Date.parse(mine[mine.length - 1].received_at) > born - 55 * 864e5;
}
// An account's own name in a sentence: its provider, or its address when two share one.
const shortAcct = (a) => (S.accounts.filter((x) => provName(x) === provName(a)).length > 1 ? a.email : provName(a));
// Mail from an account still loading waits behind one line above the Inbox, instead of slipping into a list being read.
const HELD = new Set();
function holdNew() {
  const some = S.accounts.some((a) => a.last_sync_ok_at && !loadingIn(a));
  for (const a of S.accounts) if (some && loadingIn(a)) HELD.add(a.id);
  for (const id of HELD) { const a = acctOf(id); if (!a || a.status !== 'active' || !some) HELD.delete(id); }
}
const holds = () => HELD.size > 0 && MAIL.folder === 'inbox' && !MAIL.q && !MAIL.label && !MAIL.account;
const isHeld = (m) => HELD.has(m.account_id) && m.folder === 'inbox';
// Lets in what has finished loading. Accounts still coming in keep waiting.
function release() { let n = 0; for (const id of HELD) { const a = acctOf(id); if (!a || !loadingIn(a)) { HELD.delete(id); n++; } } return n > 0; }
const provName = R.provName;

// Counts are of unread conversations (in Spam, of all of them), grouped exactly as the list groups them, so a badge never disagrees with what
// opening it shows. They are worked out here from one copy of the rows, so a change shows at once with nothing to wait for.
function countsFrom(rows, draftIds) {
  const per = {}, at = nowIso();
  const snoozed = (m) => !!m.snoozed_until && m.snoozed_until > at;
  for (const a of S.accounts) {
    const mine = rows.filter((m) => m.account_id === a.id), convs = (f) => groupRows(mine.filter(f));
    const inbox = convs((m) => m.folder === 'inbox' && !snoozed(m)).filter((t) => t.unread);
    per[a.id] = {
      inbox: inbox.length, primary: 0, updates: 0, promotions: 0,
      spam: convs((m) => m.folder === 'spam').length,
      trash: convs((m) => m.folder === 'trash').filter((t) => t.unread).length,
      starred: convs((m) => m.is_starred && m.folder !== 'trash' && m.folder !== 'spam').length,
      snoozed: convs(snoozed).length,
      drafts: draftIds.filter((id) => id === a.id).length,
    };
    for (const t of inbox) per[a.id][catOf(t)]++;
    // Folders: unread conversations with mail in them, by name, so one folder in two accounts adds up.
    for (const l of S.labels) if (l.kind === 'user' && l.account_id === a.id) {
      const n = convs((m) => m.folder !== 'trash' && m.folder !== 'spam' && (m.labels || []).includes(l.provider_id)).filter((t) => t.unread).length;
      if (n) per[a.id]['f:' + l.name.toLowerCase()] = n;
    }
  }
  return per;
}
let countSeq = 0, draftIds = [];
function recount() { S.per = countsFrom(S.idx || [], draftIds); sumCounts(); }
async function loadCounts() {
  const seq = ++countSeq;
  await R.pull().catch(() => {});   // a read that failed keeps the counts already shown
  if (seq === countSeq) await countNow();
}
async function countNow() {
  const seq = countSeq, [rows, drafts] = await Promise.all([R.D.countRows(), R.D.draftAccounts ? R.D.draftAccounts() : draftIds]);
  if (seq !== countSeq) return;
  draftIds = drafts;
  S.idx = pending(HELD.size && !MAIL.account ? rows.filter((m) => !isHeld(m)) : rows);
  S.nextWake = S.idx.map((m) => m.snoozed_until).filter((x) => x && x > nowIso()).sort()[0] || null;
  recount();
  if (R.route.name === 'mail' && !MAIL.loading) paintTabs();
}
// Changes on their way to Gmail or Outlook. Rows read meanwhile still show them, so nothing flickers back.
const PENDING = new Map(), SEEN = new Map();
function changed(m, change) {
  const x = { ...m };
  if ('read' in change) x.is_read = change.read; if ('starred' in change) x.is_starred = change.starred;
  if (change.move) { x.folder = change.move; if (change.move !== 'spam') x.snoozed_until = null; }
  if (change.addLabels || change.removeLabels) x.labels = [...new Set([...(x.labels || []).filter((l) => !(change.removeLabels || []).includes(l)), ...(change.addLabels || [])])];
  return x;
}
const pending = (rows) => (PENDING.size ? rows.map((m) => (PENDING.has(m.id) ? PENDING.get(m.id).reduce((x, p) => changed(x, p), m) : m)) : rows);
// What the sidebar and tabs show: the chosen account only, or every account together.
function sumCounts() {
  const ids = R.MAIL && R.MAIL.account ? [R.MAIL.account] : S.accounts.map((a) => a.id);
  const out = {};
  for (const id of ids) for (const [k, v] of Object.entries((S.per || {})[id] || {})) out[k] = (out[k] || 0) + v;
  S.accounts.forEach((a) => { out['a:' + a.id] = ((S.per || {})[a.id] || {}).inbox || 0; });
  S.counts = out;
}
R.sumCounts = sumCounts;
// Sender logos and checks are kept in this browser (js/logos.js). Supabase is asked only for a sender not seen before,
// and once a day for a small list without pictures, to pick up a logo or check that changed.
const DAY = 864e5, ASKED = new Map();   // ASKED: a new sender's domain -> when to ask again, while the server is still looking it up
let domainsAt = 0, domainsBusy = null;
R.warmDomains = async (uid) => { S.domains = {}; domainsAt = 0; ASKED.clear(); const k = await R.warmLogos(uid); if (S.me.id === uid) { S.domains = k.domains; domainsAt = k.at; } };
function newSenders() {
  const out = new Set(), now = Date.now();
  for (const rows of [MAIL.list, ...CACHE.values()]) for (const m of rows) {
    if (!m.auth || m.auth.dmarc !== 'pass') continue;
    const addr = String(m.from_email || '').toLowerCase(), d = SHOP_SENDERS[addr] || (MUSE_RE.test(addr) || platformOf(addr) ? '' : addr.split('@')[1]);
    if (!d || S.domains[d]) continue;
    const a = ASKED.get(d); if (!a || (a.n < 8 && a.next <= now)) out.add(d);
  }
  return [...out].slice(0, 100);
}
async function readDomains() {
  const uid = S.me.id, take = (rows) => { if (S.me.id !== uid) return false; for (const d of rows) S.domains[d.domain] = d; R.keepLogos(rows); return rows.length > 0; };
  if (!domainsAt || !Object.keys(S.domains).length) {
    const rows = await R.D.domains(); if (S.me.id !== uid) return false;
    const got = take(rows); domainsAt = Date.now(); R.logosChecked(domainsAt); return got;
  }
  let changed = false;
  if (Date.now() - domainsAt > DAY) {
    const index = await R.D.domainIndex(); if (S.me.id !== uid) return false;
    const names = new Set(index.map((d) => d.domain)), gone = Object.keys(S.domains).filter((d) => !names.has(d));
    gone.forEach((d) => delete S.domains[d]); if (gone.length) R.forgetLogos(gone);
    const same = (d) => S.domains[d.domain] && (S.domains[d.domain].logo_key || null) === (d.logo_key || null);
    changed = take(index.filter((d) => same(d) && ['official', 'dmarc', 'logo_source'].some((k) => S.domains[d.domain][k] !== d[k])).map((d) => ({ ...S.domains[d.domain], ...d }))) || gone.length > 0;
    const want = index.filter((d) => !same(d)).map((d) => d.domain);
    for (let i = 0; i < want.length; i += 100) changed = take(await R.D.domains(want.slice(i, i + 100))) || changed;
    if (S.me.id !== uid) return false;
    domainsAt = Date.now(); R.logosChecked(domainsAt);
  }
  const fresh = newSenders();
  if (fresh.length) {
    // The server looks a new sender up within a couple of minutes: asked again twice within half a minute, then after 1, 2, 4… minutes, then left to the daily check.
    for (const d of fresh) { const n = ((ASKED.get(d) || {}).n || 0) + 1; ASKED.set(d, { n, next: Date.now() + (n < 3 ? 12_000 : 55_000 * 2 ** (n - 3)) }); if (n < 3) setTimeout(refreshDomains, 13_000); }
    changed = take(await R.D.domains(fresh)) || changed;
  }
  return changed;
}
// True when something new arrived and the list should be drawn again.
function loadDomains() {
  if (!R.P4 || !S.me.id) return Promise.resolve(false);
  return domainsBusy || (domainsBusy = readDomains().catch(() => false).finally(() => { domainsBusy = null; }));
}
const refreshDomains = () => loadDomains().then((changed) => { if (changed && S.loaded && R.route.name === 'mail') paint(true); senderSettled(); });
// The open conversation was drawn before its sender had been checked: drawn again once the answer is in.
function senderSettled() {
  const o = MAIL.open; if (!o || !o.msgs || !o.checking || o.msgs.some(R.checkingSender)) return;
  const box = $('#content .mx-read'); if (box) box._rd = ''; paintReader();
}
// A setting an assistant changed (with your permission) is applied here once. A theme it picked counts like one you
// picked: Daylight and Shelf follow.
function applyAiChange(prefs) {
  const c = prefs && prefs.aiChange;
  if (!c || !c.at || !Array.isArray(c.keys)) return;
  try { if (localStorage.getItem('letter.aiChange') === c.at) return; localStorage.setItem('letter.aiChange', c.at); } catch (e) { return; }
  const next = { ...S.cfg };
  for (const k of c.keys) if (k in prefs) next[k] = prefs[k];
  const theme = c.keys.includes('theme') && ['system', 'light', 'dark'].includes(next.theme) ? next.theme : null;
  next.theme = S.cfg.theme; S.cfg = next; R.saveLocal(); R.applyTheme(); if (theme) R.pickLook({ theme }); if (R.applyDensity) R.applyDensity();
  if (R.redrawSettings) R.redrawSettings();
  if (S.loaded && R.paintMail && R.route.name === 'mail') R.paintMail();
}
// Each answer about what changed also says how the accounts, folders, drafts, orders and settings stand.
let tookPrefs = false;
R.store.took = (x) => {
  S.accounts = x.accounts; if (!x.saved) S.acctAt = Date.now();
  holdNew();
  if (JSON.stringify(S.labels) !== JSON.stringify(x.labels)) { S.labels = x.labels; if (R.tintLabels) R.tintLabels(); }
  draftIds = x.drafts;
  if (x.senders && (x.full || !S.senders)) S.senders = x.senders;
  if (x.dismissals && (x.full || !S.dismissed)) { S.dismissed = x.dismissals; R.paintBanners && R.paintBanners(); }
  if (x.prefs && !x.saved) { if (!tookPrefs) { S.cfg = { ...R.DEF, ...S.cfg, ...x.prefs, theme: S.cfg.theme, accent: S.cfg.accent }; R.saveLocal(); } tookPrefs = true; applyAiChange(x.prefs); }
  R.setOrders(x.orders || []);
};
async function loadAll() {
  const held = Object.keys(S.domains || {}).length > 0;
  tookPrefs = false;
  if (R.demo) {
    const [accounts, labels] = await Promise.all([R.D.accounts(), R.D.labels()]);
    S.accounts = accounts; S.labels = labels; S.acctAt = Date.now(); holdNew(); R.D.senders().then((x) => { S.senders = x; }); R.D.dismissals().then((x) => { S.dismissed = x; R.paintBanners && R.paintBanners(); }); R.D.orders().then(R.setOrders);
    if (R.tintLabels) R.tintLabels();
  } else await R.pull(true);
  S.stale = false;
  // Logos already kept here are on screen; only a first visit waits for them.
  await Promise.all([countNow(), held ? null : loadDomains()]);
  S.loaded = true;
  if (held) refreshDomains();
  knownPeople(); letterDrafts().catch(() => {});   // so Drafts opens at once
  R.mailApi('config').then((c) => { S.config = c; }).catch(() => {});
  if (R.store.on) R.store.fill().then((n) => { if (n) { countNow().then(R.renderSide); knownPeople(); if (R.route.name === 'mail') showList(); } }).catch(() => {});
  setTimeout(() => { if (S.me.id && !S.contacts && R.loadContacts) R.loadContacts(true).catch(() => {}); }, 1500);
}
R.loadAll = loadAll;
const knownPeople = () => R.D.recentPeople().then((rows) => { S.wroteTo = new Set(rows.filter((m) => m.folder === 'sent').flatMap((m) => (m.to_addrs || []).map((a) => String(a.email || '').toLowerCase()))); R.paintBanners && R.paintBanners(); }).catch(() => {});
// The mail this browser already has goes on screen at once; what changed since replaces it as it arrives.
R.restoreMail = async (uid) => {
  try { localStorage.removeItem('letter.snapshot'); } catch (e) {}
  const x = await R.store.open(uid); if (!x || S.me.id !== uid) return false;
  R.store.took({ ...x, saved: true }); S.loaded = true; S.stale = true;
  await countNow(); knownPeople(); return S.me.id === uid;
};
R.reloadAccounts = async () => { await R.pull(); if (R.demo) { S.accounts = await R.D.accounts(); S.labels = await R.D.labels(); if (R.tintLabels) R.tintLabels(); } S.acctAt = Date.now(); refreshDomains(); await countNow(); R.renderSide(); };

// ---------- View state ----------
const MAIL = (R.MAIL = { folder: 'inbox', account: null, label: null, q: '', filter: 'all', cat: 'primary', open: null, list: [], threads: [], loading: false, have: false, sel: 0, err: '', limit: 100, hidden: 0 });
const CACHE = new Map(), PAGE = 40;
const viewKeyOf = (v) => [v.folder, v.account || '', v.label || '', v.q || ''].join('|');
// Put what is already known about this view on screen. Only a view never read before shows the placeholder rows.
function showCached() {
  let c = R.store.on ? rowsNow(MAIL) : CACHE.get(viewKeyOf(MAIL));
  if (c && MAIL.label && !MAIL.q) c = c.filter(keepsIn);
  if (!c && !R.store.on && MAIL.account && !MAIL.q) { const all = CACHE.get(viewKeyOf({ ...MAIL, account: null })); if (all) c = all.filter((m) => m.account_id === MAIL.account); }
  if (!c && !R.store.on && MAIL.label && !MAIL.q) {
    const l = S.labels.find((y) => y.id === MAIL.label), held = new Map();
    if (l) { const pids = new Set(S.labels.filter((y) => y.name.toLowerCase() === l.name.toLowerCase()).map((y) => y.provider_id)); for (const rows of CACHE.values()) for (const m of rows) if ((m.labels || []).some((x) => pids.has(x)) && m.folder !== 'trash' && m.folder !== 'spam' && (!MAIL.account || m.account_id === MAIL.account)) held.set(m.id, m); }
    if (held.size) c = [...held.values()].sort((x, y) => (x.received_at < y.received_at ? 1 : -1));
  }
  MAIL.have = !!c; MAIL.list = c ? sift(settled(c)) : []; MAIL.threads = threadsOf(MAIL.list); MAIL.loading = !c; MAIL.err = ''; MAIL.limit = PAGE; MAIL.hidden = 0;
}
function urlFor(v, openId) {
  const p = new URLSearchParams(); if (v.account) p.set('a', v.account); if (v.label) p.set('l', v.label); if (v.q) p.set('q', v.q);
  const path = (v.folder === 'inbox' ? '' : v.folder) + (openId ? (v.folder === 'inbox' ? 'inbox/' : '/') + openId : '');
  return path + (p.toString() ? '?' + p : '');
}
R.showMail = (v) => { if (release() || HELD.size) countNow().then(R.renderSide); Object.assign(MAIL, v); MAIL.open = null; MAIL.sel = 0; sumCounts(); R.go(urlFor(MAIL)); };
R.search = (text) => {
  const t = String(text || '').trim();
  if (t === MAIL.q) return;
  MAIL.q = t; MAIL.open = null; MAIL.sel = 0; SEL.clear(); MAIL.viewKey = viewKeyOf(MAIL); R.title = title(); showCached(); R.renderSide();
  history.replaceState(null, '', BASE + urlFor(MAIL));
  if (R.route.name !== 'mail') return R.go(urlFor(MAIL));
  paint(true); showList();
};

// ---------- Threads ----------
function groupRows(rows) {
  const map = new Map();
  for (const m of rows) {
    const k = m.account_id + '|' + m.thread_key;
    let t = map.get(k);
    if (!t) { t = { key: k, account_id: m.account_id, thread_key: m.thread_key, last: m, ids: [], labels: [], at: '', unread: false, starred: false, att: false, invite: false, n: 0, people: [] }; map.set(k, t); }
    t.ids.push(m.id); t.n++; (t.folders = t.folders || []).push(m.folder);
    const at = wokeAt(m); if (at > (t.at || '')) t.at = at;
    for (const l of m.labels || []) if (!t.labels.includes(l)) t.labels.push(l);
    if (m.subject && !t.subject) t.subject = m.subject; if (m.category && !t.category) t.category = m.category; if (!t.human && (m.category === 'promotions' || m.category === 'social') && byHand(m)) t.human = true; if (m.risk && !t.risk) t.risk = m.risk; if (m.list_unsub && !t.unsub) t.unsub = m.list_unsub;
    if (!m.is_read && m.folder !== 'sent' && m.folder !== 'drafts') t.unread = true; if (m.is_starred) t.starred = true; if (m.has_attachments) t.att = true; if (m.is_invite) t.invite = true;
    const who = m.folder === 'sent' ? 'me' : (m.from_name || m.from_email);
    if (who && !t.people.includes(who)) t.people.push(who);
  }
  return groupAlerts([...map.values()]);
}
function threadsOf(rows) {
  if (R.gone && R.gone.size && MAIL.folder !== 'trash' && MAIL.folder !== 'sent') rows = rows.filter((m) => !R.gone.has(String(m.from_email || '').toLowerCase()));
  let list = groupRows(rows);
  // Mail back from snooze goes to the top of the Inbox, like Gmail
  if (!MAIL.q && MAIL.folder === 'inbox') list.sort((x, y) => (x.at < y.at ? 1 : x.at > y.at ? -1 : 0));
  if (MAIL.filter === 'unread') list = list.filter((t) => t.unread);
  if (MAIL.filter === 'starred') list = list.filter((t) => t.starred);
  if (MAIL.filter === 'attachments') list = list.filter((t) => t.att);
  if (tabsOn()) { MAIL.catCounts = {}; for (const t of list) if (t.unread) MAIL.catCounts[catOf(t)] = (MAIL.catCounts[catOf(t)] || 0) + 1; list = list.filter((t) => catOf(t) === MAIL.cat); }
  return list;
}

// The same automated alert sent again and again shows once, with a count. Opening it shows every copy.
const AUTOMATED = /^(no[-_.]?reply|do[-_.]?not[-_.]?reply|auto[-_.]?reply|notifications?|alerts?|security[\w-]*|renewals?|receipts?)([-_.+@]|$)/i;
function groupAlerts(list) {
  const seen = new Map(), out = [];
  for (const t of list) {
    const m = t.last, subj = String(m.subject || '').trim().toLowerCase();
    const sent = MAIL.folder === 'sent' && !MAIL.q && m.folder === 'sent';
    const k = !subj || m._draft ? null : sent ? t.account_id + '|to|' + (m.to_addrs || []).map((a) => a.email).sort().join(',') + '|' + subj
      : m.folder !== 'sent' && AUTOMATED.test(m.from_email || '') ? t.account_id + '|' + m.from_email + '|' + subj : null;
    const first = k && seen.get(k);
    if (!first) { if (k) seen.set(k, t); t.keys = [t.thread_key]; out.push(t); continue; }
    first.keys.push(t.thread_key); first.ids.push(...t.ids); first.n += t.n; first.folders.push(...t.folders);
    first.unread = first.unread || t.unread; first.starred = first.starred || t.starred;
    for (const l of t.labels) if (!first.labels.includes(l)) first.labels.push(l);
  }
  return out;
}

// A conversation with something still in the Inbox is in the Inbox, even when the latest message is one you sent.
const folderOf = (list) => ['inbox', 'archive', 'spam', 'trash', 'drafts', 'sent'].find((f) => list.includes(f)) || 'inbox';
const viewFolder = (list) => (!MAIL.q && !MAIL.label && list.includes(MAIL.folder) ? MAIL.folder : folderOf(list));
// Primary / Updates / Promotions (Settings → Inbox → Group by category). Social counts as Updates.
const tabsOn = () => !!R.P3 && S.cfg.categories !== false && !MAIL.q && MAIL.folder === 'inbox' && !MAIL.label;
const catOf = (t) => { const c = t.category || 'primary'; return c !== 'social' && c !== 'promotions' ? c : t.human ? 'primary' : 'promotions'; };
// Mail a person wrote by hand: no mailing list behind it, not a machine's address, and from someone you have written to, a
// personal address, or a work address that carries their own name. Your own "Move to Promotions" still wins.
function byHand(m) {
  const e = String(m.from_email || '').toLowerCase(), p = platformOf(e);
  if (!e || m.folder === 'sent' || m.folder === 'drafts' || m.list_unsub || (m.auth && m.auth.bulk) || (S.cfg.categoryBySender || {})[e]) return false;
  if (AUTOMATED.test(e) || AUTO_LOCAL.test(e.split('@')[0])) return false;
  return !!(S.wroteTo && S.wroteTo.has(e)) || (!!p && (p[1] === '' || (p[1] === 'iCloud' && !/_at_/.test(e) && !/privaterelay/.test(e)))) || isPerson(e, m.from_name, m);
}
R.tabsOn = tabsOn;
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
// A time ahead, said the way it falls on the calendar: "Today, 4:00 PM", "Tomorrow, 1:00 AM", "Mon, Dec 28, 8:00 AM".
function dayTime(t) {
  const d = new Date(t), day = (x) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const n = Math.round((day(d) - day(new Date())) / 864e5);
  return `${n === 0 ? 'Today' : n === 1 ? 'Tomorrow' : d.toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' })}, ${R.fmtTime(d.toISOString())}`;
}
R.dayTime = dayTime;
// The times offered for "later": labelled for the day they actually fall on, even late at night.
R.laterTimes = () => {
  const at = (days, h) => { const x = new Date(); x.setDate(x.getDate() + days); x.setHours(h, 0, 0, 0); return x; };
  const soon = new Date(Date.now() + 3 * 3600e3); soon.setMinutes(Math.ceil(soon.getMinutes() / 15) * 15, 0, 0);
  const mon = at(1, 8); while (mon.getDay() !== 1) mon.setDate(mon.getDate() + 1);
  // Not offered when it would land in the middle of the night.
  const out = soon.getHours() >= 7 && soon.getHours() < 22 ? [['In 3 hours', soon]] : [];
  if (new Date().getHours() < 6) out.push(['This morning', at(0, 8)]);
  out.push(['Tomorrow morning', at(1, 8)], ['Tomorrow afternoon', at(1, 13)]);
  if (mon.getTime() !== at(1, 8).getTime()) out.push(['Monday morning', mon]);
  return out;
};
// ---------- Rendering ----------
const paneOn = () => S.cfg.readingPane !== 'off';
// The folder on screen. One folder can live in several accounts, so it is its name that counts.
const folderName = () => (MAIL.label ? (S.labels.find((l) => l.id === MAIL.label) || {}).name || '' : '');
const leafOf = (n) => String(n || '').split('/').pop();
const pidsOf = (name) => new Set(S.labels.filter((l) => l.kind === 'user' && l.name.toLowerCase() === String(name).toLowerCase()).map((l) => l.provider_id));
const pathOf = (n) => String(n || '').split('/').join(' / ');
R.folderName = folderName;
const searchPh = () => (MAIL.label ? `Search in ${title0()}` : 'Search mail');
const title0 = () => leafOf(folderName()) || 'Folder';
function title() { return MAIL.q ? 'Search' : MAIL.label ? leafOf(folderName()) || 'Folder' : FOLDER_NAME[MAIL.folder] || 'Inbox'; }
// Under the title: what this list holds and when it was checked. "Complete" is said only when every account answered.
const inScope = () => S.accounts.filter((a) => !MAIL.account || a.id === MAIL.account);
function scopeSub() {
  const list = inScope(); if (!list.length) return '';
  if (MAIL.q) return MAIL.loading && !MAIL.threads.length ? 'Searching…' : `${MAIL.threads.length}${MAIL.cut ? '+' : ''} result${MAIL.threads.length === 1 ? '' : 's'}`;
  const name = tabsOn() ? scopeName() : title(), good = list.filter((a) => a.status === 'active' && !behind(a) && a.last_sync_ok_at);
  const at = (good.length ? good : list).map((a) => a.last_sync_ok_at).filter(Boolean).sort()[0], t = at ? clock(at) : '';
  if (navigator.onLine === false) return t ? `Offline · checked ${t}` : 'Offline';
  const coming = list.filter(loadingIn), out = list.filter((a) => a.status === 'reauth' || behind(a) || (!a.last_sync_ok_at && a.last_error));
  if (coming.length) return coming.length === list.length ? 'First sync running…' : `${name} so far · ${list.length - coming.length} of ${list.length} accounts checked`;
  if (S.stale || S.syncing) return t ? `Checking · ${out.length ? 'last checked' : 'complete at'} ${t}` : 'Checking…';
  if (out.length === list.length) return t ? `Last checked ${t}` : 'Not checked yet';
  if (out.length) return `${name} without ${out.length === 1 ? shortAcct(out[0]) : out.length + ' accounts'} · checked ${t}`;
  if (!R.store.filled()) return `${name} so far · still loading`;
  if (MAIL.folder === 'spam' && !MAIL.label) return MAIL.threads.length ? `${MAIL.threads.length} conversation${MAIL.threads.length === 1 ? '' : 's'} · checked ${t}` : `Checked ${t}`;
  return R.store.more(MAIL) ? `Checked ${t}` : `${name} complete · checked ${t}`;
}
const busyNow = () => !!(S.syncing || S.stale || inScope().some(loadingIn));
function paintSync() {
  const h = R.route.name === 'mail' && $('#toolbar .tb-title'); if (!h) return;
  setHtml(h, `${esc(title())}${scopeSub() ? `<small>${esc(scopeSub())}</small>` : ''}`);
  const b = $('#content .tb-sync'); if (b) b.classList.toggle('spinning', busyNow());
  const idle = !MAIL.open && $('#content .rd-idle ul'); if (idle) setHtml(idle, idleAccounts());
}
// Writes only what changed, so a background refresh never redraws (or flickers) what is already right.
function setHtml(el, html) { if (el._h !== html || (html && !el.firstChild)) { el._h = html; el.innerHTML = html; } }
const folderTools = () => (MAIL.label ? `<button class="icon-btn" data-x="folder-menu" data-n="${esc(folderName())}" aria-haspopup="menu" aria-label="Folder options" data-tip="Folder options">${ic('more', 'sm')}</button>` : '');
function toolbar() { R.renderToolbar(title(), folderTools(), { q: MAIL.q, sub: scopeSub(), popup: true, ph: searchPh(), hintOnFocus: !MAIL.label }); }
// The one row above the list: select all, the categories, then which accounts and check for mail.
const scopeName = () => (tabsOn() ? MAIL.cat[0].toUpperCase() + MAIL.cat.slice(1) : MAIL.q ? 'results' : title());
function toolsHtml() {
  const cur = acctOf(MAIL.account);
  const scope = S.accounts.length > 1 ? `<button class="scope ${cur ? 'one' : ''}" data-m="acct-menu" aria-haspopup="menu" title="${esc(cur ? 'Showing ' + cur.email : 'All accounts')}" aria-label="${esc(cur ? 'Showing ' + cur.email : 'All accounts')}">${cur ? R.provLogo(cur) + `<span class="scope-t">${esc(cur.email.split('@')[0])}</span>` : `<span class="stack">${[...new Map(S.accounts.map((a) => [R.provKey(a), a])).values()].slice(0, 3).map((a) => R.provLogo(a)).join('')}</span><span class="scope-t">All accounts</span>`}${ic('chevD', 'xs')}</button>` : '';
  const shown = MAIL.threads.slice(0, MAIL.limit), all = shown.length && shown.every((t) => SEL.has(t.key));
  const label = SEL.size && all ? 'Clear selection' : 'Select all in ' + scopeName();
  const box = `<button class="chk mx-all ${SEL.size ? 'on' : ''}" data-m="pick-all" role="checkbox" aria-checked="${all ? 'true' : SEL.size ? 'mixed' : 'false'}" aria-label="${esc(label)}" data-tip="${esc(label)}" ${shown.length ? '' : 'disabled'}>${all ? ic('check', 'xs') : SEL.size ? ic('minus', 'xs') : ''}</button>`;
  return `${box}${tabsHtml()}<span class="sp"></span>${MAIL.folder === 'spam' && !MAIL.q && !MAIL.label && MAIL.threads.length ? '<button class="btn sm ghost" data-m="empty-spam">Empty Spam</button>' : ''}${scope}<button class="icon-btn tb-sync ${busyNow() ? 'spinning' : ''}" data-m="sync" aria-label="Check for new mail" data-tip="Check for new mail">${ic('refresh', 'sm')}</button>`;
}
function paintTools(hide) {
  const tb = $('#toolbar'); if (!tb || !tb.querySelector('#tb-q')) return toolbar();
  paintSync();
  const qi = tb.querySelector('#tb-q');
  setHtml(tb.querySelector('.tb-right'), folderTools());
  if (qi !== document.activeElement) { qi.placeholder = searchPh(); qi.setAttribute('aria-label', searchPh()); }
  if (qi !== document.activeElement && qi.value !== (MAIL.q || '')) {
    qi.value = MAIL.q || '';
    const x = tb.querySelector('[data-search-x]'), kb = tb.querySelector('.tb-search kbd'); if (x) x.hidden = !qi.value; if (kb) kb.hidden = !!qi.value;
  }
  const t = $('#content .mx-head'); if (t) { setHtml(t, toolsHtml()); t.hidden = !!hide; }
}
const SEL = (MAIL.picked = new Set());
let lastPick = null;
function bulkHtml() {
  const n = SEL.size, shown = MAIL.threads.slice(0, MAIL.limit), all = shown.length && shown.every((t) => SEL.has(t.key));
  const moreToPick = all && (MAIL.threads.length > n || moreOnServer());
  const ts = MAIL.threads.filter((t) => SEL.has(t.key)), anyUnread = ts.some((t) => t.unread), allStar = ts.length && ts.every((t) => t.starred);
  const inArch = !MAIL.q && (MAIL.folder === 'archive' || (!!MAIL.label && ts.every((t) => !(t.folders || []).includes('inbox')))), gone = (MAIL.folder === 'trash' || MAIL.folder === 'spam') && !MAIL.q;
  const b = (m, icn, l) => `<button class="icon-btn sm" data-m="${m}" data-tip="${l}" data-tip-up aria-label="${l}" title="">${ic(icn, 'sm')}</button>`;
  const sent = MAIL.folder === 'sent' && !MAIL.q && !MAIL.label;
  if (ts.length && ts.every((t) => t.last._draft)) return `<div class="mx-bulk" role="toolbar" aria-label="Selected drafts"><span class="n">${n} selected</span>
    ${gone ? b('bulk-inbox', 'draft', 'Move back to Drafts') + b('bulk-forever', 'x', 'Delete forever') : b('bulk-' + (inArch ? 'inbox' : 'archive'), inArch ? 'draft' : 'archive', inArch ? 'Move back to Drafts' : 'Archive') + b('bulk-trash', 'trash', 'Move to Trash')}
    <span class="sp"></span><button class="btn sm ghost" data-m="pick-none">Clear</button></div>`;
  return `<div class="mx-bulk" role="toolbar" aria-label="Selected conversations"><span class="n">${n} selected</span>${moreToPick ? `<button class="link" data-m="pick-every">Select all${MAIL.threads.length > n && !moreOnServer() ? ' ' + MAIL.threads.length : ' matching'}</button>` : ''}
    ${gone ? (MAIL.folder === 'spam' ? b('bulk-notspam', 'shieldOk', 'Not spam') : b('bulk-inbox', 'inbox', 'Restore to Inbox')) + b('bulk-forever', 'x', 'Delete forever') : (sent ? '' : b('bulk-' + (inArch ? 'inbox' : 'archive'), inArch ? 'inbox' : 'archive', inArch ? 'Move to Inbox' : 'Archive')) + b('bulk-trash', 'trash', 'Move to Trash')}${b('bulk-read', anyUnread ? 'mailOpen' : 'unread', anyUnread ? 'Mark as read' : 'Mark as unread')}${gone ? '' : b('bulk-star', 'star', allStar ? 'Unstar' : 'Star') + (sent ? '' : b('bulk-snooze', 'snooze', 'Snooze')) + b('bulk-move', 'moveTo', 'Move to') + b('bulk-more', 'more', 'More')}
    <span class="sp"></span><button class="btn sm ghost" data-m="pick-none">Clear</button></div>`;
}
// The first day Letter has mail from: each account's first sync copied the 60 days before it was connected.
function sinceDate() {
  const t = S.accounts.filter((a) => !MAIL.account || a.id === MAIL.account).map((a) => Date.parse(a.created_at)).filter(Boolean);
  const d = t.length ? new Date(Math.min(...t) - 60 * 864e5) : null;
  return d ? d.toLocaleDateString([], { month: 'short', day: 'numeric', ...(d.getFullYear() === new Date().getFullYear() ? {} : { year: 'numeric' }) }) : '';
}
function searchNote() {
  if (!MAIL.q) return '';
  const pq = parseQuery(MAIL.q), where = searchFolder(pq);
  const scope = MAIL.label ? `the folder ${pathOf(folderName())}` : where === 'any' ? 'every folder' : where === 'all' ? 'every folder but Trash and Spam' : (FOLDER_NAME[where] || where);
  const st = MAIL.remote && MAIL.remote.q === MAIL.q ? MAIL.remote : null;
  const since = sinceDate(), names = provList();
  const range = st && st.busy ? `Looking for older mail in ${names}…` : st ? `Searched everything in Letter, and older mail in ${names} (up to 50 matches per account).` : `Searched mail from ${since || 'the last 60 days'} to today, in ${scope}. Anything older is still in ${names}.`;
  const btn = st ? (st.busy ? `<span class="spin sm"></span>` : `<span class="muted">${st.found ? `Found ${st.found} older` : 'No older matches'}${st.errs ? ` · ${st.errs} account${st.errs === 1 ? '' : 's'} didn’t answer` : ''}</span>`)
    : `<button class="link" data-m="search-remote">Search older mail</button>`;
  const wider = MAIL.label ? ' <button class="link" data-m="search-all">Search all mail</button>' : '';
  const hidden = MAIL.hidden && !MAIL.label ? ` <button class="link" data-m="search-anywhere">${MAIL.hidden} more in Trash and Spam</button>` : '';
  return `<div class="sy srch" role="status"><span>${esc(range)}${pq.bad.length ? ` Ignored ${esc(pq.bad.join(' '))}.` : ''}${wider}${hidden}</span>${S.accounts.length ? btn : ''}</div>`;
}
function acctNote() {
  const a = acctOf(MAIL.account); if (!a || MAIL.q) return '';
  return `<div class="note" role="status"><span class="n-ic">${R.provLogo(a)}</span><span class="t">Showing ${esc(a.email)} only. Counts and folders are for this account.</span><button class="link" data-m="chip-acct" data-id="">Show all</button></div>`;
}
function trashNote() {
  if (MAIL.folder !== 'trash' || MAIL.q || MAIL.label || !MAIL.threads.length) return '';
  return `<div class="note" role="status"><span class="n-ic">${ic('trash', 'sm')}</span><span class="t">Deleted mail stays here until your provider clears it.</span><button class="btn sm danger" data-m="empty-trash">Empty Trash</button></div>`;
}
// Highlight what was searched for.
function hi(text) {
  const s = String(text || '');
  if (!MAIL.q) return esc(s);
  const pq = parseQuery(MAIL.q), words = [...searchTerms(pq.text).pos, ...pq.from, ...pq.subject].filter(Boolean);
  if (!words.length) return esc(s);
  const re = new RegExp(words.map((w) => wordRe(w, '').source).join('|'), 'giu');
  let out = '', at = 0, m;
  while ((m = re.exec(s)) && m[0]) { out += esc(s.slice(at, m.index)) + `<mark>${esc(m[0])}</mark>`; at = m.index + m[0].length; }
  return out + esc(s.slice(at));
}
// A match deep in the preview is brought into view.
function around(snip) {
  if (!MAIL.q) return snip;
  const w = searchTerms(parseQuery(MAIL.q).text).pos[0], found = w ? wordRe(w).exec(snip) : null, i = found ? found.index : -1;
  return i > 50 ? '…' + snip.slice(i - 30) : snip;
}
function provList() { const p = [...new Set(S.accounts.filter((a) => a.status !== 'reauth').map((a) => provName(a)))]; return (p.length > 2 ? `${p.slice(0, -1).join(', ')} and ${p[p.length - 1]}` : p.join(' and ')) || 'your accounts'; }
async function searchRemote() {
  const q0 = MAIL.q, mine = { q: q0, busy: true }; MAIL.remote = mine; paint(true);
  let timer;
  try {
    // Never an endless spinner: after 40 seconds it says so and offers to try again.
    const r = await Promise.race([R.mailApi('search_remote', { q: q0, ...(MAIL.account ? { account_id: MAIL.account } : {}) }), new Promise((_, no) => { timer = setTimeout(() => no(new Error('It took too long.')), 40_000); })]);
    if (MAIL.remote !== mine) return;
    MAIL.remote = { q: q0, busy: false, found: r.found || 0, errs: (r.results || []).filter((x) => x.error).length };
    paint(true);
    if (MAIL.q === q0) await fetchList();
  } catch (e) { if (MAIL.remote === mine) MAIL.remote = null; fail(e, 'Couldn’t search older mail', searchRemote); }
  finally { clearTimeout(timer); }
  if (MAIL.q === q0) paint(true);
}
// One line for each account that is still loading, has more to show, or didn't answer.
function syncNote() {
  if (MAIL.q) return '';
  const line = (a, text, act = '') => `<div class="sy" role="status">${R.provLogo(a)}<span>${text}</span>${act}</div>`, n = MAIL.threads.length;
  return inScope().map((a) => {
    const who = esc(shortAcct(a));
    if (loadingIn(a)) return n && !MAIL.account ? line(a, `<b>${who} is still loading.</b> ${n} conversation${n === 1 ? '' : 's'} so far, and more may appear.`) : '';
    const w = HELD.has(a.id) && holds() ? (MAIL.waiting || []).filter((t) => t.account_id === a.id).length : 0;
    if (w) return line(a, `<b>${w} more conversation${w === 1 ? '' : 's'} from ${who}.</b>`, '<button class="link" data-m="show-waiting">Show them</button>');
    if (behind(a) || (a.status === 'active' && !a.last_sync_ok_at && a.last_error)) return `<div class="sy" role="status" title="${esc(R.acctProblem(a) || a.last_error || '')}">${R.provLogo(a)}<span><b>${who} didn’t answer.</b> ${a.last_sync_ok_at ? `Its mail here is from ${esc(clock(a.last_sync_ok_at))}.` : 'None of its mail is here yet.'}</span><button class="link" data-m="sync-one" data-id="${a.id}">Try again</button></div>`;
    return '';
  }).join('');
}
// Accounts that need a new sign-in.
function banners() {
  const show = inScope().filter((a) => a.status === 'reauth');
  return show.map((a) => `<div class="note warn" role="status"><span class="n-ic">${ic('warn', 'sm')}</span><span class="t"><b>${esc(R.accFull(a))}</b> · ${esc(R.acctProblem(a))}</span><button class="btn sm primary" data-m="reconnect" data-id="${a.id}">Sign in again</button></div>`).join('');
}
// A company logo and checkmark appear only for mail that passed the sender check (DMARC). Without a message (contacts),
// the domain must have sent verified mail. The checkmark is only for the known companies' own domains.
// Addresses anyone can get from a service: a pass there names the service, not the writer.
const PLATFORM = [[/(^|\.)(icloud\.com|privaterelay\.appleid\.com)$/, 'iCloud'], [/(^|\.)txt\.voice\.google\.com$/, 'Google Voice'], [/(^|\.)shopifyemail\.com$/, 'Shopify'], [/(^|\.)(gmail|googlemail)\.com$/, ''], [/(^|\.)(outlook|hotmail|live|yahoo|aol|proton|me|mac)\.(com|net|[a-z]{2}|co\.[a-z]{2}|com\.[a-z]{2})$/, '']];
const platformOf = (email) => { const d = String(email || '').toLowerCase().split('@')[1] || ''; return PLATFORM.find(([re]) => re.test(d)) || null; };
const viaOf = (email) => { const p = platformOf(email); if (!p || !p[1]) return ''; return p[1] === 'iCloud' && !/_at_/.test(email) ? '' : p[1]; };
R.viaOf = viaOf;
// Mail from muse.ai (Muse's own addresses) wears its mascot and the check. A message that does not pass
// muse.ai's sender check (DMARC) gets neither, so a forged one does not look trusted.
const MUSE_RE = /@([a-z0-9-]+\.)*muse\.ai$/i;
// One known shop on a shared sending service: the service signs the mail and assigns the number in the address.
const SHOP_SENDERS = { 'store+79488909564@t.shopifyemail.com': 'shop-worldaquatics.com' };
// Names impostors borrow, and the domains that may use them. A mismatch gets no logo and no check.
const CLAIMS = [['paypal', 'paypal.com'], ['apple', 'apple.com icloud.com'], ['amazon', 'amazon.com amazon.co.uk'], ['microsoft outlook', 'microsoft.com outlook.com office.com'], ['microsoft', 'microsoft.com microsoftonline.com office.com microsoftadvertising.com'],
  ['google', 'google.com youtube.com googlemail.com'], ['netflix', 'netflix.com'], ['venmo', 'venmo.com'], ['usps', 'usps.com usps.gov'], ['fedex', 'fedex.com'], ['coinbase', 'coinbase.com'], ['docusign', 'docusign.com docusign.net'],
  ['playstation', 'playstation.com sony.com'], ['rockstar games', 'rockstargames.com'], ['claude', 'claude.com claude.ai anthropic.com'], ['anthropic', 'anthropic.com claude.com'], ['openai', 'openai.com chatgpt.com'],
  ['chatgpt', 'openai.com chatgpt.com'], ['github', 'github.com'], ['supabase', 'supabase.com supabase.io'], ['namecheap', 'namecheap.com'], ['doordash', 'doordash.com'], ['shutterfly', 'shutterfly.com'], ['world aquatics', 'worldaquatics.com shop-worldaquatics.com']]
  .map(([n, d]) => [new RegExp(`^(the )?${n}( inc\\.?| llc)?$|\\b${n} (support|security|team|billing|accounts?|service|help)\\b`, 'i'), d.split(' ')]);
const orgOf = (d) => { const p = d.split('.'); if (p.length > 3 && p[p.length - 1] === 'us' && p[p.length - 3] === 'k12') return p.slice(-4).join('.'); const n = p.length > 2 && /^(co|com|org|net|gov|ac|edu)$/.test(p[p.length - 2]) && p[p.length - 1].length === 2 ? 3 : 2; return p.slice(-n).join('.'); };
const AUTO_LOCAL = /^(no-?reply|do-?not-?reply|donotreply|info|hello|hi|team|news|newsletter|support|help|notifications?|alerts?|updates?|marketing|billing|accounts?|service|mail|email|admin)\b/i;
// A colleague or teacher writing by hand from a work address: a person, so their initial and no check.
function isPerson(email, name, msg) {
  if (msg && (!msg.auth || msg.auth.bulk)) return false;
  const [local, domain] = email.split('@'), words = String(name || '').trim().split(/\s+/);
  if (words.length < 2 || words.length > 3 || AUTO_LOCAL.test(local) || !words.every((w) => /^\p{Lu}[\p{L}'’.-]*$/u.test(w))) return false;
  const first = words[0].toLowerCase(), last = words[words.length - 1].toLowerCase().replace(/[^a-z]/g, '');
  return !orgOf(domain).includes(first) && (local.includes(first) || (last.length > 2 && local.includes(last)));
}
function brandOf(email, msg, name) {
  const addr = String(email || '').toLowerCase(), domain = addr.split('@')[1] || '';
  const passed = !msg || !!(msg.auth && msg.auth.dmarc === 'pass');
  if (MUSE_RE.test(addr)) return passed ? { logo: 'assets/muse-circle.png', verified: true, official: true, domain: 'muse.ai' } : null;
  const shop = SHOP_SENDERS[addr];
  if (!shop && platformOf(addr)) return null;
  const rows = S.domains || {};
  let d = rows[shop || domain];
  if (!d || !passed) return null;
  const org = orgOf(d.domain), who = String(name || (msg && msg.from_name) || '');
  if (!shop && CLAIMS.some(([re, ok]) => re.test(who) && !ok.includes(org))) return null;
  if (!shop && isPerson(addr, who, msg)) return null;
  // A sending subdomain with no icon of its own wears its company's.
  const art = d.logo ? d : (rows[org] && rows[org].logo ? rows[org] : d);
  // The check: a company Letter knows, or one that publishes a logo for its mail (BIMI), or one that tells providers to
  // refuse forgeries and has its own logo. Mail already flagged as suspicious is trusted only for known companies.
  const strict = d.dmarc === 'reject' || d.dmarc === 'quarantine';
  // Mail sent through a shared service never carries the check: the service signed it, not the writer.
  const verified = !shop && (!!d.official || (!(msg && (msg.risk || msg.folder === 'spam')) && (art.logo_source === 'bimi' || (strict && !!art.logo))));
  // PlayStation's mark as Joey supplied it, cropped for the circle.
  if (org === 'anthropic.com') return { logo: 'assets/claude-avatar.svg', bimi: true, verified, domain: d.domain };
  if (org === 'playstation.com') return { logo: 'assets/playstation.png', bimi: true, verified, domain: d.domain };
  return { logo: art.logo || '', bimi: art.logo_source === 'bimi', verified, official: !!d.official, domain: d.domain };
}
R.brandOf = brandOf;
// Without a logo: up to two initials of the sender's name, else of the company or address. Never a question mark.
const SMALL = /^(the|of|and|for|a|an|at|de|la|van|von)$/i;
function initialsFor(name, email) {
  const local = String(email || '').split('@')[0];
  const from = (s) => { const w = String(s || '').replace(/\s*[(<[].*$/, '').replace(/\s+(via|at)\s+.*$/i, '').split(/[\s/|·,_-]+/).map((x) => x.replace(/[^\p{L}\p{N}]/gu, '')).filter(Boolean), big = w.filter((x) => !SMALL.test(x)); return (big.length ? big : w).filter((x, i, l) => x.length > 1 || i === 0 || l.length < 3).slice(0, 2).map((x) => [...x][0]).join('').toUpperCase(); };
  return from(/@/.test(name || '') ? '' : name) || from(companyOf(email)) || from(local.replace(/[.+]+/g, ' ')) || from(S.me.name) || 'L';
}
R.initialsFor = initialsFor;
function personAv(name, email, cls = 's36', msg) {
  const b = brandOf(email, msg, name), letter = initialsFor(name, email);
  if (b && b.logo) {
    const fitted = b.domain === 'muse.ai' || !/^data:/.test(b.logo) ? { src: R.markSrc(b.logo), ready: true } : R.logoImg(b.logo);
    if (!fitted.none) return `<span class="av ${cls} pav logo${fitted.ready ? ' full' : ''}${b.domain === 'muse.ai' ? ' muse' : ''}" data-l="${esc(letter)}"${b.bimi ? ' data-bimi="1"' : ''} aria-hidden="true"><img src="${esc(fitted.src)}" alt=""></span>`;
  }
  return `<span class="av ${cls} pav" aria-hidden="true">${esc(letter)}</span>`;
}
R.personAv = personAv;
// The same face for a system notification, as a picture: the sender's logo, else their initials.
R.noticeIcon = (m) => {
  const b = brandOf(m.from_email, m, m.from_name);
  if (b && b.logo) return /^data:/.test(b.logo) ? b.logo : R.markSrc(b.logo);
  const c = document.createElement('canvas'); c.width = c.height = 96;
  const g = c.getContext('2d'); g.fillStyle = '#e4e1da'; g.beginPath(); g.arc(48, 48, 48, 0, 7); g.fill();
  g.fillStyle = '#4a4742'; g.font = '550 38px system-ui, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(initialsFor(m.from_name, m.from_email), 48, 51);
  return c.toDataURL();
};
const tickFor = (m) => { const b = m && m.folder !== 'sent' && brandOf(m.from_email, m); return b && b.verified ? `<span class="vtick" title="Verified sender: ${esc(b.domain)}" aria-label="Verified sender">${ic('check', 'xs')}</span>` : ''; };
// The name a person goes by: your own edit in Contacts, else the name their provider sends.
// "Support" or "Billing" alone says nothing: the company goes in front.
const GENERIC = /^((customer|member) )?(support|help|help ?desk|billing|team|info|notifications?|alerts?|accounts?|security|service|care|no-?reply|hello)( team)?$/i;
const COMPANY = { openai: 'OpenAI', paypal: 'PayPal', github: 'GitHub', youtube: 'YouTube', doordash: 'DoorDash', linkedin: 'LinkedIn', tiktok: 'TikTok', playstation: 'PlayStation', usps: 'USPS', fedex: 'FedEx', posthog: 'PostHog', revenuecat: 'RevenueCat' };
function companyOf(email) {
  const addr = String(email || '').toLowerCase(), d = addr.split('@')[1] || '';
  if (!d || platformOf(addr)) return '';
  const n = orgOf(d).split('.')[0];
  return COMPANY[n] || n.charAt(0).toUpperCase() + n.slice(1);
}
R.nameFor = (email, fallback) => {
  const c = S.contactMap && S.contactMap[String(email || '').toLowerCase()];
  if (c && c.custom_name) return c.custom_name;
  const n = (c && c.name) || fallback || '';
  if (!GENERIC.test(n.trim())) return n;
  const co = companyOf(email);
  return co ? `${co} ${n.trim()}` : n;
};
// A sender's name, else their address. '' only when the row carries neither yet (drawn as a bar, and noted).
const senderName = (m) => R.nameFor(m.from_email, m.from_name) || m.from_email || (m.folder === 'drafts' ? 'Me' : '');
const noted = new Set();
function noteMissing(key, what) {
  if (noted.has(key + what)) return; noted.add(key + what);
  console.warn('Letter: conversation without a ' + what, key);
  try { localStorage.setItem('letter.missing', JSON.stringify([...JSON.parse(localStorage.getItem('letter.missing') || '[]'), { key, what, at: new Date().toISOString() }].slice(-50))); } catch (e) {}
}
const fromLabel = (m) => m.folder === 'sent' || m.folder === 'drafts' || m._draft ? 'To ' + ((m.to_addrs || []).map((a) => R.nameFor(a.email, a.name) || a.email).join(', ') || '(no recipients)') : senderName(m);
const peopleLabel = (t) => {
  if (MAIL.folder === 'sent' || MAIL.folder === 'drafts' || t.last._draft) return fromLabel(t.last);
  const p = t.people.map((x) => x === 'me' ? 'Me' : String(x).split(/[\s@]/)[0] || x);
  return p.length > 2 ? `${p[0]}, ${p[1]} +${p.length - 2}` : p.length === 2 ? p.join(', ') : fromLabel(t.last);
};
function rowHtml(t, i) {
  const m = t.last, a = acctOf(t.account_id) || { color: 'var(--ink3)', email: '' };
  const sel = !!(MAIL.open && MAIL.open.key === t.key), picked = SEL.has(t.key);
  const snip = around(R.maskCode(cleanSnip(m, m.subject || ''), m));
  const sj = m._draft ? m.subject || '' : m.subject || t.subject;
  const plain = sj ? fixMoney(sj, m.snippet) : '', subj = sj ? R.maskCode(cleanSubj(plain), m) : sj === '' ? '(no subject)' : '';
  if (sj == null) noteMissing(t.key, 'subject');
  const k = esc(t.key);
  const labs = labelsOn(t).filter((l) => l.name.toLowerCase() !== folderName().toLowerCase()).slice(0, 2).map((l) => `<span class="chip">${ic('folder', 'xs')}${esc(leafOf(l.name))}</span>`).join('');
  const woke = MAIL.folder === 'inbox' && !MAIL.q && t.at && t.at !== m.received_at;
  const snz = m.snoozed_until && new Date(m.snoozed_until) > new Date() ? `<span class="chip snz">${ic('snooze', 'xs')}${esc(when(m.snoozed_until))}</span>` : '';
  const acc = a.email ? `<span class="r-prov" role="img" title="${esc(a.email)}" aria-label="${esc(a.email)}">${R.provLogo(a)}</span>` : '';
  const risk = t.risk && MAIL.folder !== 'spam' ? `<span class="chip risk">${ic('shieldX', 'xs')}Suspicious</span>` : '';
  const dr = m._draft;
  const drChips = dr ? `${MAIL.folder !== 'drafts' ? '<span class="chip">Draft</span>' : ''}${dr.source === 'muse' ? `<span class="chip muse">${R.aiMark(dr.source_name || 'Muse')}Drafted by ${esc(dr.source_name || 'Muse')}</span>` : ''}${dr.status === 'scheduled' ? `<span class="chip snz">${ic('clock', 'xs')}Scheduled ${esc(dayTime(dr.send_at))}</span>` : ''}${dr.status === 'failed' ? `<span class="chip risk">${ic('warn', 'xs')}Not sent</span>` : ''}${dr.status === 'sending' ? `<span class="chip">Sending…</span>` : ''}` : '';
  const l3 = `${drChips}${woke ? `<span class="chip back">${ic('snooze', 'xs')}Back</span>` : ''}${risk}${snz}${labs}`;
  const at = viewFolder(t.folders || [m.folder]);
  const rb = (act, icon, tip) => `<button class="icon-btn" data-m="${act}" data-k="${k}" data-tip="${tip}" aria-label="${tip}">${ic(icon, 'sm')}</button>`;
  const readBtn = rb('toggle-read', t.unread ? 'mailOpen' : 'unread', t.unread ? 'Mark as read' : 'Mark as unread');
  const acts = dr ? (MAIL.folder === 'trash' ? rb('inbox', 'draft', 'Move back to Drafts') + rb('forever', 'x', 'Delete forever')
      : MAIL.folder === 'archive' ? rb('inbox', 'draft', 'Move back to Drafts') + rb('trash', 'trash', 'Move to Trash')
      : rb('archive', 'archive', 'Archive') + rb('trash', 'trash', 'Move to Trash'))
    : at === 'trash' ? rb('inbox', 'inbox', 'Restore to Inbox') + rb('forever', 'x', 'Delete forever') + readBtn
    : at === 'spam' ? rb('not-spam-row', 'shieldOk', 'Not spam') + rb('forever', 'x', 'Delete forever') + readBtn
    : at === 'sent' ? rb('trash', 'trash', 'Move to Trash') + rb('move', 'moveTo', 'Move to')
    : (at === 'archive' ? rb('inbox', 'inbox', 'Move to Inbox') : rb('archive', 'archive', 'Archive')) + rb('trash', 'trash', 'Move to Trash') + readBtn + rb('move', 'moveTo', 'Move to');
  const own = !dr;
  const starBtn = own ? rb('star', 'star', t.starred ? 'Unstar' : 'Star') : '';
  const snzBtn = own && at !== 'trash' && at !== 'spam' && at !== 'sent' ? rb('snooze', 'snooze', 'Snooze') : '';
  const hov = `<span class="r-acts">${acts}${snzBtn}${starBtn}</span>`;
  const star = dr ? '' : `<button class="r-star ${t.starred ? 'on' : ''}" data-m="star" data-k="${k}" aria-pressed="${t.starred}" aria-label="${t.starred ? 'Unstar' : 'Star'}" title="${t.starred ? 'Unstar' : 'Star'}">${ic('star', 'xs' + (t.starred ? ' filled' : ''))}</button>`;
  const later = dr || at === 'trash' || at === 'spam' || at === 'sent' ? '' : `<button class="r-star r-snz ${m.snoozed_until && new Date(m.snoozed_until) > new Date() ? 'on' : ''}" data-m="snooze" data-k="${k}" aria-label="Snooze" title="Snooze">${ic('snooze', 'xs')}</button>`;
  const who = peopleLabel(t);
  const av = MAIL.folder === 'sent' || MAIL.folder === 'drafts' || m._draft ? personAv((m.to_addrs[0] || {}).name, (m.to_addrs[0] || {}).email) : personAv(R.nameFor(m.from_email, m.from_name), m.from_email, 's36', m);
  return `<div class="row ${t.unread ? 'unread' : ''} ${sel ? 'sel' : ''} ${picked ? 'picked' : ''} ${i === MAIL.sel && MAIL.kb ? 'kb' : ''}" data-open="${k}" role="option" aria-selected="${!!(sel || picked)}">
    <button class="hit" data-open="${k}" aria-label="${esc(who)}: ${esc(subj)}${t.unread ? ', unread' : ''}"></button>
    <span class="r-av">${av}<button class="r-chk" data-m="pick" data-k="${k}" role="checkbox" aria-checked="${picked}" aria-label="Select"><span class="bx">${ic('check', 'xs')}</span></button></span>
    <span class="r-main">
      <span class="r-l1"><span class="r-who">${who ? `<span class="nm">${hi(who)}</span>` : (noteMissing(t.key, 'sender'), '<span class="sk sk-line nm-sk"></span>')}${tickFor(m)}${threadSize(t) > 1 ? `<span class="n">${threadSize(t)}</span>` : ''}</span><span class="r-icons">${t.att ? `<span title="Attachment">${ic('clip', 'xs')}</span>` : ''}</span>${later}${star}<span class="r-stamp">${acc}<span class="r-time" title="${esc(fullWhen(m.received_at))}">${esc(rowWhen(t.at || m.received_at))}</span></span></span>
      <span class="r-l2"><span class="r-subj ${sj ? '' : 'none'}"${plain && cleanSubj(plain) !== plain.trim() ? ` title="${esc(R.maskCode(plain, m))}"` : ''}>${subj ? hi(subj) : '<span class="sk sk-line nm-sk"></span>'}</span></span>
      <span class="r-l3">${l3}<span class="r-snip">${snip ? hi(snip) : m.from_email ? '' : 'This message has no sender address.'}</span></span>
    </span>
    ${hov}
  </div>`;
}
const skRows = (n) => Array.from({ length: n }, (_, i) => `<div class="row sk-row" aria-hidden="true"><span class="r-av"><span class="av s36 sk"></span></span><span class="r-main"><span class="r-l1"><span class="sk sk-line" style="width:${38 + (i * 17) % 30}%"></span></span><span class="r-l2"><span class="sk sk-line" style="width:${55 + (i * 23) % 40}%"></span></span><span class="r-l3"><span class="sk sk-line" style="width:${64 + (i * 13) % 30}%"></span></span></span></div>`).join('');
function listHtml() {
  if (!S.accounts.length) return `<div class="mx-empty">${R.emptyHtml('mail', 'Connect your first account', 'Add Gmail, Outlook or any other email. Every inbox shows up here, together.', `<button class="btn primary" data-m="add" data-p="gmail">Add Gmail</button><button class="btn outline" data-m="add" data-p="outlook">Add Outlook</button><button class="btn outline" data-m="add" data-p="imap">Other email</button>`)}</div>`;
  // Placeholder rows only before Letter has any mail to show; going from one mailbox to another never brings them back.
  if (MAIL.loading && !MAIL.have && !MAIL.list.length) return MAIL.q ? skRows(3) : S.loaded && S.visited ? '' : skRows(9);
  if (MAIL.err) return `<div class="mx-empty">${R.emptyHtml('warn', 'Couldn’t load your mail', esc(MAIL.err), '<button class="btn primary" data-m="retry">Try again</button>')}</div>`;
  if (!MAIL.threads.length) {
    const firstSync = S.accounts.some((a) => !a.last_sync_ok_at && a.status === 'active');
    const msg = MAIL.q ? ['search', 'No results', `Nothing${MAIL.label ? ` in ${esc(title0())}` : ''} matches “${esc(MAIL.q)}”. Try fewer words, or search older mail. You can also type from:, subject:, has:attachment or is:unread.`] : firstSync ? ['sync', 'Bringing in your mail', 'The first sync copies the last 60 days. Messages appear as they arrive.']
      : MAIL.filter === 'unread' ? ['check2', 'No unread mail', 'You’ve read everything here.'] : MAIL.filter === 'starred' ? ['star', 'Nothing starred here', 'Press s on a conversation to star it.']
      : tabsOn() && MAIL.cat !== 'primary' ? [MAIL.cat === 'promotions' ? 'promo' : 'bell', `No ${MAIL.cat}`, MAIL.cat === 'promotions' ? 'Sales and newsletters land here. Mail from people never does.' : 'Receipts, deliveries, codes and account notices land here.']
      : MAIL.label ? ['folder', 'This folder is empty', 'Choose Move to on any conversation, or press v, to file it here.']
      : (EMPTY[MAIL.folder] || EMPTY.inbox);
    return `<div class="mx-empty">${R.emptyHtml(msg[0], msg[1], msg[2])}</div>`;
  }
  let last = '';
  if (MAIL.sel >= MAIL.limit) MAIL.limit = MAIL.sel + 20;
  const more = MAIL.threads.length > MAIL.limit ? `<div class="mx-more"><button class="link" data-m="more-rows">Show more (${MAIL.threads.length - MAIL.limit} more)</button></div>` : '';
  return MAIL.threads.slice(0, MAIL.limit).map((t, i) => { const g = groupOf(t.at || t.last.received_at); const h = g !== last ? `<div class="grp" role="presentation">${g}</div>` : ''; last = g; return h + rowHtml(t, i); }).join('') + more;
}
const EMPTY = {
  inbox: ['check2', 'Inbox zero', 'Nothing new. Mail shows up here as soon as it syncs.'],
  starred: ['star', 'No starred mail', 'Star a conversation with s to keep it here.'],
  snoozed: ['snooze', 'Nothing snoozed', 'Snooze a conversation with b. It comes back to your Inbox when you choose.'],
  sent: ['send', 'No sent mail yet', 'Mail you send from any account appears here.'],
  drafts: ['draft', 'No drafts', 'Messages you start and don’t send wait here, including drafts Muse writes for you.'],
  archive: ['archive', 'Archive is empty', 'Archive with e to clear the Inbox without deleting anything.'],
  spam: ['shieldOk', 'No spam', 'Nothing is flagged in any of your accounts. If a sender ends up here by mistake, choose Not spam to bring them back.'],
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
  if (d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth()) return 'Earlier this month';
  if (d.getFullYear() === now.getFullYear()) return d.toLocaleString([], { month: 'long' });
  return String(d.getFullYear());
}
function tabsHtml() {
  if (!tabsOn()) return '';
  const c = MAIL.filter === 'all' ? (S.counts || {}) : (MAIL.catCounts || {});
  const tab = (k, l) => `<button class="mx-tab ${MAIL.cat === k ? 'on' : ''}" data-m="cat" data-v="${k}" aria-pressed="${MAIL.cat === k}">${l}${c[k] ? `<span class="n">${c[k]}</span>` : ''}</button>`;
  return `<div class="mx-tabs" role="tablist" aria-label="Category">${tab('primary', 'Primary', 'inbox')}${tab('updates', 'Updates', 'bell')}${tab('promotions', 'Promotions', 'promo')}</div>`;
}
function paintTabs() {
  const box = $('#content .mx-head'); if (box) setHtml(box, toolsHtml());
}
function paint(listOnly) {
  const c = $('#content'); if (!c || R.route.name !== 'mail') return;
  let shell = c.querySelector('.mx');
  const fresh = !shell;
  if (!shell) {
    c.innerHTML = `<div class="mx"><div class="mx-list"><div class="mx-head lx"></div><div class="mx-notes"></div><div class="mx-scroll" role="listbox" aria-label="Conversations" aria-multiselectable="true"></div><div class="mx-bulkbox"></div></div><section class="mx-read" aria-label="Conversation"></section></div>`;
    shell = c.querySelector('.mx');
    const sc = shell.querySelector('.mx-scroll');
    sc.addEventListener('scroll', () => { if (sc.scrollTop + sc.clientHeight < sc.scrollHeight - 600) return; if (MAIL.threads.length > MAIL.limit) { MAIL.limit += PAGE; paint(true); } else readOlder(); }, { passive: true });
  }
  if (fresh) toolbar();
  shell.classList.toggle('full', !paneOn());
  shell.classList.toggle('reading', !!MAIL.open);
  for (const k of [...SEL]) if (!MAIL.threads.some((t) => t.key === k)) SEL.delete(k);
  shell.querySelector('.mx-bulkbox').innerHTML = SEL.size ? bulkHtml() : '';
  shell.classList.toggle('picking', SEL.size > 0);
  paintTools(!S.accounts.length);
  setHtml(shell.querySelector('.mx-notes'), syncNote() + searchNote() + acctNote() + trashNote() + banners());
  const list = shell.querySelector('.mx-scroll'), keep = list.scrollTop;
  setHtml(list, listHtml()); list.scrollTop = keep;
  if (!listOnly || !MAIL.open) paintReader();
  R.updateTitle();
  clearTimeout(warmT); warmT = setTimeout(warmThreads, 60);
}
let warmT = 0;
R.paintMail = paint;

// ---------- Loading the list ----------
let listSeq = 0;
// Letter's own drafts (yours and Muse's): read when Drafts opens, and again after a change to one.
let ownDrafts = null, draftSig = '';
const letterDrafts = async () => { const sig = draftIds.join(); const ds = await R.D.letterDrafts(); ownDrafts = ds; draftSig = sig; return ds; };
for (const k of ['saveDraft', 'deleteDraft', 'setDraftStatus']) R.D[k] = ((f) => (...a) => { draftSig = null; return f(...a); })(R.D[k]);
const holdsDrafts = (v) => ['drafts', 'trash', 'archive'].includes(v.folder) && !v.q && !v.label;
// Drafts: Letter's own drafts open back in compose; provider drafts show below them.
// The ones you deleted or archived sit in Trash and Archive with the rest of your mail.
function withDrafts(rows, v, ds) {
  const strip = (h) => String(h || '').replace(/<blockquote[\s\S]*$/i, '').replace(/<div[^>]*class="sig"[\s\S]*$/i, '').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 200);
  const in_ = { drafts: ['draft', 'scheduled', 'failed', 'sending'], trash: ['trashed'], archive: ['archived'] }[v.folder];
  rows = [...ds.filter((d) => in_.includes(d.status) && (!v.account || d.account_id === v.account)).map((d) => ({ id: 'd:' + d.id, account_id: d.account_id, thread_key: 'draft:' + d.id, folder: v.folder, labels: [], subject: d.subject, from_name: '', from_email: '', to_addrs: d.to_addrs || [], cc_addrs: d.cc_addrs || [], snippet: strip(d.html), received_at: d.status === 'scheduled' && d.send_at ? d.send_at : d.updated_at, is_read: true, is_starred: false, has_attachments: !!(d.attachments || []).length, _draft: d })), ...rows];
  if (v.folder !== 'drafts') rows.sort((x, y) => (x.received_at < y.received_at ? 1 : -1));
  return rows;
}
// What this browser already has for a view, at once. Null when it has to be asked for.
function rowsNow(v) {
  const rows = localRows(v); if (!rows || !holdsDrafts(v)) return rows;
  return ownDrafts ? withDrafts(rows, v, ownDrafts) : v.folder === 'drafts' ? null : rows;
}
async function loadRows(v) {
  const rows = await R.D.list(MAIL.allKey === viewKeyOf(v) ? Object.assign(v, { all: true }) : v);
  if (!holdsDrafts(v)) return rows;
  const fresh = ownDrafts && draftSig === draftIds.join() && v.folder !== 'drafts' && !R.demo;
  return withDrafts(rows, v, fresh ? ownDrafts : await letterDrafts().catch(() => ownDrafts || []));
}
// Rows with your changes that are still on their way to Gmail or Outlook laid over them.
const settled = (rows) => (PENDING.size ? pending(rows).filter((m) => !PENDING.has(m.id) || !PENDING.get(m.id).some((p) => p.move) || keepsIn(m)) : rows);
// Sets aside what an account still loading has brought in. When none of it belongs in the list on screen, it is let in.
function sift(rows) {
  MAIL.waiting = [];
  if (!holds()) return rows;
  const out = rows.filter(isHeld); if (!out.length) return rows;
  MAIL.waiting = groupRows(out).filter((t) => !tabsOn() || catOf(t) === MAIL.cat);
  if (!MAIL.waiting.length && release()) { countNow().then(R.renderSide); return rows.filter((m) => !holds() || !isHeld(m)); }
  return rows.filter((m) => !isHeld(m));
}
// Mail in this view that is still on the server only.
const moreOnServer = () => MAIL.allKey !== viewKeyOf(MAIL) && (MAIL.q ? !!MAIL.cut : R.store.more(MAIL));
let reading = false;
async function readOlder() {
  if (reading || MAIL.q || !R.store.more(MAIL)) return; reading = true;
  const view = { folder: MAIL.folder, account: MAIL.account, label: MAIL.label, q: '' };
  try { const n = await R.store.older(view, view.label ? labelPids(view.label) : null); if (viewKeyOf(MAIL) === viewKeyOf(view)) { MAIL.limit += PAGE; await showList(); reading = false; if (!n) readOlder(); } }
  catch (e) { fail(e, 'Couldn’t load older mail', readOlder); } finally { reading = false; }
}
// Reads what changed, then shows it. showList only draws what is already here.
async function fetchList() {
  if (R.store.on) { MAIL.loading = true; try { await R.pull(); } catch (e) { MAIL.loading = false; if (!MAIL.have || !R.store.ready) { MAIL.err = errMsg(e); return paint(true); } } }
  return showList();
}
async function showList() {
  const seq = ++listSeq;
  if (!S.accounts.length) { MAIL.list = []; MAIL.threads = []; MAIL.loading = false; return paint(true); }
  MAIL.loading = true; MAIL.err = '';
  const view = { folder: MAIL.folder, account: MAIL.account, label: MAIL.label, q: MAIL.q };
  try {
    let rows = await loadRows(view);
    CACHE.set(viewKeyOf(view), rows);
    if (seq !== listSeq) return;
    rows = sift(settled(rows));
    MAIL.cut = !!view.cut; MAIL.list = rows; MAIL.threads = threadsOf(rows); MAIL.have = true;
    if (MAIL.open) { const t = MAIL.threads.find((x) => x.key === MAIL.open.key); if (t) MAIL.sel = MAIL.threads.indexOf(t); }
    MAIL.sel = Math.min(MAIL.sel, Math.max(0, MAIL.threads.length - 1));
    // A search leaves Trash and Spam out; say when they hold matches too.
    if (view.q && searchFolder(parseQuery(view.q)) === 'all') {
      if ('elsewhere' in view) MAIL.hidden = view.elsewhere;
      else {
        const count = (all) => new Set(all.filter((m) => m.folder === 'trash' || m.folder === 'spam').map((m) => m.account_id + '|' + m.thread_key)).size, all = localRows(view, 'any');
        if (all) MAIL.hidden = count(all); else R.D.list({ ...view, q: view.q + ' in:anywhere' }).then((x) => { if (viewKeyOf(MAIL) === viewKeyOf(view)) { MAIL.hidden = count(x); paint(true); } }).catch(() => {});
      }
    } else MAIL.hidden = 0;
  } catch (e) { if (seq !== listSeq) return; MAIL.err = errMsg(e); }
  MAIL.loading = false; if (!MAIL.err) S.visited = true; paint(true);
  if (!MAIL.err) { prefetchBodies(); refreshDomains(); if (MAIL.threads.length < PAGE) readOlder(); }
}
// The messages you are likely to open next are fetched ahead, all in one request, so they open with their text already there.
let prefetching = false;
async function prefetchBodies() {
  if (prefetching || R.demo || navigator.onLine === false) return;
  prefetching = true; await warm;   // what is already kept here needs no request
  const ids = [];
  for (const t of MAIL.threads.slice(0, 12)) {
    if (t.last._draft) continue;
    const all = cachedThread(t.account_id, tkeys(t), false), latest = all && all.length ? all[all.length - 1] : t.last;
    if (!BODY.has(latest.id)) ids.push(latest.id);
  }
  if (!ids.length) { prefetching = false; return; }
  const got = R.mailApi('bodies', { ids }), one = new Map(ids.map((id) => [id, got.then((r) => { const b = r.bodies[id]; if (!b) throw new Error('Not loaded'); R.BRES.set(id, b); keepBody(id, b); return b; })]));
  for (const [id, p] of one) { BODY.set(id, p); p.catch(() => { if (BODY.get(id) === p) BODY.delete(id); }); }
  await Promise.allSettled([...one.values()]); prefetching = false;
}
R.refreshList = fetchList;
R.regroup = () => { MAIL.threads = threadsOf(MAIL.list); if (R.route.name === 'mail') paint(); };
R.dropCached = () => { ownDrafts = null; CACHE.clear(); THREADS.clear(); TRIED.clear(); };

// ---------- The reading pane ----------
const BODY = new Map();   // message id -> {html, text, attachments} | Promise
R.BODY = BODY; R.BRES = new Map();
const idleAccounts = () => S.accounts.map((a) => `<li>${R.provLogo(a)}<span>${esc(a.email)}</span><em>${esc(a.status === 'reauth' ? 'Sign in again' : loadingIn(a) ? 'Loading' : !a.last_sync_ok_at ? 'Not checked yet' : behind(a) ? `Last answered ${clock(a.last_sync_ok_at)}` : S.syncing || S.stale ? 'Checking' : `Checked ${clock(a.last_sync_ok_at)}`)}</em></li>`).join('');
function emptyReader() {
  if (!MAIL.threads.length) return '';   // the list already says it is empty
  const keys = [['Open', 'Enter'], ['Archive', 'E'], ['Next', 'J'], ['Reply', 'R'], ['Previous', 'K'], ['Compose', 'C'], ['Search', '/'], ['All shortcuts', '?']];
  return `<div class="rd-empty"><div class="rd-idle"><h3>Accounts</h3><ul>${idleAccounts()}</ul>
    ${S.cfg.shortcuts === false ? '' : `<h3>Shortcuts</h3><dl>${keys.map(([label, k]) => `<div><dt>${label}</dt><dd><kbd>${k}</kbd></dd></div>`).join('')}</dl>`}</div></div>`;
}
const paneSkeleton = () => `<div class="rd-col rd-skel" aria-hidden="true"><span class="sk sk-line" style="width:58%;height:18px"></span><span class="sk sk-line" style="width:24%"></span><div style="display:flex;gap:12px;align-items:center;margin-top:18px"><span class="av s36 sk"></span><span class="sk sk-line" style="width:180px"></span></div>${bodySk()}</div>`;
function revealReader() {}
// Whole conversations, read in one go for the rows on screen: opening one paints it complete, and the row's count
// and the reader's count come from the same place.
const THREADS = new Map(), TRIED = new Set();   // account|thread_key -> every message
const tkeys = (t) => t.keys || [t.thread_key];
function cachedThread(accountId, keys, inTrash) {
  const parts = keys.map((k) => THREADS.get(accountId + '|' + k));
  if (parts.some((p) => !p)) return null;
  return parts.flat().filter((m) => inTrash || m.folder !== 'trash').sort((x, y) => (x.received_at < y.received_at ? -1 : 1));
}
const trashView = () => MAIL.folder === 'trash' || MAIL.folder === 'spam';
function threadSize(t) { const all = cachedThread(t.account_id, tkeys(t), trashView()); return all && all.length > t.n ? all.length : t.n; }
let warming = false;
async function warmThreads() {
  if (warming || !R.D.threads) return;
  const want = new Map();
  for (const t of MAIL.threads.slice(0, Math.min(MAIL.limit, 80))) {
    if (t.last._draft) continue;
    const have = new Set((cachedThread(t.account_id, tkeys(t), true) || []).map((m) => m.id));
    if (t.ids.every((id) => have.has(id))) continue;
    const sig = t.key + ':' + t.ids.join();
    if (!TRIED.has(sig)) { TRIED.add(sig); for (const k of tkeys(t)) want.set(t.account_id + '|' + k, k); }
  }
  if (!want.size) return;
  warming = true;
  try {
    const keys = [...new Set(want.values())];
    for (let i = 0; i < keys.length; i += 60) {
      const part = keys.slice(i, i + 60), rows = await R.D.threads(part);
      if (rows.length >= 1000) continue;   // cut off: don't pretend it is whole
      const by = new Map();
      for (const m of rows) { const k = m.account_id + '|' + m.thread_key; by.has(k) ? by.get(k).push(m) : by.set(k, [m]); }
      for (const [k, v] of by) THREADS.set(k, v);
    }
    if (R.route.name === 'mail') paint(true);
    prefetchBodies();
  } catch (e) {} finally { warming = false; }
}
const unreadOf = (msgs) => msgs.filter((m) => !m.is_read && m.folder !== 'sent' && m.folder !== 'drafts').map((m) => m.id);
function show(o, msgs) {
  o.msgs = msgs;
  o.expanded = new Set([...(o.expanded || []), msgs[msgs.length - 1].id]);
  o.toLatest = msgs.length > 1;
}
function markOpened(o) {
  const unread = unreadOf(o.msgs); if (!unread.length) return;
  unread.forEach((id) => o.fresh.add(id));
  if (S.cfg.markRead === 'manual') return;
  o.msgs.forEach((m) => { if (unread.includes(m.id)) m.is_read = true; });
  modify(unread, { read: true }, { quiet: true });
}
async function openThread(key, opts = {}) {
  const t = MAIL.threads.find((x) => x.key === key);
  const [accountId, threadKey] = key.split('|');
  const keys = (t && t.keys) || [threadKey];
  const inTrash = trashView();
  const known = MAIL.list.filter((m) => m.account_id === accountId && keys.includes(m.thread_key) && !m._draft).sort((x, y) => (x.received_at < y.received_at ? -1 : 1));
  const byId = new Map(known.map((m) => [m.id, m]));
  let cached = cachedThread(accountId, keys, inTrash);
  if (cached && known.some((m) => !cached.some((x) => x.id === m.id))) cached = null;   // something new arrived
  const o = (MAIL.open = { key, account_id: accountId, thread_key: threadKey, msgs: null, expanded: new Set(), fresh: new Set(), stub: known[known.length - 1] || null });
  if (t) MAIL.sel = MAIL.threads.indexOf(t);
  if (!opts.noUrl) history.replaceState(null, '', BASE + urlFor(MAIL, t ? t.last.id : (opts.id || '')));
  if (cached && cached.length) show(o, cached.map((m) => ({ ...m, ...(byId.get(m.id) || {}) })));
  paint();
  if (o.msgs) { scrollToLatest(); markOpened(o); }
  try {
    const got = (await Promise.all(keys.slice(0, 20).map((k) => R.D.thread(accountId, k, inTrash)))).flat().sort((x, y) => (x.received_at < y.received_at ? -1 : 1));
    if (MAIL.open !== o || !got.length) return;
    for (const k of keys.slice(0, 20)) THREADS.set(accountId + '|' + k, got.filter((m) => m.thread_key === k));
    const was = (o.msgs || []).map((m) => m.id).join();
    const msgs = pending(got);
    if (was === msgs.map((m) => m.id).join()) { o.msgs = msgs.map((m) => ({ ...m, is_read: m.is_read || o.fresh.has(m.id) })); senderSettled(); return; }
    show(o, msgs);
    paintReader(); scrollToLatest(); markOpened(o);
  } catch (e) { fail(e, 'Couldn’t open the conversation', () => openThread(key, opts)); }
}
R.openThread = openThread;
// Older messages stay folded above; the view starts at the newest one.
function scrollToLatest() {
  const o = MAIL.open, sc = $('#content .mx-read .rd-scroll'); if (!o || !o.toLatest || !sc) return;
  const all = sc.querySelectorAll('.msg'), last = all[all.length - 1], head = sc.querySelector('.rd-head'); if (!last) return;
  // The message's own divider goes just under the header, so it never sits there as a second line.
  sc.scrollTop += last.getBoundingClientRect().top - sc.getBoundingClientRect().top - (head ? head.offsetHeight : 0) + 1;
}
// A long conversation folds its read middle into one line, so it opens in place with nothing to scroll past.
function msgList(msgs, o) {
  const first = msgs.findIndex((m) => o.fresh && o.fresh.has(m.id));
  const one = (m) => (first > 0 && msgs[first] === m ? '<div class="msg-new" role="separator"><span>New</span></div>' : '') + msgHtml(m, o, m === msgs[msgs.length - 1]);
  let end = msgs.length - 2;
  const open = msgs.findIndex((m, i) => i > 0 && i < end && (o.expanded.has(m.id) || (o.fresh && o.fresh.has(m.id))));
  if (open > 0) end = open;
  if (o.all || msgs.length <= 4 || end - 1 < 2) return msgs.map(one).join('');
  return one(msgs[0]) + `<button type="button" class="msg-earlier" data-m="earlier">${end - 1} earlier message${end - 1 === 1 ? '' : 's'}</button>` + msgs.slice(end).map(one).join('');
}
const openHead = () => MAIL.open && MAIL.open.msgs ? MAIL.open.msgs[MAIL.open.msgs.length - 1] : null;
R.openHead = openHead;
// While the conversation is being read the first time: its subject and newest sender, where they will be.
function loadingHtml(o) {
  const m = o.stub; if (!m) return `<div class="rd-scroll">${paneSkeleton()}</div>`;
  return `<div class="rd-scroll"><header class="rd-head"><div class="rd-col"><div class="rd-title"><h2>${esc(cleanSubj(fixMoney(m.subject || '(no subject)', m.snippet)))}</h2></div></div></header>
    <div class="rd-col"><div class="rd-msgs"><article class="msg open">${headHtml(m, true)}<div class="m-body">${bodySk()}</div></article></div></div></div>`;
}
function paintReader() {
  R.updateTitle();
  const box = $('#content .mx-read'); if (!box) return;
  const o = MAIL.open;
  if (!o) { box._rd = ''; box.innerHTML = paneOn() ? emptyReader() : ''; return; }
  if (!o.msgs) { box._rd = ''; box.innerHTML = loadingHtml(o); return; }
  const a = acctOf(o.account_id) || { color: 'var(--ink3)', email: '' };
  const msgs = o.msgs, head = msgs[msgs.length - 1] || {};
  o.checking = msgs.some(R.checkingSender);
  const subj = head.subject || (msgs.find((x) => x.subject) || {}).subject || '(no subject)';
  const folder = viewFolder(msgs.map((x) => x.folder));
  const labels = [...new Set(msgs.flatMap((m) => m.labels || []))].map((pid) => S.labels.find((l) => l.account_id === o.account_id && l.provider_id === pid && l.kind === 'user')).filter(Boolean);
  const meta = `<span class="rd-count">${msgs.length} message${msgs.length === 1 ? '' : 's'}</span>${folder !== 'inbox' ? `<span class="chip">${esc(FOLDER_NAME[folder] || folder)}</span>` : ''}${labels.map((l) => `<span class="chip lab">${ic('folder', 'xs')}${esc(pathOf(l.name))}<button data-m="unlabel" data-name="${esc(l.name)}" aria-label="Take out of ${esc(l.name)}" title="Take out of this folder">${ic('x', 'xs')}</button></span>`).join('')}${R.aiButton ? R.aiButton() : ''}${msgs.length > 2 ? `<button type="button" class="rd-jump" data-m="latest" hidden>${ic('chevD', 'xs')}Latest message</button>` : ''}`;
  const html = `<div class="rd-scroll" data-key="${esc(o.key)}" data-look="${esc([document.documentElement.dataset.theme, S.cfg.darkMail, S.cfg.remoteImages].join())}">
    <header class="rd-head"><div class="rd-col">
      ${paneOn() ? '' : `<button class="icon-btn rd-back" data-m="close" aria-label="Back to the list" data-tip="Back">${ic('chevL')}</button>`}
      <div class="rd-title"><h2>${esc(cleanSubj(fixMoney(subj, head.snippet)))}</h2>${meta.trim() ? `<div class="rd-meta">${meta}</div>` : ''}</div>
      <div class="rd-acts">${barInner(o, folder)}</div>
    </div></header>
    <div class="rd-col">
      <div class="rd-ai">${R.aiSummary ? R.aiSummary(o.key) : ''}</div>
      ${o.expanded.has(head.id) ? '' : '<div class="rd-banners" id="rd-banners"></div>'}
      <div class="rd-msgs">${msgList(msgs, o)}</div>
      ${folder !== 'spam' && folder !== 'trash' ? replyBar(msgs) : ''}
    </div></div>`;
  // Nothing changed: leave the messages (and where you are in them) alone.
  if (box._rd !== html || !box.querySelector('.rd-scroll[data-key]')) {
    const keep = box.querySelector('.rd-scroll'), top = keep && keep.dataset.key === o.key ? keep.scrollTop : 0;
    box._rd = html; box.innerHTML = html;
    const sc = box.querySelector('.rd-scroll'); sc.scrollTop = top;
    const onScroll = () => {
      sc.querySelector('.rd-head').classList.toggle('stuck', sc.scrollTop > 4);
      const jump = sc.querySelector('.rd-jump'), all = sc.querySelectorAll('.msg');
      if (jump && all.length) jump.hidden = all[all.length - 1].getBoundingClientRect().top < sc.getBoundingClientRect().bottom - 80;
    };
    sc.addEventListener('scroll', onScroll, { passive: true }); setTimeout(onScroll, 0);
  }
  R.paintBanners && R.paintBanners();
  msgs.filter((m) => o.expanded.has(m.id)).forEach((m) => loadBody(m));
}
R.paintReader = paintReader;
// Reply all means something only when someone besides you and the sender is on the message.
function hasOthers(m) {
  const mine = new Set([...S.accounts.map((a) => a.email.toLowerCase()), String(m.from_email || '').toLowerCase()]);
  return [...(m.to_addrs || []), ...(m.cc_addrs || [])].some((x) => !mine.has(String(x.email || '').toLowerCase()));
}
function replyBar(msgs) {
  const last = [...msgs].reverse().find((m) => m.folder !== 'drafts') || msgs[msgs.length - 1];
  const many = hasOthers(last);
  const mine = S.accounts.some((a) => a.email.toLowerCase() === String(last.from_email).toLowerCase());
  const to = msgs.length > 1 ? `<p class="rd-to">Replying to the latest message, from ${esc(mine ? 'you' : R.nameFor(last.from_email, last.from_name) || last.from_email)}</p>` : '';
  return `<div class="rd-reply">${to}<button class="btn primary" data-m="reply">${ic('reply', 'sm')}Reply</button>${many ? `<button class="btn outline" data-m="reply-all">${ic('replyAll', 'sm')}Reply all</button>` : ''}<button class="btn outline" data-m="forward">${ic('forward', 'sm')}Forward</button></div>`;
}
function refreshBar() {
  const o = MAIL.open, bar = $('#content .mx-read .rd-acts'); if (!o || !o.msgs || !bar) return paintReader();
  bar.innerHTML = barInner(o, viewFolder(o.msgs.map((x) => x.folder)));
}
// Snooze, star and print live under More.
function barInner(o, folder) {
  const k = esc(o.key);
  const btn = (m, icon, label, tip) => `<button class="icon-btn" data-m="${m}" data-k="${k}" data-tip="${tip || label}" aria-label="${label}">${ic(icon, 'sm')}</button>`;
  const main = folder === 'sent' ? '' : folder === 'spam' ? btn('not-spam', 'shieldOk', 'Not spam') + btn('forever', 'x', 'Delete forever') : folder === 'trash' ? btn('inbox', 'inbox', 'Restore to Inbox') + btn('forever', 'x', 'Delete forever') : folder === 'archive' ? btn('inbox', 'inbox', 'Move to Inbox', 'Move to Inbox  e') : btn('archive', 'archive', 'Archive', 'Archive  e');
  const gone = folder === 'trash' || folder === 'spam';
  return `${main}${gone ? '' : btn('trash', 'trash', 'Move to Trash', 'Trash  #')}${btn('more', 'more', 'More actions', 'More')}${paneOn() ? btn('close', 'x', 'Close', 'Close  Esc') : ''}`;
}
const bodySk = () => `<div class="m-body-sk">${[92, 86, 95, 60, 0, 88, 72].map((w) => w ? `<span class="sk sk-line" style="width:${w}%"></span>` : '<span style="height:6px"></span>').join('')}</div>`;
function addrList(list) { return (list || []).map((x) => esc(R.nameFor(x.email, x.name) || x.email)).join(', '); }
// The sender block: who, their address (or the shop's, when a sending service's address stands in), when, Reply.
function headHtml(m, latest) {
  const who = senderName(m) || (noteMissing(m.thread_key, 'sender'), 'Sender');
  const mine = S.accounts.some((a) => a.email.toLowerCase() === String(m.from_email).toLowerCase());
  const via = viaOf(m.from_email);
  const back = ((m.reply_to || [])[0] || {}).email || '';
  const addr = via ? (back && !viaOf(back) && back.toLowerCase() !== String(m.from_email).toLowerCase() ? back : '') : (m.from_name ? m.from_email : '');
  const all = [...(m.to_addrs || []), ...(m.cc_addrs || [])];
  const me = (x) => S.accounts.some((a) => a.email.toLowerCase() === String(x.email || '').toLowerCase());
  const to = all.length ? all.map((x) => (me(x) ? 'me' : esc(R.nameFor(x.email, x.name) || x.email))).join(', ') : 'undisclosed recipients';
  return `<div class="m-head" data-m="collapse" data-id="${m.id}">${personAv(who, m.from_email, 's36', m)}
      <div class="m-who"><div class="m-from"><b>${esc(mine ? who + ' (me)' : who)}</b>${tickFor(m)}${via ? `<span class="chip" title="Sent from ${esc(m.from_email)} through ${esc(via)}, so Letter can’t verify who wrote it">via ${esc(via)}</span>` : ''}</div>
        <div class="m-to">${addr ? `<span class="em">${via ? 'replies go to ' : ''}${esc(addr)}</span> · ` : ''}to ${to} · <time datetime="${esc(m.received_at)}" title="${esc(fullWhen(m.received_at))}">${esc(headWhen(m.received_at))}</time></div></div>
      <span class="m-tools">${latest ? `<button class="btn outline sm m-reply" data-m="reply-to" data-id="${m.id}" aria-label="Reply to this message">${ic('reply', 'sm')}<span>Reply</span></button>` : `<button class="icon-btn sm" data-m="reply-to" data-id="${m.id}" data-tip="Reply" aria-label="Reply to this message">${ic('reply', 'sm')}</button>`}<button class="icon-btn sm" data-m="msg-more" data-id="${m.id}" data-tip="More" aria-label="More for this message">${ic('more', 'sm')}</button></span></div>`;
}
const threadSnip = (m) => {
  const all = cleanSnip(m, m.subject);
  const x = all.replace(/^(?:(?:case|ticket|reference|request|order)(?: number| no\.?| id| #)?\s*[:#]\s*#?[\w-]+[\s|·,-]*)+/i, '').replace(/^(?:hi|hello|hey|dear)\b[^,.!:]{0,30}[,.!:]\s*/i, '').trim();
  return x || all;
};
// Older messages keep their time of day beside the date.
function rowStamp(iso) {
  const d = new Date(iso), time = d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  if (d.toDateString() === new Date().toDateString()) return time;
  return d.toLocaleDateString([], { month: 'short', day: 'numeric', ...(d.getFullYear() !== new Date().getFullYear() ? { year: '2-digit' } : {}) }) + ', ' + time;
}
function msgHtml(m, o, latest) {
  const open = o.expanded.has(m.id);
  const who = senderName(m) || (noteMissing(m.thread_key, 'sender'), 'Sender');
  const mine = S.accounts.some((a) => a.email.toLowerCase() === String(m.from_email).toLowerCase());
  const fresh = o.fresh && o.fresh.has(m.id);
  if (!open) return `<article class="msg closed${fresh ? ' fresh' : ''}" data-m="expand" data-id="${m.id}" tabindex="0">${personAv(who, m.from_email, 's32', m)}<span class="who ell ${!fresh && (m.is_read || m.folder === 'sent' || mine) ? '' : 'unread'}">${esc(mine ? 'Me' : who)}</span><span class="snip"><span>${esc(threadSnip(m))}</span></span><span class="t">${esc(rowStamp(m.received_at))}</span></article>`;
  const atts = m.attachments && m.attachments.length ? m.attachments : null;
  return `<article class="msg open" data-id="${m.id}">
    ${headHtml(m, latest)}
    ${latest ? '<div class="rd-banners" id="rd-banners"></div>' : ''}
    <div class="m-body" id="b-${m.id}">${R.BRES.has(m.id) ? '' : bodySk()}</div>
    <div class="m-atts" id="at-${m.id}">${atts ? attsHtml(m, atts) : ''}</div>
  </article>`;
}
const extOf = (n) => (String(n || '').match(/\.([a-z0-9]{1,5})$/i) || [])[1] || '';
function attKind(x) { return /^image\//.test(x.mime) ? 'img' : /pdf/.test(x.mime) ? 'pdf' : x.calendar || /calendar/.test(x.mime) ? 'cal' : /word|document|text|sheet|csv/.test(x.mime) ? 'doc' : 'file'; }
const KIND_IC = { img: 'image', pdf: 'pdf', cal: 'cal', doc: 'doc', file: 'file' };
function attsHtml(m, atts) {
  return atts.map((x) => { const k = attKind(x); return `<div class="att" title="${esc(x.name)} · ${esc(R.fmtSize(x.size))}">
    <span class="th ${k}" data-thumb="${k === 'img' && x.size < 3e6 && x.id ? '1' : ''}">${ic(KIND_IC[k], 'sm')}</span>
    <span class="ell"><b>${esc(x.name || 'attachment')}</b><small>${esc((extOf(x.name) || (x.mime || '').split('/')[1] || 'file').toUpperCase())} · ${esc(R.fmtSize(x.size))}</small></span>
    <span class="a-acts">${x.id ? `<button class="icon-btn" data-m="att" data-id="${m.id}" data-att="${esc(x.id)}" data-tip="Download" aria-label="Download ${esc(x.name)}">${ic('download', 'sm')}</button><button class="icon-btn" data-m="att-shelf" data-id="${m.id}" data-att="${esc(x.id)}" data-tip="Save to Shelf" aria-label="Save ${esc(x.name)} to Shelf">${ic('shelf', 'sm')}</button>` : ''}</span></div>`; }).join('');
}
// Message text already read once is kept in this browser (for this account only, cleared on sign out),
// so opening it again is instant.
const HEIGHTS = new Map();   // message id : pane width : theme -> frame height, kept so a reopened message has its room at once
try { for (const [k, v] of JSON.parse(localStorage.getItem('letter.heights') || '[]')) HEIGHTS.set(k, v); } catch (e) {}
let heightsT = 0;
const keepHeights = () => { clearTimeout(heightsT); heightsT = setTimeout(() => { try { localStorage.setItem('letter.heights', JSON.stringify([...HEIGHTS].slice(-300))); } catch (e) {} }, 800); };
let store = null;
const bodyDb = () => store || (store = new Promise((ok, no) => {
  const rq = indexedDB.open('letter-bodies', 1);
  rq.onupgradeneeded = () => rq.result.createObjectStore('b', { keyPath: 'id' });
  rq.onsuccess = () => ok(rq.result); rq.onerror = () => no(rq.error);
}));
function keepBody(id, res) {
  if (R.demo || !S.me || !res || (res.html || '').length + (res.text || '').length > 400000) return;
  bodyDb().then((db) => db.transaction('b', 'readwrite').objectStore('b').put({ id, uid: S.me.id, at: Date.now(), res })).catch(() => {});
}
let warm = null;
R.warmBodies = (uid) => (warm = bodyDb().then((db) => new Promise((ok) => {
  const rq = db.transaction('b', 'readonly').objectStore('b').getAll();
  rq.onerror = () => ok();
  rq.onsuccess = () => {
    const rows = rq.result.filter((x) => x.uid === uid).sort((x, y) => y.at - x.at);
    for (const x of rows.slice(0, 150)) if (!BODY.has(x.id)) { BODY.set(x.id, Promise.resolve(x.res)); R.BRES.set(x.id, x.res); }
    const old = db.transaction('b', 'readwrite').objectStore('b'); rows.slice(150).forEach((x) => old.delete(x.id));
    ok();
  };
})).catch(() => {}));
R.dropBodies = () => { BODY.clear(); R.BRES.clear(); THREADS.clear(); TRIED.clear(); try { if (store) store.then((db) => db.close()); store = null; indexedDB.deleteDatabase('letter-bodies'); } catch (e) {} };
R.getBody = (m) => {
  let b = BODY.get(m.id);
  if (!b) {
    b = R.mailApi('body', { id: m.id }).then((res) => { R.BRES.set(m.id, res); keepBody(m.id, res); return res; }, (e) => { BODY.delete(m.id); throw e; });
    BODY.set(m.id, b);
  }
  return b;
};
R.blockImages = (m) => blockImages(m);
function fillBody(m, res) {
  const el = $('#b-' + m.id); if (!el) return;
  renderBody(el, res, blockImages(m), m);
  if (res.attachments && res.attachments.length) { m.attachments = res.attachments; const at = $('#at-' + m.id); if (at) { at.innerHTML = attsHtml(m, res.attachments); thumbs(at, m); } }
}
async function loadBody(m) {
  const box = $('#b-' + m.id); if (!box || box.dataset.ready) return;
  const had = R.BRES.get(m.id);
  if (had) return fillBody(m, had);   // already here: draw it in this same paint
  box.dataset.ready = 'loading';
  try {
    const res = await R.getBody(m); R.BRES.set(m.id, res);
    fillBody(m, res);
    R.paintBanners && R.paintBanners();
  } catch (e) {
    const el = $('#b-' + m.id); if (!el) return;
    el.dataset.ready = 'err'; setTimeout(revealReader, 0);
    el.innerHTML = `<div class="m-body-err">${ic('warn', 'sm')}<span>${esc(e.code === 'reauth' ? e.message : 'Couldn’t open this message. ' + errMsg(e))}</span><button class="btn sm" data-m="body-retry" data-id="${m.id}">Try again</button></div>`;
  }
}
// The message itself goes in a sandboxed frame: no scripts, no forms, links open in a new tab, the page can't reach Letter.
const hasRemote = (html) => /<img[^>]+src\s*=\s*["']?\s*https?:|url\(\s*["']?https?:/i.test(String(html || ''));
function blockImages(m) {
  const mode = S.cfg.remoteImages || 'safe', from = String(m.from_email || '').toLowerCase();
  if (mode === 'always' || SHOWN.has(m.id) || (S.senders || []).some((x) => x.kind === 'allow' && x.address === from)) return false;
  if (mode !== 'ask' && m.folder !== 'spam' && (brandOf(from, m) || {}).verified) return false;
  return mode === 'ask' || m.folder === 'spam' || !!m.risk || !from || R.checkingSender(m) || R.unfamiliar(m);
}
const SHOWN = new Set();
R.showImages = (ids) => { ids.forEach((id) => SHOWN.add(id)); const box = $('#content .mx-read'); if (box) box._rd = ''; paintReader(); };
R.imagesHidden = (m) => { const r = R.BRES.get(m.id); return !!r && !R.checkingSender(m) && hasRemote(r.html) && blockImages(m); };
// A person or address you have never written to, outside bulk mail.
// A verified company is never one of them. New mail is on screen a moment before its sender has been checked: until
// that answer is in (a minute or two), nothing is said about the sender.
R.checkingSender = (m) => {
  const from = String(m.from_email || '').toLowerCase(), d = from.split('@')[1] || '';
  if (!d || R.demo || m.risk || platformOf(from) || Date.now() - Date.parse(m.received_at) > 10 * 60_000) return false;
  return !m.auth || (m.auth.dmarc === 'pass' && !(S.domains || {})[d]);
};
R.unfamiliar = (m) => {
  const from = String(m.from_email || '').toLowerCase();
  if ((brandOf(from, m) || {}).verified || R.checkingSender(m)) return false;
  if (!S.wroteTo || m.folder === 'sent' || m.folder === 'drafts' || (m.category && m.category !== 'primary')) return false;
  return !from || (!S.wroteTo.has(from) && !S.accounts.some((a) => a.email.toLowerCase() === from) && !(S.senders || []).some((x) => x.kind === 'allow' && x.address === from));
};
function frameDoc(res, noImages, subject) {
  const dark = document.documentElement.dataset.theme !== 'light';
  const link = dark ? '#9DC0FF' : '#1F5FD6', ink = dark ? '#E6E4E1' : '#1A1917', soft = dark ? '#A8A6A2' : '#66645F', rule = dark ? '#3A3A3A' : '#D8D5CE';
  const base = `<base target="_blank"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src ${noImages ? '' : 'https: http: '}data:; style-src 'unsafe-inline' ${noImages ? '' : 'https:'}; font-src ${noImages ? '' : 'https: '}data:; media-src ${noImages ? '' : 'https: '}data:">`;
  const css = `<style>html,body{margin:0;padding:0;background:transparent}body{font:15.5px/1.6 Inter,ui-sans-serif,system-ui,-apple-system,"Segoe UI",sans-serif;color:${ink};overflow-wrap:break-word}a{color:${link};text-underline-offset:2px;text-decoration-thickness:1px}img{max-width:100%;height:auto}pre{white-space:pre-wrap}blockquote{margin:0 0 0 .2em;padding-left:.9em;border-left:2px solid ${rule};color:${soft}}.plain{white-space:pre-wrap;font:inherit;margin:0;max-width:680px;overflow-wrap:anywhere}
html.simple body{overflow-wrap:anywhere;max-width:680px}html.simple table{max-width:100%}html.simple body :is(div,p,span,font,li,td){font-family:inherit!important;font-size:inherit!important;line-height:inherit!important}
html.paper,html.paper body{background:#fff!important}html.paper body{color:#191817;padding:16px}html.paper a{color:#1F5FD6}
html.inv{filter:invert(.9) hue-rotate(180deg);background:#fff!important}html.inv body{color:#191817}html.inv a{color:#1F5FD6}html.inv img,html.inv video,html.inv [background],html.inv [style*="background-image"]{filter:invert(1) hue-rotate(180deg) invert(.1)}
blockquote.fw{margin:0!important;padding:0!important;border:0!important;color:inherit!important}
details.lq{margin:12px 0 2px}details.lq>summary{display:inline-flex;align-items:center;min-height:26px;padding:0 12px;border-radius:999px;background:${dark ? 'rgba(255,255,255,.12)' : 'rgba(0,0,0,.06)'};color:${ink};font:500 12.5px/1 Inter,ui-sans-serif,system-ui,sans-serif;cursor:pointer;list-style:none}details.lq>summary::-webkit-details-marker{display:none}details.lq[open]>summary{margin-bottom:10px}details.lq>summary .h,details.lq[open]>summary .s{display:none}details.lq[open]>summary .h{display:inline}html.paper details.lq>summary{background:#ecebe8;color:#191817}</style>`;
  const last = `<style>html,body{height:auto!important;min-height:0!important;width:auto;overflow:hidden!important}body{display:flow-root!important;margin:0!important;box-sizing:border-box;transform-origin:0 0}</style>`;
  const doc = (body) => `<!doctype html><html><head><meta charset="utf-8">${base}${css}</head><body>${body}${last}</body></html>`;
  if (res.html) return doc(collapseQuotes(res.html, subject));
  const link_ = (s) => esc(s).replace(/(https?:\/\/[^\s<]+[^\s<.,;:!?)\]'"])/g, '<a href="$1" rel="noopener noreferrer">$1</a>');
  const text = String(res.text || '');
  const cut = isForward(text, subject) ? -1 : text.search(/^(On .{5,200}wrote:|-{3,} ?Original Message ?-{3,}|>.*)\s*$/m);
  const body = cut > 0 && text.slice(0, cut).trim()
    ? `<pre class="plain">${link_(text.slice(0, cut).trimEnd())}</pre>${fold(`<pre class="plain">${link_(text.slice(cut))}</pre>`)}`
    : `<pre class="plain">${text.trim() ? link_(text.trim()) : '<span style="opacity:.6">(This message has no text.)</span>'}</pre>`;
  return `<!doctype html><html class="simple"><head><meta charset="utf-8">${base}${css}</head><body>${body}${last}</body></html>`;
}
const fold = (inner) => `<details class="lq"><summary><span class="s">Show quoted text</span><span class="h">Hide quoted text</span></summary>${inner}</details>`;
const isForward = (text, subject) => /^\s*(fwd?|fw)\s*:/i.test(subject || '') || /begin forwarded message|-{3,} ?forwarded message ?-{3,}/i.test(text || '');
// Only real quoted history folds away (Gmail, Outlook, Apple Mail). What someone forwarded to you is the message.
function collapseQuotes(html, subject) {
  try {
    const doc = new DOMParser().parseFromString(html, 'text/html');
    const all = [...doc.querySelectorAll('.gmail_quote, blockquote[type="cite"], #appendonsend, #divRplyFwdMsg, .yahoo_quoted, #mail-editor-reference-message-container')];
    const wrote = (el) => /wrote:\s*$/i.test(((el.querySelector('.gmail_attr') || {}).textContent || '').trim()) || /wrote:\s*$/i.test(((el.previousElementSibling || {}).textContent || '').trim());
    let q = all[0];
    if (isForward(doc.body.textContent, subject)) {
      q = all.find(wrote);
      doc.querySelectorAll('blockquote').forEach((b) => { if (!q || (b !== q && !q.contains(b))) b.classList.add('fw'); });
    } else if (q) {
      // A message that is nothing but its quote shows it.
      const r = doc.createRange(); r.setStart(doc.body, 0); r.setEndBefore(q);
      const before = r.cloneContents(); before.querySelectorAll('style,script,title').forEach((x) => x.remove());
      if (!before.textContent.trim() && !before.querySelector('img')) q = null;
    }
    if (!q || !q.parentNode) return doc.head.innerHTML + doc.body.innerHTML;
    let start = q;
    if (q.id === 'appendonsend' || q.id === 'divRplyFwdMsg') { const hr = q.previousElementSibling; if (hr && hr.tagName === 'HR') start = hr; }
    const box = doc.createElement('div'); box.innerHTML = fold('');
    const det = box.firstChild;
    start.parentNode.insertBefore(det, start);
    let n = start; while (n) { const nx = n.nextSibling; det.appendChild(n); n = nx; }
    return doc.head.innerHTML + doc.body.innerHTML;
  } catch (e) { return html; }
}
function renderBody(el, res, noImages, m) {
  if (el.querySelector('iframe')) return;
  el.dataset.ready = 'frame';
  const key = m.id + ':' + el.clientWidth + ':' + document.documentElement.dataset.theme, known = HEIGHTS.get(key);
  const f = document.createElement('iframe');
  f.className = 'm-frame' + (known ? ' in now' : ''); f.title = 'Message'; f.setAttribute('sandbox', 'allow-same-origin allow-popups allow-popups-to-escape-sandbox');
  f.setAttribute('referrerpolicy', 'no-referrer'); f.loading = 'eager';
  f.style.height = (known || 0) + 'px';
  let sk = el.querySelector('.m-body-sk');
  if (known && sk) { sk.remove(); sk = null; }
  if (!known && !sk) { el.innerHTML = bodySk(); sk = el.querySelector('.m-body-sk'); }
  f.srcdoc = frameDoc(res, noImages, m.subject);
  const ready = () => {
    const d = f.contentDocument; if (f.dataset.up || !d || !d.body || !d.body.childNodes.length) return;
    f.dataset.up = '1';
    nativeBody(d, f, m.id);
    let wide = 0, zoom = null, ratio = 1, natural = 0, shrunk = [];
    // Mail built wider than the pane is scaled down, so nothing clips, rewraps or scrolls sideways. A wide table
    // shrinks by itself (the text around it keeps its size); anything else still too wide scales the whole message.
    const fit = () => {
      const b = d.body, W = f.clientWidth; if (!W) return;
      if (W !== wide) { wide = W; ratio = 1; natural = 0; b.style.width = ''; b.style.transform = ''; shrunk.forEach((t) => { t.style.zoom = ''; }); shrunk = []; }
      if (!b.style.width && b.scrollWidth > W + 1) {
        for (const t of d.querySelectorAll('table')) {
          if (t.style.zoom || t.parentElement.closest('table')) continue;
          const room = t.parentElement.clientWidth, tw = Math.max(t.scrollWidth, t.offsetWidth);
          if (room && tw > room + 1) { t.style.zoom = room / tw; shrunk.push(t); ratio = Math.min(ratio, room / tw); natural = Math.max(natural, tw + W - room); }
        }
      }
      let w = parseFloat(b.style.width) || 0;
      const need = Math.max(b.scrollWidth, w);
      if (need > W + 1 && need !== w) { w = need; b.style.width = w + 'px'; b.style.transform = `scale(${W / w})`; ratio = Math.min(ratio, W / w); natural = Math.max(natural, w); }
      const h = Math.min(Math.ceil(b.getBoundingClientRect().height) + 1, 40000);
      f.style.height = h + 'px';
      HEIGHTS.set(m.id + ':' + el.clientWidth + ':' + document.documentElement.dataset.theme, h); keepHeights();
      const scaled = ratio < 0.97;
      if (scaled && !zoom) { zoom = document.createElement('button'); zoom.type = 'button'; zoom.className = 'm-zoom'; zoom.innerHTML = `${ic('search', 'xs')}Scaled to fit · View original`; zoom.onclick = () => zoomBody(m, res, noImages, Math.ceil(natural)); el.appendChild(zoom); }
      if (!scaled && zoom) { zoom.remove(); zoom = null; }
    };
    if (sk) sk.remove();
    fit(); try { new ResizeObserver(fit).observe(d.body); new ResizeObserver(fit).observe(el); } catch (e) {}
    el.dataset.ready = '1';
    $$('img', d).forEach((im) => { if (!im.complete) im.addEventListener('load', fit, { once: true }); });
    d.addEventListener('toggle', fit, true);
    f.classList.add('in'); revealReader(); if (MAIL.open && MAIL.open.toLatest) { scrollToLatest(); MAIL.open.toLatest = false; }
  };
  // The words are there well before the last picture has loaded: show them then, not at the load event.
  const early = () => { if (f.dataset.up || !f.isConnected) return; const d = f.contentDocument; if (d && d.readyState !== 'loading' && d.body && d.body.childNodes.length) ready(); else requestAnimationFrame(early); };
  f.onload = ready;
  el.appendChild(f);
  requestAnimationFrame(early);
}
function zoomBody(m, res, noImages, width) {
  openDialog({ title: 'Original size', cls: 'zoom-dlg', body: '<div class="zoom-box"></div>', onMount: (dlg) => {
    const box = (dlg && dlg.querySelector ? dlg : document).querySelector('.zoom-box'); if (!box) return;
    const f = document.createElement('iframe');
    f.title = 'Message at original size'; f.setAttribute('sandbox', 'allow-same-origin allow-popups allow-popups-to-escape-sandbox'); f.setAttribute('referrerpolicy', 'no-referrer');
    f.style.width = width + 'px'; f.srcdoc = frameDoc(res, noImages, m.subject);
    f.onload = () => { const d = f.contentDocument; if (!d) return; d.documentElement.classList.add('paper'); const h = () => { f.style.height = Math.ceil(d.body.getBoundingClientRect().height) + 'px'; }; h(); $$('img', d).forEach((im) => im.addEventListener('load', h, { once: true })); };
    box.appendChild(f);
  } });
}
// Make an HTML email sit in the pane like Letter's own text: no gray page wrapper behind it, the design aligned to the
// left edge with the sender's name, and in dark mode a designed email on its own clean white card. Only presentation
// changes; the message is untouched.
function nativeBody(d, f, id) {
  try {
    const win = d.defaultView, root = d.documentElement;
    const lum = (c) => { const m = /rgba?\((\d+),\s*(\d+),\s*(\d+)(?:,\s*([\d.]+))?/.exec(c || ''); if (!m || (m[4] !== undefined && +m[4] === 0)) return null; return (0.299 * m[1] + 0.587 * m[2] + 0.114 * m[3]) / 255; };
    const designed = !!d.querySelector('[bgcolor],[background],table[width],[style*="background-image"],[style*="url("]');
    if (!designed) root.classList.add('simple');
    const dark = document.documentElement.dataset.theme !== 'light';
    let ownDark = false;
    if (designed) {
      const W = d.body.clientWidth || 1;
      // Outer wrappers: full-width elements in the first few levels lose a plain light-gray/white page background
      const walk = (el, depth) => {
        if (!el || depth > 5) return;
        for (const c of el.children) {
          if (!(c instanceof win.HTMLElement)) continue;
          const l = lum(win.getComputedStyle(c).backgroundColor);
          if (c.offsetWidth < W * 0.94) {
            // the email's own column: put it on the left edge instead of centered in the pane
            if (/^(TABLE|DIV|CENTER)$/.test(c.tagName) && c.offsetWidth > 120) { c.style.marginLeft = '0'; c.style.marginRight = 'auto'; if (c.getAttribute('align') === 'center') c.setAttribute('align', 'left'); const p = c.parentElement; if (p && p.getAttribute && p.getAttribute('align') === 'center') p.setAttribute('align', 'left'); if (p && win.getComputedStyle(p).textAlign === 'center') p.style.textAlign = 'left'; }
            continue;
          }
          if (l !== null && l < 0.25) ownDark = true;
          if (l !== null && l > 0.86) { c.style.backgroundColor = 'transparent'; c.removeAttribute('bgcolor'); }
          if (c.tagName === 'CENTER') c.style.textAlign = 'left';
          if (c.getAttribute('align') === 'center') c.setAttribute('align', 'left');
          walk(c, depth + 1);
        }
      };
      for (const x of [root, d.body]) { const l = lum(win.getComputedStyle(x).backgroundColor); if (l !== null && l < 0.25) ownDark = true; }
      if (!ownDark) for (const x of [root, d.body]) { x.removeAttribute('bgcolor'); x.style.backgroundColor = 'transparent'; }
      walk(d.body, 0);
    }
    if (!dark) return;
    if (designed) {
      if (ownDark) return;
      const orig = S.cfg.darkMail !== 'invert' || (R.ORIGINAL && R.ORIGINAL.has(id));
      if (orig) { root.classList.add('paper'); f.classList.add('paper'); } else root.classList.add('inv');
    } else {
      // Plain mail keeps Letter's dark page: colors picked for a white page would vanish on it.
      for (const el of d.body.querySelectorAll('[style],font[color]')) {
        const l = el.style.color || el.hasAttribute('color') ? lum(win.getComputedStyle(el).color) : null;
        if (l !== null && l < 0.45) { el.style.color = 'inherit'; el.removeAttribute('color'); }
        const bg = el.style.backgroundColor ? lum(win.getComputedStyle(el).backgroundColor) : null;
        if (bg !== null && bg > 0.75) el.style.backgroundColor = 'transparent';
      }
    }
  } catch (e) {}
}
// Image attachments: a small preview fades into the box that was reserved for it (no jump).
async function thumbs(at, m) {
  for (const box of $$('.th[data-thumb="1"]', at)) {
    const btn = box.closest('.att').querySelector('[data-att]');
    try {
      const r = await R.mailApi('attachment', { id: m.id, att: btn.dataset.att });
      const im = new Image(); im.alt = '';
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
const isDraftId = (id) => String(id).startsWith('d:');
// Letter's drafts live in Letter, so they move here rather than at Gmail or Outlook.
async function moveDrafts(ids, move, quiet) {
  const status = { trash: 'trashed', archive: 'archived', inbox: 'draft' }[move]; if (!status) return;
  const before = MAIL.list.filter((m) => ids.includes(m.id) && m._draft).map((m) => ({ id: m._draft.id, was: m._draft.status === 'scheduled' ? 'draft' : m._draft.status }));
  const uuids = ids.map((i) => i.slice(2));
  uuids.forEach((i) => R.dropCompose(i));
  dropRows((m) => ids.includes(m.id));
  const after = () => { CACHE.clear(); loadCounts().then(R.renderSide); };
  try {
    await R.D.setDraftStatus(uuids, status); after();
    if (quiet) return;
    const many = uuids.length > 1, what = many ? `${uuids.length} drafts` : 'Draft';
    toast(status === 'draft' ? `${what} moved back to Drafts` : status === 'trashed' ? `${what} moved to Trash` : `${what} archived`, async () => {
      try { for (const x of before) await R.D.setDraftStatus([x.id], x.was); } catch (e) { fail(e, 'Couldn’t undo that'); }
      after(); fetchList();
    });
  } catch (e) { fail(e, 'Couldn’t move the draft'); after(); fetchList(); }
}
async function deleteDrafts(ids) {
  const uuids = ids.map((i) => i.slice(2));
  uuids.forEach((i) => R.dropCompose(i));
  dropRows((m) => ids.includes(m.id));
  try { for (const i of uuids) await R.D.deleteDraft(i); }
  catch (e) { fail(e, 'Couldn’t delete that draft'); fetchList(); }
  CACHE.clear(); loadCounts().then(R.renderSide);
}
async function modify(ids, change, opts = {}) {
  const drafts = ids.filter(isDraftId);
  if (drafts.length) { ids = ids.filter((i) => !isDraftId(i)); if (change.move) await moveDrafts(drafts, change.move, opts.quiet || ids.length > 0); }
  if (!ids.length) return;
  // The rows as they are now, from wherever Letter has them (an Undo acts on rows that have already left the list).
  const have = new Map([...SEEN.values(), ...(S.idx || []), ...((MAIL.open && MAIL.open.msgs) || []), ...MAIL.list].map((m) => [m.id, m]));
  const touched = ids.map((id) => have.get(id)).filter(Boolean).map((m) => ({ ...m }));
  let finished = () => {};
  SEEN.clear(); for (const m of touched) SEEN.set(m.id, changed(m, change));
  const apply = (m) => {
    if ('read' in change) m.is_read = change.read; if ('starred' in change) m.is_starred = change.starred; if (change.move) m.folder = change.move;
    if (change.addLabels || change.removeLabels) m.labels = [...new Set([...(m.labels || []).filter((l) => !(change.removeLabels || []).includes(l)), ...(change.addLabels || [])])];
  };
  MAIL.list.forEach((m) => { if (ids.includes(m.id)) apply(m); });
  for (const [key, rows] of CACHE) {
    const [folder, , , qs] = key.split('|');
    CACHE.set(key, rows.map((m) => (ids.includes(m.id) ? changed(m, change) : m)).filter((m) => !ids.includes(m.id) || !change.move || qs || folder === m.folder || folder === 'all' || (folder === 'starred' && m.folder !== 'trash' && m.folder !== 'spam')));
  }
  if (MAIL.open && MAIL.open.msgs) MAIL.open.msgs.forEach((m) => { if (ids.includes(m.id)) apply(m); });
  if ((change.move || (MAIL.label && change.removeLabels)) && !opts.keepOpen) {
    const leaving = MAIL.threads.findIndex((t) => t.ids.some((i) => ids.includes(i)));
    MAIL.list = MAIL.list.filter((m) => !ids.includes(m.id) || keepsIn(m));
    MAIL.threads = threadsOf(MAIL.list);
    if (MAIL.open && MAIL.open.msgs && MAIL.open.msgs.every((m) => ids.includes(m.id))) {
      const next = MAIL.threads[Math.min(leaving, MAIL.threads.length - 1)];
      MAIL.open = null;
      if (next && paneOn() && opts.advance !== false) { MAIL.sel = MAIL.threads.indexOf(next); }
    }
  } else MAIL.threads = threadsOf(MAIL.list);
  // Counts move in the same instant as the list.
  const known = new Set((S.idx || []).map((m) => m.id));
  S.idx = (S.idx || []).map((m) => (ids.includes(m.id) ? changed(m, change) : m)).concat(touched.filter((m) => !known.has(m.id)).map((m) => changed(m, change)));
  countSeq++; recount(); R.renderSide();
  if (MAIL.open) { paint(true); (change.addLabels || change.removeLabels) ? paintReader() : refreshBar(); } else paint();
  for (const id of ids) PENDING.set(id, [...(PENDING.get(id) || []), change]);
  // Kept a few seconds past the answer: a read that began before it may still be on its way.
  const settle = (after) => setTimeout(() => { for (const id of ids) { const left = (PENDING.get(id) || []).filter((p) => p !== change); left.length ? PENDING.set(id, left) : PENDING.delete(id); } }, after);
  // Say so (with Undo) at once; if the provider refuses, the message below replaces it.
  if (opts.onDone) finished = opts.onDone;
  if (!opts.quiet && change.move) {
    const verb = { archive: 'Archived', trash: 'Moved to Trash', inbox: 'Moved to Inbox', spam: 'Marked as spam' }[change.move];
    const n = new Set(touched.map((m) => m.account_id + '|' + m.thread_key)).size;
    // Undo puts every message back in the folder it came from, after the move itself has finished.
    const back = {}; touched.forEach((m) => { if (m.folder !== change.move) (back[m.folder] = back[m.folder] || []).push(m.id); });
    const done = new Promise((r) => { finished = r; });
    toast(n > 1 ? `${verb} ${n} conversations` : verb, Object.keys(back).length ? () => done.then(() => Promise.all(Object.entries(back).map(([f, list]) => modify(list, { move: f }, { quiet: true, advance: false })))).then(fetchList) : null);
  }
  try {
    const body = { ...(('read' in change) ? { read: change.read } : {}), ...(('starred' in change) ? { starred: change.starred } : {}), ...(change.move ? { move: change.move } : {}), ...(change.addLabels ? { add_labels: change.addLabels } : {}), ...(change.removeLabels ? { remove_labels: change.removeLabels } : {}) };
    const r = { failed: [] };
    for (let i = 0; i < ids.length; i += 100) { const part = await R.mailApi('modify', { ids: ids.slice(i, i + 100), ...body }); r.failed.push(...((part && part.failed) || [])); }
    if (r.failed && r.failed.length) {
      const reauth = r.failed.some((f) => f.error === 'reauth');
      toast(reauth ? 'An account needs you to sign in again before Letter can change its mail.' : `${r.failed.length} message${r.failed.length === 1 ? '' : 's'} couldn’t be changed. Letter will re-sync them.`);
      fetchList(); loadCounts().then(R.renderSide);
    }
    const bad = new Set(r.failed.map((f) => f.id)); R.store.patch(ids.filter((id) => !bad.has(id)), (m) => changed(m, change));
    settle(r.failed && r.failed.length ? 0 : 4000);
    finished();
  } catch (e) {
    settle(0); finished();
    // Put Letter's copy back the way the provider has it.
    fail(e, 'Couldn’t change that in ' + (S.accounts.length > 1 ? 'your mail account' : provName(S.accounts[0])));
    fetchList(); loadCounts().then(R.renderSide);
  }
}
function keepsIn(m) {
  const f = MAIL.q ? 'all' : MAIL.folder;
  if (MAIL.label) { const pids = pidsOf(folderName()); if (!(m.labels || []).some((x) => pids.has(x))) return false; }
  if (f === 'starred') return m.is_starred && m.folder !== 'trash' && m.folder !== 'spam';
  if (f === 'all') return m.folder !== 'trash' && m.folder !== 'spam';
  if (f === 'snoozed') return false;
  return m.folder === f;
}
// A subject written by a machine, as a person would read it. The original stays in the row's tooltip.
function cleanSubj(s) {
  const raw = String(s || '');
  let x = raw.replace(/=\?([\w-]+)\?([bq])\?(.*?)\?=(\s+(?==\?))?/gi, (all, set, how, t) => {
    try { return new TextDecoder(set).decode(Uint8Array.from(/b/i.test(how) ? atob(t) : t.replace(/_/g, ' ').replace(/=([0-9A-F]{2})/gi, (_, h) => String.fromCharCode(parseInt(h, 16))), (c) => c.charCodeAt(0))); } catch (e) { return all; }
  });
  x = x.replace(/\s*[\[(]\s*(?:ref|case|tkt|msgid)\s*[:#][^\])]*[\])]\s*/gi, ' ').replace(/^((?:re|fwd?):\s*)(?:(?:re|fwd?):\s*)+/i, '$1');
  // STATEMENT_READY becomes "Statement ready".
  x = x.replace(/^[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+\b/, (w) => { const t = w.replace(/_/g, ' ').toLowerCase(); return t[0].toUpperCase() + t.slice(1); });
  return x.replace(/\s+/g, ' ').trim() || raw;
}
R.cleanSubj = cleanSubj;
// A subject as lists show it: readable, and without the code in it.
R.listSubj = (m) => R.maskCode(cleanSubj(m.subject || ''), m);
// The preview line: no repeat of the subject or sender, no image names, no signature, money written as money.
function cleanSnip(m, subj) {
  // Invisible padding senders add to hide text, and image names that leak into the preview.
  let x = String(m.snippet || '').replace(/&(zwnj|zwj|shy|#8203|#847);/gi, '').replace(/[\u00AD\u034F\u061C\u115F\u1160\u17B4\u17B5\u180E\u200B-\u200F\u2028-\u202E\u2060-\u206F\u3164\uFEFF\uFFA0]/g, '')
    .replace(/\[(image|cid):[^\]]*\]/gi, '').replace(/\b[\w]+([-_][\w]+)*[-_](logo|icon|header|banner|spacer)([-_][\w]+)*(\.(png|jpe?g|gif|svg))?\b/gi, '').replace(/\s+/g, ' ').trim();
  x = money(x);
  // A forward's preview starts with the phone signature and the forwarding header: say who it came from instead.
  x = x.replace(/^Sent from my [\w]+(?: [A-Z]\w+)?\.?\s*(?=Begin forwarded|-{3}|$)/i, '');
  const fw = /^(?:Begin forwarded message:|-{3,} ?Forwarded message ?-{3,})\s*(?:From:\s*([^<\n]{1,60}?)\s*(?:<|Date:|Sent:|$))?/i.exec(x);
  if (fw) {
    // Words that follow the forwarded header fill the rest of the line.
    const to = /\bTo:\s*(?:[^<>]{0,60}<[^<>]*>|\S+@\S+)\s*/i.exec(x), rest = to ? x.slice(to.index + to[0].length).trim() : '';
    x = (fw[1] ? 'Forwarded from ' + fw[1].replace(/^['"](.*?)['"]/, '$1').replace(/^['"]|['"]$/g, '') : 'Forwarded message') + (rest.length > 3 ? ': ' + rest : '');
  }
  // "Acme Logo" or "Trump Store Logo COLLECTIONS…": a picture's description, not words from the message.
  const names = [m.from_name, String(m.from_name || '').split(' ')[0], orgOf(String(m.from_email || '').split('@')[1] || '.').split('.')[0]].filter((n) => n && n.length > 2);
  for (const n of names) x = x.replace(new RegExp('^' + n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '[\\s-]*logo\\b\\s*', 'i'), '');
  x = x.replace(/^(?:[A-Z][\w.&'’]* ){0,3}(?:logo|Logo)(?=\s+[A-Z]|$)\s*/, '');
  // Where the signature starts, the preview ends.
  x = x.replace(/(^|\s)(--|—\s*Sent from my \w+|Sent from my \w+)(\s.*)?$/, '').trim();
  const strip = (h) => { h = money(String(h || '').trim()); if (h.length > 3 && x.toLowerCase().startsWith(h.toLowerCase())) x = x.slice(h.length).replace(/^[\s:\-–—|·,.!]+/, ''); };
  const bare = String(subj || '').replace(/^((re|fwd?):\s*)+/i, '');
  strip(subj); strip(bare); strip(m.from_name); strip(subj); strip(bare);
  // Addresses of pages mean nothing in a preview; a line said twice is said once; "$2000" after "$20.00" is the same money.
  x = x.replace(/\bhttps?:\/\/\S+|\b[a-z0-9-]+\.supabase\.co\S*/gi, '').replace(/\s+/g, ' ').trim();
  const all = x; x = x.replace(/\$(\d[\d,]*?)(\d\d)(?![\d.,])/g, (m0, a, c) => (all.includes(`$${a}.${c}`) ? `$${a}.${c}` : m0));
  x = x.replace(/^(.{3,80}?)(?:[.!]?\s+\1)+(?=[\s.!]|$)/, '$1').trim();
  x = x.replace(/\.\.\.$|…$/, '').trim();
  if (!x) return /^\s*fwd?:/i.test(subj || '') ? 'Forwarded message' : m.has_attachments ? 'Sent an attachment' : '';
  return String(m.snippet || '').length >= 180 ? x + '…' : x;   // the provider cut it off mid-sentence
}
// "$ 38 . 50" (a table of cells in the message) reads as "$38.50".
const money = (s) => s.replace(/\$\s+(?=\d)/g, '$').replace(/(\$\d[\d,]*)\s*\.\s+(\d{2})\b/g, '$1.$2').replace(/(\$\d[\d,]*)\s+\.\s*(\d{2})\b/g, '$1.$2');
// Some senders leave the $ out of the subject ("refunded you 50.81") though the message has it.
function fixMoney(subject, snippet) {
  const body = money(String(snippet || ''));
  return money(subject).replace(/(^|\s)(\d[\d,]*\.\d{2})(?=\s|$|[.!,])/g, (all, sp, n) => (body.includes('$' + n) ? sp + '$' + n : all));
}
// Row time follows its date header: Today and Yesterday show the time, this week the day, older the date.
function rowWhen(iso) {
  const g = groupOf(iso), d = new Date(iso);
  if (g === 'Today' || g === 'Yesterday') return R.fmtTime(iso);
  // A bare weekday name is ambiguous: anything before yesterday shows its date (the full time is in the tooltip).
  return d.toLocaleDateString([], { month: 'short', day: 'numeric', ...(d.getFullYear() === new Date().getFullYear() ? {} : { year: 'numeric' }) });
}
function labelsOn(t) { return (t.labels || []).map((pid) => S.labels.find((l) => l.account_id === t.account_id && l.provider_id === pid && l.kind === 'user')).filter(Boolean); }
const threadByKey = (k) => MAIL.threads.find((t) => t.key === k);
const idsOf = (k) => { const t = threadByKey(k); if (t) return t.ids; if (MAIL.open && MAIL.open.key === k && MAIL.open.msgs) return MAIL.open.msgs.map((m) => m.id); return []; };
// ---------- Folders ----------
// A folder is a Gmail label or an Outlook category underneath, the same data as before. Mail sits in one folder at a
// time: moving it in takes it out of the Inbox and out of any other folder. Undo puts back exactly what was there.
const msgsOf = (ids) => { const all = [...MAIL.list, ...((MAIL.open && MAIL.open.msgs) || [])]; return ids.map((id) => all.find((m) => m.id === id)).filter((m) => m && !m._draft); };
const folderNames = () => [...new Map(S.labels.filter((l) => l.kind === 'user').map((l) => [l.name.toLowerCase(), l.name])).values()].sort((a, b) => a.localeCompare(b));
R.folderNames = folderNames;
const userPids = (aid) => new Set(S.labels.filter((l) => l.account_id === aid && l.kind === 'user').map((l) => l.provider_id));
const convCount = (ms) => new Set(ms.map((m) => m.account_id + '|' + m.thread_key)).size;
// Runs changes that differ from message to message, grouped so each group is one request.
async function applyEach(ms, changeFor, opts) {
  const groups = new Map();
  for (const m of ms) { const c = changeFor(m); if (!c) continue; const k = JSON.stringify(c); if (!groups.has(k)) groups.set(k, { c, ids: [] }); groups.get(k).ids.push(m.id); }
  await Promise.all([...groups.values()].map((g) => modify(g.ids, g.c, { quiet: true, ...opts })));
}
const putBack = (was) => applyEach(was, (w) => {
  const now = [...userPids(w.account_id)].filter((p) => !w.labels.includes(p));
  return { ...(w.folder === 'sent' ? {} : { move: w.folder }), addLabels: w.labels, removeLabels: now };
}, { advance: false }).then(() => { dropFolderCache(); return fetchList(); });
const dropFolderCache = () => { for (const k of [...CACHE.keys()]) if (k.split('|')[2]) CACHE.delete(k); };
async function moveToFolder(ids, name) {
  const ms = msgsOf(ids); if (!ms.length) return;
  const skipped = [], target = {};
  for (const aid of new Set(ms.map((m) => m.account_id))) {
    let l = S.labels.find((x) => x.account_id === aid && x.kind === 'user' && x.name.toLowerCase() === name.toLowerCase());
    // The folder is made in this account the first time mail from it is moved in.
    if (!l) { try { l = await R.mailApi('create_label', { account_id: aid, name }); S.labels.push(l); } catch (e) { skipped.push(aid); continue; } }
    target[aid] = l.provider_id;
  }
  const go = ms.filter((m) => target[m.account_id]);
  if (go.length) {
    const was = go.map((m) => ({ id: m.id, account_id: m.account_id, folder: m.folder, labels: [...(m.labels || [])] }));
    SEL.clear();
    const done = applyEach(go, (m) => {
      const pid = target[m.account_id], others = (m.labels || []).filter((p) => p !== pid && userPids(m.account_id).has(p));
      return { addLabels: [pid], ...(others.length ? { removeLabels: others } : {}), ...(['inbox', 'trash', 'spam'].includes(m.folder) ? { move: 'archive' } : {}) };
    }, {});
    const n = convCount(go);
    toast(`Moved ${n > 1 ? n + ' conversations ' : ''}to ${leafOf(name)}`, () => done.then(() => putBack(was)), { icon: 'folder' });
    await done; dropFolderCache();
  }
  if (skipped.length) toast(`Couldn’t make “${name}” in ${skipped.map((a) => (acctOf(a) || {}).email).join(', ')}, so that mail was left where it was.`, { err: true });
}
R.moveToFolder = moveToFolder;
// Out of the folder, and otherwise left alone: it stays in Archive (or wherever else it is).
async function takeOut(ids, name) {
  const pids = pidsOf(name), ms = msgsOf(ids).filter((m) => (m.labels || []).some((p) => pids.has(p))); if (!ms.length) return;
  const was = ms.map((m) => ({ id: m.id, account_id: m.account_id, folder: m.folder, labels: [...(m.labels || [])] }));
  const done = applyEach(ms, (m) => ({ removeLabels: m.labels.filter((p) => pids.has(p)) }), {});
  toast(`Taken out of ${leafOf(name)}${ms.every((m) => m.folder === 'archive' || m.folder === 'sent') ? '. It’s in Archive.' : ''}`, () => done.then(() => putBack(was)));
  await done; dropFolderCache();
}
// Back to the Inbox. From inside a folder, that also takes it out of the folder.
async function toInbox(ids, opts = {}) {
  const pids = MAIL.label ? pidsOf(folderName()) : null, ms = pids ? msgsOf(ids) : [];
  if (!ms.some((m) => (m.labels || []).some((p) => pids.has(p)))) return modify(ids, { move: 'inbox' }, opts);
  const was = ms.map((m) => ({ id: m.id, account_id: m.account_id, folder: m.folder, labels: [...(m.labels || [])] }));
  const done = applyEach(ms, (m) => { const out = (m.labels || []).filter((p) => pids.has(p)), move = m.folder !== 'sent' && m.folder !== 'inbox'; return out.length || move ? { ...(out.length ? { removeLabels: out } : {}), ...(move ? { move: 'inbox' } : {}) } : null; }, opts);
  const n = convCount(ms);
  toast(`Moved ${n > 1 ? n + ' conversations ' : ''}to Inbox`, () => done.then(() => putBack(was)));
  await done; dropFolderCache();
}
function moveMenu(at, ids, back) {
  const ms = msgsOf(ids); if (!ms.length) return;
  const all = (f) => ms.every((m) => m.folder === f), sent = all('sent'), names = folderNames();
  const inFolder = (n) => { const pids = pidsOf(n); return ms.every((m) => m.folder === 'sent' && ms.length > 1 || (m.labels || []).some((p) => pids.has(p))) && ms.some((m) => (m.labels || []).some((p) => pids.has(p))); };
  const boxes = [['inbox', 'Inbox', 'inbox'], ['archive', 'Archive', 'archive'], ['spam', 'Spam', 'spam'], ['trash', 'Trash', 'trash']].filter(([f]) => !sent || f === 'trash');
  openMenu(at, [back && { label: 'Back', icon: 'chevL', run: back }, { head: 'Move to' },
    ...boxes.map(([f, l, i]) => ({ label: l, icon: i, disabled: all(f) && !(f === 'inbox' && MAIL.label), run: () => { SEL.clear(); return f === 'inbox' ? toInbox(ids) : modify(ids, { move: f }); } })),
    { sep: 1 }, ...names.map((nm) => ({ label: pathOf(nm), icon: 'folder', check: inFolder(nm), run: () => (inFolder(nm) ? takeOut(ids, nm) : moveToFolder(ids, nm)) })),
    { label: 'New folder…', icon: 'plus', run: () => R.newFolder((name) => moveToFolder(ids, name)) }], { filter: names.length > 6 ? 'Find a folder…' : false });
}
const pickedIds = () => MAIL.threads.filter((t) => SEL.has(t.key)).flatMap((t) => t.ids);
function pick(k, range) {
  if (range && lastPick && lastPick !== k) {
    const a = MAIL.threads.findIndex((t) => t.key === lastPick), b = MAIL.threads.findIndex((t) => t.key === k);
    if (a >= 0 && b >= 0) { const on = !SEL.has(k); MAIL.threads.slice(Math.min(a, b), Math.max(a, b) + 1).forEach((t) => (on ? SEL.add(t.key) : SEL.delete(t.key))); lastPick = k; return paint(true); }
  }
  SEL.has(k) ? SEL.delete(k) : SEL.add(k); lastPick = k; paint(true);
}
function bulkMenu(b) {
  const ids = pickedIds(), back = () => bulkMenu(b);
  const mark = (read) => { const list = msgsOf(ids).filter((x) => x.is_read !== read).map((x) => x.id); toast(read ? 'Marked as read' : 'Marked as unread', () => modify(list, { read: !read }, { quiet: true })); modify(list, { read }); };
  openMenu(b, [{ label: 'Mark as read', icon: 'mailOpen', run: () => mark(true) }, { label: 'Mark as unread', icon: 'unread', run: () => mark(false) }, { label: 'Move to…', icon: 'moveTo', hint: 'v', run: () => moveMenu(b, ids, back) }, { sep: 1 }, { label: 'Mark as spam', icon: 'spam', hint: '!', run: () => bulk('spam') },
    { label: 'Unsubscribe', icon: 'mailX', disabled: !msgsOf(ids).some((m) => m.list_unsub), run: () => R.X.unsubscribeMany(msgsOf(ids), () => { SEL.clear(); paint(true); }) },
    { label: 'Block senders', icon: 'ban', run: () => { const em = [...new Set(msgsOf(ids).map((m) => m.from_email.toLowerCase()))]; SEL.clear(); em.forEach((x) => R.X.block(x)); } }]);
}
// Everything in this view, including what hasn't been loaded yet.
async function pickEvery(b) {
  b.textContent = 'Selecting…';
  while (!MAIL.q && moreOnServer()) await R.store.older(MAIL, MAIL.label ? labelPids(MAIL.label) : null);
  if (moreOnServer()) MAIL.allKey = viewKeyOf(MAIL);
  await showList();
  MAIL.threads.forEach((t) => SEL.add(t.key)); paint(true);
}
function bulk(act, at) {
  const ids = pickedIds(); if (!ids.length) return;
  const ts = MAIL.threads.filter((t) => SEL.has(t.key));
  const done = () => { SEL.clear(); };
  if (act === 'inbox') { done(); return toInbox(ids, { advance: false }); }
  if (act === 'archive' || act === 'trash' || act === 'spam') { done(); return modify(ids, { move: act }, { advance: false }); }
  const rows = msgsOf(ids), count = `${ts.length} conversation${ts.length === 1 ? '' : 's'}`;
  if (act === 'read') {
    const on = ts.some((t) => t.unread), changedIds = rows.filter((m) => m.is_read !== on).map((m) => m.id);
    toast(`Marked ${count} as ${on ? 'read' : 'unread'}`, () => modify(changedIds, { read: !on }, { quiet: true }));
    return modify(changedIds, { read: on });
  }
  if (act === 'star') {
    const on = !ts.every((t) => t.starred), changedIds = on ? ts.filter((t) => !t.starred).map((t) => t.ids[t.ids.length - 1]) : rows.filter((m) => m.is_starred).map((m) => m.id);
    toast(`${on ? 'Starred' : 'Unstarred'} ${count}`, () => modify(changedIds, { starred: !on }, { quiet: true }));
    return modify(changedIds, { starred: on });
  }
  if (act === 'snooze') return snoozeMenu(at, ids, done);
  if (act === 'move') return moveMenu(at, ids);
  if (act === 'notspam') { done(); return R.X.notSpam(ids); }
  if (act === 'forever') return forever(ids);
}
R.MAIL_SEL = SEL;
function snoozeMenu(at, ids, after) {
  const opt = ([label, t]) => ({ label, sub: dayTime(t), icon: 'snooze', run: () => { after && after(); snooze(ids, t); } });
  openMenu(at, [{ head: 'Snooze until' }, ...R.laterTimes().map(opt), { sep: true }, { label: 'Pick a date and time…', icon: 'cal', run: () => pickSnooze(ids, after) }]);
}
async function snooze(ids, t) {
  ids = ids.filter((i) => !isDraftId(i)); if (!ids.length) return;
  try {
    await R.D.snooze(ids, t.toISOString());
    MAIL.list = MAIL.list.filter((m) => !ids.includes(m.id) || MAIL.folder !== 'inbox'); MAIL.threads = threadsOf(MAIL.list);
    if (MAIL.open && MAIL.open.msgs && MAIL.open.msgs.some((m) => ids.includes(m.id))) MAIL.open = null;
    paint(); loadCounts().then(R.renderSide);
    toast(`Snoozed until ${dayTime(t)}`, () => R.D.snooze(ids, null).then(fetchList));
  } catch (e) { fail(e, 'Couldn’t snooze'); }
}
function pickSnooze(ids, after) {
  const x = new Date(Date.now() + 864e5); x.setHours(8, 0, 0, 0);
  const v = new Date(x.getTime() - x.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
  openDialog({ title: 'Snooze until', body: `<p class="dlg-note">The conversation leaves your Inbox in Letter and comes back at this time. Gmail and Outlook still show it in their own apps.</p><input class="inp" type="datetime-local" id="snz-at" value="${v}" min="${v.slice(0, 10)}T00:00">`,
    foot: '<button class="btn ghost" data-cancel>Cancel</button><button class="btn primary" data-ok>Snooze</button>',
    onMount: (dl, close) => { dl.querySelector('[data-ok]').onclick = () => { const t = new Date(dl.querySelector('#snz-at').value); if (isNaN(t) || t < new Date()) return toast('Pick a time in the future'); close(); after && after(); snooze(ids, t); }; } });
}
async function syncNow(accountId) {
  if (S.syncing) return; S.syncing = true; toolbar();
  try {
    const r = await R.mailApi('sync', accountId ? { account_id: accountId } : {});
    await R.reloadAccounts(); await fetchList();
    const bad = (r.results || []).filter((x) => !x.ok);
    toast(bad.length ? `Sync finished with ${bad.length} problem${bad.length === 1 ? '' : 's'}: ${bad[0].error}` : 'Up to date');
  } catch (e) { fail(e, 'Couldn’t check for new mail'); }
  S.syncing = false; toolbar(); if (R.route.name === 'mail') paint(true);
}

// ---------- Delete forever and Empty Trash (Trash and Spam only) ----------
// Gmail only lets an app delete mail forever with full access to the mailbox, which Letter does not ask for.
// Outlook allows delete-forever with the access Letter already has. Gmail only does once you give that account more.
const canForever = (a) => !!a && (a.provider === 'outlook' || a.provider === 'imap' || (a.scopes || []).includes('https://mail.google.com/'));
function gmailForever(accts) {
  const many = accts.length > 1;
  openDialog({ title: 'Gmail needs one more permission', body: `<p>To delete mail forever, Google makes Letter ask for full access to the mailbox (“read, compose, send, and permanently delete”). Letter only uses it when you press Delete forever or Empty Trash, and assistants can’t use it.</p><p class="dlg-note">You’ll sign in to Google and can say no there. Each Gmail account is allowed separately. Without it, Gmail empties Trash and Spam by itself after 30 days.</p>`,
    foot: `<button class="btn ghost" data-cancel>Not now</button>${accts.map((a) => `<button class="btn ${many ? 'outline' : 'primary'}" data-allow="${a.id}">Allow ${many ? esc(a.email.split('@')[0]) : 'on Google'}</button>`).join('')}`,
    onMount: (d) => d.querySelectorAll('[data-allow]').forEach((b) => { b.onclick = async () => {
      b.disabled = true; b.textContent = 'Opening…';
      try { const r = await R.api('/oauth/start', { provider: 'gmail', account_id: b.dataset.allow, full_delete: true, return_to: location.origin + BASE }); location.assign(r.url); }
      catch (e) { b.disabled = false; b.textContent = 'Try again'; fail(e, 'Couldn’t open Google'); }
    }; }) });
}
function dropRows(test) {
  for (const [key, rows] of CACHE) CACHE.set(key, rows.filter((m) => !test(m)));
  MAIL.list = MAIL.list.filter((m) => !test(m)); MAIL.threads = threadsOf(MAIL.list); S.idx = (S.idx || []).filter((m) => !test(m));
  if (MAIL.open && MAIL.open.msgs && MAIL.open.msgs.some(test)) MAIL.open = null;
  countSeq++; recount(); SEL.clear(); R.renderSide(); paint();
}
function forever(ids) {
  const drafts = ids.filter(isDraftId), msgs = msgsOf(ids.filter((i) => !isDraftId(i)));
  if (!msgs.length) {
    if (!drafts.length) return;
    const many = drafts.length > 1;
    return R.confirmDialog({ title: many ? `Delete ${drafts.length} drafts forever?` : 'Delete this draft forever?', ok: 'Delete forever', text: 'It can’t be undone.', run: () => deleteDrafts(drafts) });
  }
  const can = msgs.filter((m) => canForever(acctOf(m.account_id))), gmail = msgs.length - can.length;
  if (!can.length) return gmailForever([...new Set(msgs.map((m) => m.account_id))].map(acctOf));
  const n = new Set(can.map((m) => m.account_id + '|' + m.thread_key)).size;
  R.confirmDialog({ title: `Delete ${n === 1 ? 'this conversation' : n + ' conversations'} forever?`, ok: 'Delete forever',
    text: `This removes ${n === 1 ? 'it' : 'them'} from your mail account for good. It can’t be undone.${gmail ? ' Gmail mail you haven’t allowed Letter to delete stays.' : ''}`,
    run: async () => {
      if (drafts.length) await deleteDrafts(drafts);
      const set = new Set(can.map((m) => m.id)); dropRows((m) => set.has(m.id));
      try { const r = { failed: 0 }, all = [...set]; for (let i = 0; i < all.length; i += 200) r.failed += (await R.mailApi('delete_forever', { ids: all.slice(i, i + 200) })).failed || 0; toast(r.failed ? `${r.failed} message${r.failed === 1 ? '' : 's'} couldn’t be deleted` : 'Deleted forever'); if (r.failed) fetchList(); }
      catch (e) { fail(e, 'Couldn’t delete that'); fetchList(); }
    } });
}
function emptyTrash() {
  const accts = S.accounts.filter((a) => (!MAIL.account || a.id === MAIL.account) && a.status !== 'reauth');
  // Only the accounts that actually have something in the Trash matter.
  const drafts = MAIL.list.filter((m) => m.folder === 'trash' && m._draft).map((m) => m.id);
  const held = new Set(MAIL.list.filter((m) => m.folder === 'trash' && !m._draft).map((m) => m.account_id));
  if (drafts.length && !held.size) return R.confirmDialog({ title: 'Empty the Trash?', ok: 'Empty Trash', text: 'The drafts here are deleted for good. It can’t be undone.', run: () => deleteDrafts(drafts) });
  const withMail = accts.filter((a) => held.has(a.id)), out = (withMail.length ? withMail : accts).filter(canForever), locked = withMail.filter((a) => !canForever(a));
  if (!out.length) return gmailForever(locked.length ? locked : accts.filter((a) => a.provider === 'gmail'));
  R.confirmDialog({ title: 'Empty the Trash?', ok: 'Empty Trash',
    text: `Everything in the Trash of ${out.map((a) => a.email).join(' and ')} is deleted for good, including mail older than what Letter shows. It can’t be undone.${locked.length ? ` ${locked.map((a) => a.email).join(' and ')} stays until you allow Letter to delete there.` : ''}`,
    run: async () => {
      if (drafts.length) await deleteDrafts(drafts);
      const set = new Set(out.map((a) => a.id)); dropRows((m) => set.has(m.account_id) && m.folder === 'trash');
      try {
        let r, n = 0; for (const a of out) { let i = 0; do { r = await R.mailApi('empty_trash', { account_id: a.id }); n += r.deleted || 0; } while (r.more && r.deleted && ++i < 20); }
        toast(`Deleted ${n} message${n === 1 ? '' : 's'} forever`);
      } catch (e) { fail(e, 'Couldn’t empty the Trash'); }
      await fetchList();
      if (locked.length) gmailForever(locked);
    } });
}

// ---------- The … menu in the reading pane: everything that isn't one of the four main actions ----------
function moreMenu(b) {
  const t = MAIL.open, h = openHead(); if (!t || !h) return;
  const ids = idsOf(t.key);
  const anyUnread = t.msgs.some((m) => !m.is_read), spam = h.folder === 'spam';
  const from = String(h.from_email || '').toLowerCase();
  const blocked = (S.senders || []).some((x) => x.kind === 'block' && x.address === from);
  openMenu(b, [
    { label: anyUnread ? 'Mark as read' : 'Mark as unread', icon: anyUnread ? 'mailOpen' : 'unread', hint: anyUnread ? 'Shift+I' : 'Shift+U', run: () => anyUnread ? modify(ids, { read: true }) : (MAIL.open = null, modify(ids.slice(-1), { read: false })) },
    { label: t.msgs.some((m) => m.is_starred) ? 'Unstar' : 'Star', icon: 'star', hint: 's', run: () => { const on = t.msgs.some((m) => m.is_starred); modify(on ? ids : ids.slice(-1), { starred: !on }); } },
    !['trash', 'spam', 'sent'].includes(h.folder) && { label: 'Snooze…', icon: 'snooze', hint: 'b', run: () => snoozeMenu(b, ids) },
    { label: 'Print', icon: 'printer', hint: '⌘P', run: () => R.printThread() },
    { label: 'Move to…', icon: 'moveTo', hint: 'v', run: () => moveMenu(b, ids, () => moreMenu(b)) },
    { sep: 1 },
    { label: 'Create a rule from this…', icon: 'filter', run: () => R.X.ruleDialog({ from: from }) },
    ...(R.P3 && R.X.isBulk(h) ? [{ label: 'Unsubscribe', icon: 'mailX', run: () => R.X.unsubscribe(t) }] : []),
    ...(R.P3 && h.folder === 'inbox' ? ['primary', 'updates', 'promotions'].filter((c) => c !== (h.category === 'social' ? 'promotions' : h.category || 'primary')).map((c) => ({ label: `Move to ${c[0].toUpperCase() + c.slice(1)}`, icon: c === 'primary' ? 'inbox' : c === 'updates' ? 'bell' : 'promo', run: () => setCategory(t.msgs.map((m) => m.id), c) })) : []),
    { sep: 1 },
    spam ? { label: 'Not spam', icon: 'shieldOk', run: () => R.X.notSpam(ids) } : { label: 'Report spam', icon: 'spam', hint: '!', run: () => modify(ids, { move: 'spam' }) },
    ...(R.P3 ? [blocked ? { label: 'Unblock ' + from, icon: 'ban', run: () => R.X.unblock(from) } : { label: 'Block sender', icon: 'ban', run: () => R.X.block(from) }] : []),
  ]);
}
// Moving a sender's mail between tabs is remembered for their next messages.
async function setCategory(ids, category) {
  try {
    const r = await R.mailApi('set_category', { ids, category });
    S.cfg = { ...S.cfg, categoryBySender: r.categoryBySender || S.cfg.categoryBySender }; R.saveLocal();
    toast(`Mail from ${r.senders.join(', ')} now goes to ${category[0].toUpperCase() + category.slice(1)}`, { icon: 'check' });
    await fetchList(); loadCounts().then(R.renderSide);
  } catch (e) { fail(e, 'Couldn’t move it'); }
}
R.modify = (ids, change, opts) => modify(ids, change, opts);
R.idsOf = (k) => idsOf(k);
R.msgsOf = (ids) => msgsOf(ids);
R.fetchList = () => fetchList();
R.loadCounts = () => loadCounts();
R.when = (t) => when(t);
R.fullWhen = (t) => fullWhen(t);

// ---------- Clicks ----------
async function onClick(e) {
  const segB = e.target.closest('[data-seg="mfilter"]');
  if (segB) { MAIL.filter = segB.dataset.v; MAIL.threads = threadsOf(MAIL.list); MAIL.sel = 0; return paint(true), toolbar(); }
  const b = e.target.closest('[data-m]');
  if (b) {
    const k = b.dataset.k, act = b.dataset.m;
    e.preventDefault(); e.stopPropagation();
    if (act === 'pick') return pick(k, e.shiftKey);
    if (act === 'pick-all') { const shown = MAIL.threads.slice(0, MAIL.limit), all = shown.every((t) => SEL.has(t.key)); all ? SEL.clear() : shown.forEach((t) => SEL.add(t.key)); return paint(true); }
    if (act === 'pick-every') return pickEvery(b);
    if (act === 'pick-none') { SEL.clear(); return paint(true); }
    if (act.startsWith('bulk-') && act !== 'bulk-more') return bulk(act.slice(5), b);
    if (act === 'search-remote') return searchRemote();
    if (act === 'save-search') return R.saveSearch(MAIL.q);
    if (act === 'search-anywhere') { const i = $('#tb-q'); const t = MAIL.q + ' in:anywhere'; if (i) i.value = t; return R.search(t); }
    if (act === 'forever') return forever(idsOf(k || (MAIL.open && MAIL.open.key)));
    if (act === 'empty-trash') return emptyTrash();
    if (act === 'empty-spam') return forever(MAIL.list.filter((x) => x.folder === 'spam').map((x) => x.id));
    if (act === 'more-rows') { MAIL.limit += PAGE; return paint(true); }
    if (act === 'move') return moveMenu(b, idsOf(k || (MAIL.open && MAIL.open.key)));
    if (act === 'unlabel') return takeOut(idsOf(MAIL.open.key), b.dataset.name);
    if (act === 'search-all') { MAIL.label = null; MAIL.folder = 'inbox'; const q0 = MAIL.q; MAIL.q = ''; return R.search(q0); }
    if (act === 'chip-filter') { MAIL.filter = b.dataset.v; MAIL.threads = threadsOf(MAIL.list); MAIL.sel = 0; return paint(true); }
    if (act === 'acct-menu') return openMenu(b, [{ head: 'Show mail from' }, { label: 'All accounts', icon: 'inbox', sub: `${S.accounts.length} accounts`, check: !MAIL.account, run: () => R.showMail({ folder: MAIL.label ? 'all' : MAIL.folder, account: null, label: MAIL.label, q: MAIL.q }) }, { sep: 1 }, ...S.accounts.map((a) => ({ label: R.accFull(a), prov: a, check: MAIL.account === a.id, run: () => R.showMail({ folder: MAIL.label ? 'all' : MAIL.folder, account: a.id, label: MAIL.label, q: MAIL.q }) })), { sep: 1 }, { label: 'Add account', icon: 'plus', run: () => R.addAccountDialog() }], { cls: 'acct-names' });
    if (act === 'chip-acct') return R.showMail({ folder: MAIL.label ? 'all' : MAIL.folder, account: b.dataset.id || null, label: MAIL.label, q: MAIL.q });
    if (act === 'inbox') return toInbox(idsOf(k || (MAIL.open && MAIL.open.key)));
    if (act === 'archive' || act === 'trash' || act === 'spam') return modify(idsOf(k || (MAIL.open && MAIL.open.key)), { move: act });
    if (act === 'star') { const t = threadByKey(k) || {}; const on = MAIL.open && MAIL.open.key === k && MAIL.open.msgs ? MAIL.open.msgs.some((m) => m.is_starred) : t.starred; const ids = idsOf(k); return modify(on ? ids : ids.slice(-1), { starred: !on }); }
    if (act === 'not-spam-row') return R.X.notSpam(idsOf(k));
    if (act === 'toggle-read') { const t = threadByKey(k); return modify(t.ids, { read: t.unread }); }
    if (act === 'read') return modify(idsOf(k), { read: true });
    if (act === 'unread') { const ids = idsOf(k); MAIL.open = null; return modify(ids.slice(-1), { read: false }); }
    if (act === 'snooze') return snoozeMenu(b, idsOf(k));
    if (act === 'close') { MAIL.open = null; history.replaceState(null, '', BASE + urlFor(MAIL)); return paint(); }
    if (act === 'earlier') { MAIL.open.all = true; return paintReader(); }
    if (act === 'latest') { MAIL.open.toLatest = true; scrollToLatest(); MAIL.open.toLatest = false; return; }
    if (act === 'expand') { MAIL.open.expanded.add(b.dataset.id); return paintReader(); }
    if (act === 'collapse') { if (MAIL.open.msgs.length > 1) { MAIL.open.expanded.delete(b.dataset.id); paintReader(); } return; }
    if (act === 'att') return downloadAtt(b.dataset.id, b.dataset.att);
    if (act === 'body-retry') { const m = MAIL.open.msgs.find((x) => x.id === b.dataset.id); const el = $('#b-' + m.id); el.innerHTML = bodySk(); delete el.dataset.ready; return loadBody(m); }
    if (act === 'sync') return syncNow();
    if (act === 'sync-one') return syncNow(b.dataset.id);
    if (act === 'show-waiting') { release(); countNow().then(R.renderSide); return showList(); }
    if (act === 'reconnect') return R.connectAccount(acctOf(b.dataset.id).provider, b.dataset.id);
    if (act === 'add') return R.connectAccount(b.dataset.p);
    if (act === 'retry') return fetchList();
    if (act === 'more') return moreMenu(b);
    if (act === 'cat') {
      MAIL.cat = b.dataset.v; MAIL.sel = 0; MAIL.threads = threadsOf(MAIL.list);
      if (HELD.size) { release(); countNow().then(R.renderSide); showList(); }
      // What you were reading stays open beside the new list.
      return paint(true);
    }
    if (act === 'not-spam') return R.X.notSpam(idsOf(k || MAIL.open.key));
    if (act === 'reply' || act === 'reply-all' || act === 'forward') { const h = [...MAIL.open.msgs].reverse().find((m) => m.folder !== 'drafts') || openHead(); return R.compose({ mode: act.replace('-', '_'), msg: h }); }
    if (act === 'reply-to') return R.compose({ mode: 'reply', msg: MAIL.open.msgs.find((m) => m.id === b.dataset.id) });
    if (act === 'msg-more') { const m = MAIL.open.msgs.find((x) => x.id === b.dataset.id); return openMenu(b, [{ label: 'Reply', icon: 'reply', run: () => R.compose({ mode: 'reply', msg: m }) }, hasOthers(m) && { label: 'Reply all', icon: 'replyAll', run: () => R.compose({ mode: 'reply_all', msg: m }) }, { label: 'Forward', icon: 'forward', run: () => R.compose({ mode: 'forward', msg: m }) }, { sep: 1 }, { label: 'Add sender to contacts', icon: 'contact', run: () => R.X.addContact(m.from_email, m.from_name) }, { label: 'Show original colors', icon: 'sun', disabled: document.documentElement.dataset.theme === 'light', run: () => { (R.ORIGINAL = R.ORIGINAL || new Set()).add(m.id); const el = $('#b-' + m.id); if (el) { el.innerHTML = bodySk(); delete el.dataset.ready; loadBody(m); } } }]); }
    if (act === 'att-shelf') return R.X.saveToShelf(b.dataset.id, b.dataset.att, b);
    if (act === 'unsubscribe') return R.X.unsubscribe(MAIL.open);
    if (act === 'bulk-more') return bulkMenu(b);
    return;
  }
  const row = e.target.closest('[data-open]');
  if (row && (e.metaKey || e.ctrlKey || e.shiftKey || SEL.size)) { e.preventDefault(); return pick(row.dataset.open, e.shiftKey); }
  if (row && row.dataset.open.includes('|draft:')) { e.preventDefault(); const t = threadByKey(row.dataset.open); return t && R.openDraft(t.last._draft); }
  if (row) { e.preventDefault(); return openThread(row.dataset.open); }
}
// ---------- Keyboard shortcuts (Gmail-style; Settings → Shortcuts turns them off) ----------
const SHORTCUTS = [['Move around'], ['j / k', 'Next / previous conversation'], ['Enter or o', 'Open conversation'], ['u or Esc', 'Back to the list'], ['x', 'Select'], ['Shift + x', 'Select a range'], ['/', 'Search'],
  ['Triage'], ['e', 'Archive'], ['#', 'Move to Trash'], ['s', 'Star or unstar'], ['Shift + U', 'Mark as unread'], ['Shift + I', 'Mark as read'], ['b', 'Snooze'], ['v', 'Move to a folder or mailbox'], ['!', 'Report spam'],
  ['Write'], ['c', 'Compose'], ['r', 'Reply'], ['a', 'Reply all'], ['f', 'Forward'], ['⌘ + Enter', 'Send'],
  ['Go to'], ['g then i', 'Inbox'], ['g then s', 'Starred'], ['g then t', 'Sent'], ['g then d', 'Drafts'], ['g then c', 'Contacts'], [',', 'Settings'], ['?', 'This list']];
R.SHORTCUTS = SHORTCUTS;
const keysHtml = (k) => `<span class="kbd-keys">${k.split(' ').map((x, i, all) => all.length === 1 ? `<kbd>${esc(x)}</kbd>` : /^(\/|or|then|\+)$/.test(x) ? `<i>${esc(x === '+' ? '' : x)}</i>` : `<kbd>${esc(x)}</kbd>`).join('')}</span>`;
R.keysHtml = keysHtml;
R.shortcutsDialog = () => openDialog({ title: 'Keyboard shortcuts', cls: 'kbd-dlg', body: `${S.cfg.shortcuts ? '' : '<p class="dlg-note" style="margin:0 0 8px">Shortcuts are turned off. Turn them on in Settings → Shortcuts.</p>'}<div class="kbd-list">${SHORTCUTS.map(([k, l]) => l ? `<div class="kbd-row"><span>${esc(l)}</span>${keysHtml(k)}</div>` : `<div class="kbd-group">${esc(k)}</div>`).join('')}</div>`, foot: '<button class="btn primary" data-cancel>Done</button>' });
let gPending = 0;
document.addEventListener('keydown', (e) => {
  if (e.defaultPrevented || !S.loaded || !S.cfg.shortcuts || R.route.name !== 'mail' || R.layers.length || R.menu.el) return;
  if (e.metaKey || e.ctrlKey || e.altKey) return;
  const ae = document.activeElement || {};
  if (/^(INPUT|TEXTAREA|SELECT)$/.test(ae.tagName || '') || ae.isContentEditable) return;
  if ((e.key === 'Enter' || e.key === ' ') && ae.closest && ae.closest('#sidebar, .toolbar')) return;   // a focused button does its own job
  const k = e.key, cur = MAIL.threads[MAIL.sel];
  const key = cur ? cur.key : null, openKey = MAIL.open ? MAIL.open.key : key;
  if (gPending && Date.now() - gPending < 1200) {
    gPending = 0; if (k === 'c') { e.preventDefault(); return R.go('contacts'); } const to = { i: 'inbox', s: 'starred', t: 'sent', d: 'drafts', a: 'archive' }[k];
    if (to) { e.preventDefault(); R.showMail({ folder: to, account: MAIL.account, label: null, q: '' }); } return;
  }
  MAIL.kb = true;
  const move = (d) => { if (!MAIL.threads.length) return; MAIL.sel = Math.max(0, Math.min(MAIL.threads.length - 1, MAIL.sel + d)); if (MAIL.open && paneOn()) openThread(MAIL.threads[MAIL.sel].key); else { paint(true); const r = $$('#content .row')[MAIL.sel]; if (r) r.scrollIntoView({ block: 'nearest' }); } };
  const anchor = () => $('#content .row.kb') || $('#content .row.sel') || $('#content .rd-acts [data-m="more"]') || { x: innerWidth / 2, y: 160 };
  if (SEL.size) {
    const bk = { e: () => bulk(MAIL.folder === 'archive' && !MAIL.q ? 'inbox' : 'archive'), '#': () => bulk('trash'), '!': () => bulk('spam'), I: () => modify(pickedIds(), { read: true }), U: () => modify(pickedIds(), { read: false }), s: () => bulk('star'), l: () => bulk('move', $('.mx-bulk [data-m="bulk-move"]')), v: () => bulk('move', $('.mx-bulk [data-m="bulk-move"]')), b: () => bulk('snooze', $('.mx-bulk [data-m="bulk-snooze"]')), Escape: () => { SEL.clear(); paint(true); } };
    if (bk[k]) { e.preventDefault(); return bk[k](); }
  }
  const run = {
    x: () => key && pick(key, e.shiftKey), X: () => key && pick(key, true),
    l: () => openKey && moveMenu(anchor(), idsOf(openKey)),
    v: () => openKey && moveMenu(anchor(), idsOf(openKey)),
    '!': () => openKey && modify(idsOf(openKey), { move: 'spam' }),
    j: () => move(1), k: () => move(-1), ArrowDown: () => move(1), ArrowUp: () => move(-1),
    o: () => key && openThread(key), Enter: () => key && openThread(key),
    e: () => openKey && modify(idsOf(openKey), { move: MAIL.folder === 'archive' ? 'inbox' : 'archive' }),
    '#': () => openKey && (MAIL.folder === 'trash' || MAIL.folder === 'spam' ? forever(idsOf(openKey)) : modify(idsOf(openKey), { move: 'trash' })),
    s: () => { if (!openKey) return; const t = threadByKey(openKey); const on = t ? t.starred : false; modify(on ? idsOf(openKey) : idsOf(openKey).slice(-1), { starred: !on }); },
    U: () => openKey && (MAIL.open = null, modify(idsOf(openKey).slice(-1), { read: false })),
    I: () => openKey && modify(idsOf(openKey), { read: true }),
    b: () => { if (!openKey) return; const r = $('#content .row.kb') || $('#content .mx-read .icon-btn[data-m="snooze"]'); snoozeMenu(r || { x: innerWidth / 2, y: 160 }, idsOf(openKey)); },
    c: () => R.ACT.compose(), '?': () => R.shortcutsDialog(), g: () => { gPending = Date.now(); },
    r: () => MAIL.open && MAIL.open.msgs && R.compose({ mode: 'reply', msg: openHead() }),
    a: () => MAIL.open && MAIL.open.msgs && R.compose({ mode: 'reply_all', msg: openHead() }),
    f: () => MAIL.open && MAIL.open.msgs && R.compose({ mode: 'forward', msg: openHead() }),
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
  countNow().then(R.renderSide);
  if (R.route.name === 'mail' && MAIL.folder === 'inbox' && !MAIL.q) { showList(); toast('A snoozed conversation is back in your Inbox'); }
}, 20000);

// ---------- Live: new mail and changes appear without a reload ----------
const joined = () => !!chan && chan.state === 'joined';
let chan = null, liveT = 0, healthT = 0, syncT = 0, autoAt = 0, autoBusy = false;
// Something changed: one read of what, then the list and counts are drawn from it.
function bump() {
  clearTimeout(liveT);
  liveT = setTimeout(() => {
    if (MAIL.loading) return bump();
    R.pull().then(({ changed }) => {
      if (changed || R.demo) { if (R.route.name === 'mail') showList(); if (R.checkNew) R.checkNew(); } else if (R.route.name === 'mail') paint(true);
      return countNow().then(R.renderSide);
    }).catch(() => {});
  }, 600);
}
// How an account is doing comes with the event itself, so there is nothing to ask.
const HEALTH = ['status', 'status_detail', 'last_sync_at', 'last_sync_ok_at', 'last_error', 'scopes', 'server'];
function accountChanged(e) {
  const x = e.new || {}, a = e.eventType === 'UPDATE' && acctOf(x.id); if (!a) return bump();
  const was = a.status + a.status_detail + !a.last_sync_ok_at;
  for (const k of HEALTH) if (k in x) a[k] = x[k];
  S.acctAt = Date.now();
  if (was === a.status + a.status_detail + !a.last_sync_ok_at) return paintSync();
  holdNew();
  R.renderSide(); if (R.route.name === 'mail') paint(true);
}
// While Letter is on screen it asks Gmail and Outlook itself, instead of waiting for the 2-minute scheduled run:
// every 30 seconds, and at once when you come back to the tab or the connection returns. New mail then arrives over Realtime.
async function autoSync() {
  if (R.demo || autoBusy || !S.loaded || document.visibilityState !== 'visible' || navigator.onLine === false) return;
  if (Date.now() - autoAt < 15_000 || !S.accounts.some((a) => a.status !== 'reauth')) return;
  autoBusy = true; autoAt = Date.now(); paintSync();
  try { const r = await R.mailApi('sync', { auto: true }); if ((r.results || []).some((x) => x.added || x.changed || x.removed)) bump(); }
  catch (e) {}   // quiet: the scheduled run still happens, and a real failure shows on the account
  autoBusy = false; paintSync();
}
R.startLive = () => {
  R.stopLive();
  if (!R.demo && S.me.id) {
    try {
      let again = false;
      chan = sb.channel('letter-mail-' + S.me.id)
        .on('postgres_changes', { event: '*', schema: 'public', table: 'mail_messages', filter: 'user_id=eq.' + S.me.id }, bump)
        .on('postgres_changes', { event: '*', schema: 'public', table: 'mail_accounts', filter: 'user_id=eq.' + S.me.id }, accountChanged)
        // Joining again after a dropped connection: read what was missed while it was down.
        .subscribe((status) => { if (status === 'SUBSCRIBED') { if (again) bump(); again = true; } });
    } catch (e) { chan = null; }
  }
  // A safety net under Realtime: changes arrive by themselves, so what changed is asked for every five minutes in case
  // something was missed, and every minute while Realtime is down.
  let beat = 0;
  healthT = setInterval(() => {
    if (document.visibilityState !== 'visible' || !S.loaded) return;
    if (++beat % 5 === 0 || !joined()) bump(); else if (R.route.name === 'mail') paint(true);
    refreshDomains();
  }, 60_000);
  syncT = setInterval(autoSync, 30_000);
  autoSync();
};
R.stopLive = () => { clearInterval(healthT); clearInterval(syncT); if (chan) { try { sb.removeChannel(chan); } catch (e) {} chan = null; } };
addEventListener('offline', paintSync);
setInterval(() => { if (document.visibilityState === 'visible' && S.loaded) paintSync(); }, 15_000);
const wake = () => { if (document.visibilityState === 'visible' && S.loaded) { if (!joined() || Date.now() - (R.store.at || 0) > 60_000) bump(); autoSync(); } };
document.addEventListener('visibilitychange', wake);
addEventListener('focus', wake);
addEventListener('online', wake);

// ---------- Route ----------
// /, /starred, /sent, … and /<folder>/<message id> to open a conversation. ?a=<account> ?l=<label> ?q=<search>
R.addRoute(/^(?:(inbox|starred|snoozed|sent|drafts|archive|spam|trash|all))?(?:\/([0-9a-f-]{36}))?$/, 'mail', (c, folder, openId) => {
  const p = new URLSearchParams(location.search);
  const next = { folder: folder || 'inbox', account: p.get('a') || null, label: p.get('l') || null, q: p.get('q') || '' };
  const viewKey = viewKeyOf(next);
  const changed = viewKey !== MAIL.viewKey;
  if (next.folder === 'inbox' && !next.q && !next.label && MAIL.viewKey && (MAIL.folder !== 'inbox' || MAIL.label || MAIL.q)) MAIL.cat = 'primary';
  MAIL.viewKey = viewKey;
  Object.assign(MAIL, next);
  sumCounts();
  R.title = title();
  c.onclick = onClick;
  if (changed || !MAIL.list.length) { MAIL.open = null; MAIL.sel = 0; SEL.clear(); showCached(); }
  paint();
  if (changed || !MAIL.threads.length) showList().then(() => { if (openId) openById(openId); });
  else if (openId && (!MAIL.open || !MAIL.open.msgs || !MAIL.open.msgs.some((m) => m.id === openId))) openById(openId);
});
async function openById(id) {
  const t = MAIL.threads.find((x) => x.ids.includes(id));
  if (t) return openThread(t.key, { noUrl: true });
  try { const m = await R.D.message(id); if (m) openThread(m.account_id + '|' + m.thread_key, { noUrl: true, id }); } catch (e) {}
}

})();

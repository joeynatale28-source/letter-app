/* Letter — shell: sign-in (Daylight/Shelf's screen), boot, sidebar, router, AI-access popup, global events.
   Private app: root goes straight to sign-in or the inbox. No sign-up anywhere (accounts are made in Supabase). */
(() => {
'use strict';
const R = window.R;
const { $, $$, esc, ic, S, sb, toast, openMenu, closeMenu, openDialog, layers, errMsg, q } = R;
const BASE = window.LETTER_BASE || '/';

// ---------- Missing configuration: say exactly which build variable is missing ----------
if (R.MISSING.length) {
  const b = $('#boot'); if (b) b.remove();
  document.body.insertAdjacentHTML('beforeend', `<div class="fatal"><div class="fatal-card"><span class="brand-tile" aria-hidden="true"><img class="mk-d" src="assets/letter-dark.svg" alt=""><img class="mk-l" src="assets/letter-light.svg" alt=""></span>
    <h1>Letter isn’t configured</h1><p>This build is missing ${R.MISSING.map((m) => `<code>${m}</code>`).join(' and ')}. Add ${R.MISSING.length > 1 ? 'them' : 'it'} as a repository secret and deploy again.</p></div></div>`);
  return;
}

// ---------- Router (real paths; works at a domain root, on pages.dev, and under a GitHub Pages project path) ----------
(function restoreRoute() {
  const p = new URLSearchParams(location.search); let r = p.get('route');
  if (r == null) { try { r = sessionStorage.getItem('letter.route'); } catch (e) {} if (r && !p.has('route')) r = null; }
  try { sessionStorage.removeItem('letter.route'); } catch (e) {}
  if (r != null) history.replaceState(null, '', BASE + r.replace(/^\/+/, ''));
})();
const OAUTH_KEY = 'letter.oauthConsent';
(function captureConsent() {
  const p = new URLSearchParams(location.search); const id = p.get('authorization_id');
  if (id && (p.has('oauth_consent') || /\/oauth\/consent\/?$/.test(location.pathname))) { sessionStorage.setItem(OAUTH_KEY, id); history.replaceState(null, '', BASE); }
})();
// Coming back from Google or Microsoft after connecting a mail account: remember the result, clean the address.
const CONNECT_KEY = 'letter.connectResult';
(function captureConnect() {
  const p = new URLSearchParams(location.search);
  if (p.has('mail_connected') || p.has('mail_error')) {
    sessionStorage.setItem(CONNECT_KEY, JSON.stringify({ ok: p.get('mail_connected'), code: p.get('mail_error'), msg: p.get('mail_msg') }));
    ['mail_connected', 'mail_error', 'mail_msg'].forEach((k) => p.delete(k));
    history.replaceState(null, '', location.pathname + (p.toString() ? '?' + p : ''));
  }
})();
const curPath = () => decodeURIComponent(location.pathname.startsWith(BASE) ? location.pathname.slice(BASE.length) : location.pathname.replace(/^\//, '')).replace(/\/+$/, '');
const ROUTES = R.ROUTES;
R.route = { name: 'mail', params: [] };
R.guard = null; // an unsaved draft asks before you leave it (phase 3)
function go(path, opts = {}) {
  const target = BASE + String(path || '').replace(/^\/+/, '');
  const leave = () => { R.guard = null; if (opts.replace) history.replaceState(null, '', target); else if (location.pathname + location.search !== target) history.pushState(null, '', target); route(); };
  if (R.guard && !opts.force) return R.guard(leave);
  leave();
}
R.go = go;
R.renderRoute = (path, c) => { for (const r of ROUTES) { const mm = path.match(r.re); if (mm) { c.dataset.view = r.name; return r.fn(c, ...mm.slice(1)); } } };
function route() {
  closeMenu(); R.dropMenus();
  document.body.classList.remove('side-open');
  const p = curPath();
  let hit = null, m = null;
  for (const r of ROUTES) { m = p.match(r.re); if (m) { hit = r; break; } }
  if (!hit) { history.replaceState(null, '', BASE); return route(); }
  const prev = R.route || {};
  R.route = { name: hit.name, params: m.slice(1), path: p, from: prev.path };
  R.cleanup && R.cleanup(); R.cleanup = null;
  $$('#toasts .toast').forEach((t) => { if (Date.now() - Number(t.dataset.at || 0) > 900) { t.classList.add('out'); setTimeout(() => t.remove(), 220); } });
  const c = $('#content');
  // Moving between folders or opening a conversation redraws in place: only the very first paint fades in.
  const sameView = c.dataset.view === hit.name && prev.name === hit.name;
  if (!sameView) { c.scrollTop = 0; c.className = 'content view-anim'; clearTimeout(route.t); route.t = setTimeout(() => c.classList.remove('view-anim'), 700); }
  c.dataset.view = hit.name;
  R.title = '';
  hit.fn(c, ...m.slice(1));
  renderSide();
  R.updateTitle();
}
R.routeNow = route;
R.rerender = () => { if (S.loaded) { const r = ROUTES.find((x) => x.name === R.route.name); if (r) r.fn($('#content'), ...R.route.params); } };
addEventListener('popstate', () => {
  if (R.guard) { const back = location.pathname; history.pushState(null, '', R.guardPath || back); return R.guard(() => { R.guard = null; history.back(); }); }
  route();
});
// Top bar: 17px title, pill search with "/", then the page's grouped tools (segmented filter, account scope, refresh).
function renderToolbar(title, actions = '', opts = {}) {
  const tb = $('#toolbar'); if (!tb) return;
  tb.classList.add('lx');
  const keep = document.activeElement && document.activeElement.id === 'tb-q';
  const qv = opts.q != null ? opts.q : (R.MAIL ? R.MAIL.q : '');
  closePop();
  tb.innerHTML = `<div class="tb-left"><button class="icon-btn menu-btn" data-act="side" aria-label="Open navigation">${ic('menu')}</button>
    <h1 class="tb-title">${esc(title || '')}${opts.sub ? `<small>${esc(opts.sub)}</small>` : ''}</h1></div>
    <div class="tb-mid">${opts.noSearch ? '' : `<label class="tb-search">${ic('search', 'sm')}<input id="tb-q" type="search" placeholder="${esc(opts.ph || 'Search mail')}" autocomplete="off" spellcheck="false" aria-label="${esc(opts.ph || 'Search mail')}" value="${esc(qv)}"><button type="button" class="x" data-search-x aria-label="Clear search" ${qv ? '' : 'hidden'}>${ic('x', 'xs')}</button><kbd ${qv ? 'hidden' : ''}>/</kbd></label>`}</div>
    <div class="tb-right">${actions || ''}</div>`;
  const qi = $('#tb-q'); if (!qi) return;
  const qx = tb.querySelector('[data-search-x]'), kb = tb.querySelector('.tb-search kbd');
  let t = 0;
  const onQ = opts.onSearch || ((v) => R.search && R.search(v));
  const setQ = (v, now) => { qx.hidden = !v; kb.hidden = !!v; clearTimeout(t); t = setTimeout(() => onQ(v), now ? 0 : 240); };
  qi.oninput = () => { setQ(qi.value); if (opts.popup) openPop(qi, setQ); };
  if (opts.popup) { qi.onfocus = () => openPop(qi, setQ); qi.onclick = () => openPop(qi, setQ); qi.onblur = () => setTimeout(() => { if (document.activeElement !== qi) closePop(); }, 150); }
  qi.onkeydown = (e) => {
    const its = POP ? [...POP.querySelectorAll('[data-pi]')] : [], cur = its.findIndex((x) => x.classList.contains('kb'));
    const mark = (n) => its.forEach((x, i) => x.classList.toggle('kb', i === n));
    if (its.length && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) { e.preventDefault(); return mark(e.key === 'ArrowDown' ? (cur + 1) % its.length : (cur <= 0 ? its.length - 1 : cur - 1)); }
    if (e.key === 'Enter') { if (cur >= 0) { e.preventDefault(); return its[cur].dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true })); } remember(qi.value); closePop(); setQ(qi.value, true); }
    if (e.key === 'Escape') { e.stopPropagation(); if (POP) return closePop(); if (qi.value) { qi.value = ''; setQ('', true); } else qi.blur(); }
    if (e.key === 'ArrowDown') { e.preventDefault(); qi.blur(); R.MAIL && (R.MAIL.kb = true); }
  };
  qx.onclick = (e) => { e.preventDefault(); qi.value = ''; setQ('', true); qi.focus(); };
  if (keep) { qi.focus(); qi.setSelectionRange(qi.value.length, qi.value.length); }
}
// ---------- Search popup: recent searches, one-tap filters, operator hints ----------
const RECENT = 'letter.recent';
const recents = () => { try { return JSON.parse(localStorage.getItem(RECENT) || '[]'); } catch (e) { return []; } };
function remember(v) { v = String(v || '').trim(); if (!v) return; try { localStorage.setItem(RECENT, JSON.stringify([v, ...recents().filter((x) => x !== v)].slice(0, 5))); } catch (e) {} }
let POP = null;
function closePop() { if (POP) { POP.remove(); POP = null; } }
function openPop(qi, setQ) {
  const has = qi.value.trim();
  const chips = [['From', 'from:'], ['To', 'to:'], ['Subject', 'subject:'], ['Has attachment', 'has:attachment'], ['Unread', 'is:unread'], ['Starred', 'is:starred'], ['Past 7 days', 'newer_than:7d'], ['Past 30 days', 'newer_than:30d']];
  const rec = recents().filter((x) => x !== has);
  const accts = S.accounts.length > 1 ? S.accounts.map((a) => `<button data-pi data-add="account:${esc(a.email)}">${R.provLogo(a.provider)}<span>${esc(R.accName(a))}</span></button>`).join('') : '';
  if (!POP) { POP = document.createElement('div'); POP.className = 'spop'; POP.setAttribute('role', 'listbox'); POP.setAttribute('aria-label', 'Search suggestions'); document.body.appendChild(POP); }
  POP.innerHTML = `${rec.length ? `<div class="mh">Recent</div>${rec.map((x) => `<button class="sp-rec" data-pi data-set="${esc(x)}">${ic('clock', 'sm')}<span>${esc(x)}</span></button>`).join('')}` : ''}
    <div class="mh">Filters</div><div class="sp-chips">${chips.map(([l, v]) => `<button data-pi data-add="${v}">${l}</button>`).join('')}</div>
    ${accts ? `<div class="mh">In one account</div><div class="sp-chips">${accts}</div>` : ''}
    <div class="sp-hint">Also <code>in:spam</code> <code>label:travel</code> <code>before:2026-12-01</code> <code>older_than:1y</code></div>`;
  const box = qi.closest('.tb-search').getBoundingClientRect();
  POP.style.left = box.left + 'px'; POP.style.top = box.bottom + 6 + 'px'; POP.style.width = box.width + 'px';
  POP.onmousedown = (e) => {
    e.preventDefault(); const b = e.target.closest('[data-pi]'); if (!b) return;
    if (b.dataset.set != null) { qi.value = b.dataset.set; closePop(); remember(qi.value); return setQ(qi.value, true); }
    const v = b.dataset.add; qi.value = (qi.value.trim() + ' ' + v).trim(); qi.focus();
    if (v.endsWith(':')) { qi.setSelectionRange(qi.value.length, qi.value.length); return; }
    closePop(); remember(qi.value); setQ(qi.value, true);
  };
}
R.closeSearchPop = closePop;
addEventListener('resize', closePop);
R.renderToolbar = renderToolbar;
$('#toolbar').addEventListener('click', (e) => {
  if (!e.target.closest('button, a') || e.target.closest('[data-act], [data-go], [data-back], .search')) return;
  const c = $('#content'); if (typeof c.onclick === 'function') c.onclick(e);
});
document.addEventListener('keydown', (e) => { const typing = /^(INPUT|TEXTAREA|SELECT)$/.test((document.activeElement || {}).tagName || '') || (document.activeElement || {}).isContentEditable; if (!typing && !e.metaKey && !e.ctrlKey && !R.layers.length && !R.menu.el && S.loaded) { if (e.key === ',') { e.preventDefault(); return R.openSettings(); } if (e.key === '?' && R.route.name !== 'mail') { e.preventDefault(); return R.shortcutsDialog(); } } if (e.key === '/' && !e.metaKey && !e.ctrlKey && !/^(INPUT|TEXTAREA|SELECT)$/.test((document.activeElement || {}).tagName || '') && !(document.activeElement || {}).isContentEditable && !R.layers.length && $('#tb-q')) { e.preventDefault(); $('#tb-q').focus(); } });

// ---------- Sidebar (Linear / Notion): two-line brand, Compose pill, mailboxes, collapsible accounts and labels, profile ----------
const RAIL_KEY = 'letter.rail', SEC_KEY = 'letter.sideClosed';
const railOn = () => { try { return localStorage.getItem(RAIL_KEY) === '1'; } catch (e) { return false; } };
function setRail(on) {
  try { localStorage.setItem(RAIL_KEY, on ? '1' : '0'); } catch (e) {}
  closeMenu(); document.documentElement.classList.toggle('side-rail', on); renderSide();
  const f = $(on ? '#side .s-expand' : '#side .s-collapse'); if (f) f.focus({ preventScroll: true });
}
const closedSecs = () => { try { return JSON.parse(localStorage.getItem(SEC_KEY) || '[]'); } catch (e) { return []; } };
function toggleSec(k) { const c = closedSecs(); const i = c.indexOf(k); i > -1 ? c.splice(i, 1) : c.push(k); try { localStorage.setItem(SEC_KEY, JSON.stringify(c)); } catch (e) {} renderSide(); }
let labelsAll = false;
const FOLDERS = R.FOLDERS;
R.accInitial = (a) => (String(a.label || a.display_name || a.email || '?').replace(/[^\p{L}\p{N}]/gu, '')[0] || '?').toUpperCase();
R.accName = (a) => a.label && a.label !== S.me.name ? a.label : a.email;
R.accAv = (a, cls = '') => `<i class="acc-av ${cls}" style="--c:${a.color}" aria-hidden="true">${esc(R.accInitial(a))}</i>`;
const num = (n) => (n > 999 ? '999+' : String(n));
// Profile block line: how fresh the mail is, or what needs attention.
function syncStatus() {
  if (!S.accounts.length) return '';
  const bad = S.accounts.filter((a) => a.status !== 'active' || R.isStale(a));
  if (bad.length) return `<span class="st warn">${bad.length === 1 ? '1 account needs attention' : bad.length + ' accounts need attention'}</span>`;
  const last = S.accounts.map((a) => a.last_sync_ok_at).filter(Boolean).sort()[0];
  return `<span class="st">${last ? 'Synced ' + esc(R.fmtAgo(last)) : 'Syncing…'}</span>`;
}
function renderSide() {
  const rail = railOn(); document.documentElement.classList.toggle('side-rail', rail);
  const side = $('#side'); side.classList.add('lx');
  const M = R.MAIL || {}, setOpen = R.settingsOpen && R.settingsOpen();
  const onMail = R.route.name === 'mail' && !setOpen;
  const curFolder = onMail && !M.q ? M.folder : '';
  const closed = closedSecs();
  const showCount = S.cfg.unreadCount !== 'hide';
  const cur = S.accounts.find((a) => a.id === M.account);
  const scrolled = (side.querySelector('.s-scroll') || {}).scrollTop || 0;
  const row = (attrs, icon, label, sel, extra = '', tip = label) => `<button class="s-row ${sel ? 'sel' : ''}" ${attrs} ${sel ? 'aria-current="page"' : ''} title="${esc(tip)}">${icon}<span class="lbl">${esc(label)}</span>${extra}</button>`;
  const WHAT = { inbox: 'unread', starred: 'starred', snoozed: 'snoozed', drafts: 'drafts', spam: 'unread', trash: 'unread' };
  const nav = ([key, label, icon]) => {
    const sel = curFolder === key && !M.label;
    const n = WHAT[key] ? (S.counts[key] || 0) : 0;
    const cnt = n && (key !== 'inbox' || showCount) ? `<span class="s-count ${key === 'inbox' ? 'strong' : ''}" aria-label="${n} ${WHAT[key]}">${num(n)}</span>` : '';
    return row(`data-act="folder" data-f="${key}"`, ic(icon), label, sel, cnt);
  };
  const sec = (k, title, body) => `<div class="s-sec ${closed.includes(k) ? 'closed' : ''}" data-sec="${k}"><div class="s-head"><button class="s-tgl" data-act="sec" data-k="${k}" aria-expanded="${!closed.includes(k)}">${esc(title)}<span class="chev">${ic('chevD', 'xs')}</span></button></div><div class="s-body">${body}</div></div>`;
  // The account filter. The mailbox above stays the one highlighted row; the chosen account gets a tick, and
  // choosing it again goes back to every account.
  const acctRow = (a) => {
    const on = M.account === a.id;
    const n = S.counts['a:' + a.id] || 0, warn = a.status !== 'active' || R.isStale(a);
    return `<button class="s-row s-acct ${on ? 'on' : ''}" data-act="account" data-id="${on && onMail ? '' : a.id}" aria-pressed="${on}" title="${esc(a.email)}${warn ? ' · ' + esc(R.acctProblem(a)) : ''}${n ? ' · ' + n + ' unread' : ''}${on ? ' · showing only this account. Choose again to show all.' : ''}">
      <span class="s-prov">${R.provLogo(a.provider)}</span>
      <span class="lbl">${esc(a.email).replace('@', '<wbr>@')}</span>
      ${warn ? `<span class="warn-ic">${ic('warn', 'xs')}</span>` : ''}${on ? `<span class="s-on">${ic('check', 'xs')}</span>` : n && showCount ? `<span class="s-count">${num(n)}</span>` : ''}</button>`;
  };
  const accts = S.accounts.map(acctRow).join('') + row('data-act="add-account"', ic('plus'), 'Add account', false).replace('s-row ', 's-row s-addrow ');
  const uls = (S.labels || []).filter((l) => l.kind === 'user' && (!M.account || l.account_id === M.account));
  const byName = []; uls.forEach((l) => { if (!byName.some((x) => x.name.toLowerCase() === l.name.toLowerCase())) byName.push(l); });
  const shown = labelsAll ? byName : byName.slice(0, 6);
  const labels = shown.map((l) => {
    const sel = onMail && M.label === l.id; const a = S.accounts.find((x) => x.id === l.account_id);
    return row(`data-act="label" data-id="${l.id}"`, `<span class="tag-ic" style="--c:${l.color || (a ? a.color : 'var(--ink3)')}">${ic('label', 'sm')}</span>`, l.name, sel);
  }).join('') + (byName.length > 6 ? `<button class="s-row s-more" data-act="labels-more">${ic(labelsAll ? 'chevU' : 'chevD', 'sm')}<span class="lbl">${labelsAll ? 'Show fewer' : `Show ${byName.length - 6} more`}</span></button>` : '')
    + row('data-act="add-label"', ic('plus'), 'Add label', false).replace('s-row ', 's-row s-addrow ');
  side.innerHTML = `
    <div class="s-top">
      <div class="s-brand">
        <button class="s-home" data-act="account" data-id="" aria-label="Letter, go to the Inbox of every account"><span class="s-logo" aria-hidden="true"><img class="mk-d" src="assets/letter-dark.svg" alt=""><img class="mk-l" src="assets/letter-light.svg" alt=""></span><span class="s-name"><b>Letter</b><span>Personal mail</span></span></button>
        <button class="icon-btn sm s-gear" data-act="settings" aria-label="Settings" data-tip="Settings">${ic('gear', 'sm')}</button>
        <button class="icon-btn sm s-collapse" data-act="rail" data-v="1" aria-label="Collapse sidebar" data-tip="Collapse sidebar">${ic('sidebar', 'sm')}</button>
      </div>
      <button class="s-expand" data-act="rail" data-v="0" aria-label="Expand sidebar" title="Expand sidebar"><span class="s-logo" aria-hidden="true"><img class="mk-d" src="assets/letter-dark.svg" alt=""><img class="mk-l" src="assets/letter-light.svg" alt=""></span></button>
      <button class="s-compose" data-act="compose" title="Compose (c)">${ic('plus', 'sm')}<span>Compose</span></button>
    </div>
    <nav class="s-scroll" aria-label="Mailboxes">
      <div class="s-mail">${FOLDERS.map(nav).join('')}${row('data-go="contacts"', ic('contact'), 'Contacts', R.route.name === 'contacts' && !setOpen)}</div>
      ${sec('accounts', 'Accounts', accts)}
      <div class="s-labels">${sec('labels', 'Labels', labels)}</div>
    </nav>
    <button class="icon-btn s-gear-rail" data-act="settings" aria-label="Settings" title="Settings">${ic('gear')}</button>
    <div class="s-bottom">
      <button class="s-prof" data-act="profile" aria-haspopup="menu" aria-label="Account menu: ${esc(S.me.name)}" title="${esc(S.me.email)}">${R.meAv('s36')}<span class="who"><b>${esc(S.me.name || S.me.email)}</b>${S.me.email ? `<span class="em">${esc(S.me.email)}</span>` : ''}${syncStatus()}</span><span class="updown">${ic('more', 'sm')}</span></button>
    </div>`;
  side.querySelector('.s-scroll').scrollTop = scrolled;
  R.updateTitle();
}
// A label made from the sidebar is created in the chosen account, or in each of them.
function newLabelDialog() {
  const M = R.MAIL || {};
  openDialog({ title: 'Add label',
    body: `<div class="field"><label for="al-n">Name</label><input class="inp" id="al-n" maxlength="100" autocomplete="off"></div><div class="field"><span class="lab">Create in</span>${S.accounts.map((a) => `<label class="check-line"><input type="checkbox" data-a="${a.id}" ${!M.account || M.account === a.id ? 'checked' : ''}><span>${esc(a.email)}<small>${a.provider === 'gmail' ? 'Gmail label' : 'Outlook category'}</small></span></label>`).join('')}</div>`,
    foot: '<button class="btn ghost" data-cancel>Cancel</button><button class="btn primary" data-ok>Add label</button>',
    onMount: (dl, close) => {
      const inp = dl.querySelector('#al-n'), ok = dl.querySelector('[data-ok]'); setTimeout(() => inp.focus(), 30);
      const run = async () => {
        const nm = inp.value.trim(), ids = [...dl.querySelectorAll('[data-a]:checked')].map((x) => x.dataset.a);
        if (!nm || !ids.length) return inp.focus();
        ok.disabled = true;
        try { for (const id of ids) if (!S.labels.some((l) => l.account_id === id && l.name === nm)) S.labels.push(await R.mailApi('create_label', { account_id: id, name: nm })); close(); renderSide(); toast(`Added “${nm}”`); }
        catch (e) { ok.disabled = false; R.fail(e, 'Couldn’t add that label'); }
      };
      ok.onclick = run; inp.onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); run(); } };
    } });
}
R.renderSide = renderSide;
// Fade the bottom of the sidebar list only when more rows are hidden below.
function sideFade() {}
document.addEventListener('scroll', (e) => { if (e.target && e.target.classList && e.target.classList.contains('side-scroll')) sideFade(); }, true);
addEventListener('resize', sideFade);
new MutationObserver(sideFade).observe($('#side'), { childList: true });

// Daylight's sun and Shelf's shelf, drawn in the text colour of the theme (#111 on light, white on dark).
const APP_LOGOS = {
  daylight: '<path d="M96 336a160 160 0 0 1 320 0z"/><rect x="64" y="368" width="384" height="24"/>',
  shelf: '<rect x="136" y="120" width="240" height="56" rx="8"/><rect x="112" y="200" width="288" height="56" rx="8"/><rect x="136" y="280" width="240" height="56" rx="8"/><rect x="64" y="368" width="384" height="24"/>',
};
const appLogo = (app) => `<svg class="app-logo" viewBox="0 0 512 512" fill="currentColor" aria-hidden="true">${APP_LOGOS[app]}</svg>`;

// ---------- Global actions ----------
const ACT = {
  side: () => document.body.classList.toggle('side-open'),
  rail: (b) => setRail(b.dataset.v === '1'),
  settings: (b) => { document.body.classList.remove('side-open'); R.openSettings((b && b.dataset.sec) || 'general'); },
  account: (b) => { document.body.classList.remove('side-open'); R.showMail({ folder: R.route.name === 'mail' && !(R.MAIL || {}).label && !(R.MAIL || {}).q ? (R.MAIL || {}).folder || 'inbox' : 'inbox', account: b.dataset.id || null, label: null, q: '' }); },
  folder: (b) => { document.body.classList.remove('side-open'); R.showMail({ folder: b.dataset.f, account: (R.MAIL || {}).account || null, label: null, q: '' }); },
  'add-label': () => { document.body.classList.remove('side-open'); if (S.accounts.length) newLabelDialog(); else R.addAccountDialog(); },
  label: (b) => { document.body.classList.remove('side-open'); const l = S.labels.find((x) => x.id === b.dataset.id); R.showMail({ folder: 'all', account: (R.MAIL || {}).account || null, label: b.dataset.id, q: '' }); },
  'add-account': () => { document.body.classList.remove('side-open'); R.addAccountDialog(); },
  compose: () => { document.body.classList.remove('side-open'); R.compose(); },
  search: () => { const i = $('#tb-q'); if (i) i.focus(); },
  profile: (b) => {
    const open = (url) => window.open(url, '_blank', 'noopener');
    openMenu(b, [{ who: { name: S.me.name, email: S.me.email } }, { sep: true },
      { label: 'Settings', icon: 'gear', run: () => R.openSettings() },
      { label: 'Open Daylight', lead: appLogo('daylight'), run: () => open('https://calendar.joeynatale.com/') },
      { label: 'Open Shelf', lead: appLogo('shelf'), run: () => open('https://drive.joeynatale.com/') },
      { label: 'Log out', icon: 'signout', danger: true, run: signOut }], railOn() ? { beside: true } : { above: true });
  },
  sec: (b) => toggleSec(b.dataset.k),
  'labels-more': () => { labelsAll = !labelsAll; renderSide(); },
  reload: () => location.reload(),
};
R.ACT = ACT;
document.addEventListener('click', (e) => {
  const menuEl = R.menu.el;
  if (menuEl && !e.target.closest('.menu') && menuEl._ev !== e) {
    const onTrigger = menuEl._anchor && menuEl._anchor.contains(e.target);
    closeMenu();
    if (onTrigger) { e.preventDefault(); e.stopPropagation(); return; }
  }
  if (e.target.closest('.menu')) return;
  const inLayer = !!e.target.closest('#layer');
  const a = e.target.closest('[data-act]');
  if (a && ACT[a.dataset.act] && (!inLayer || a.closest('[data-global]'))) { e.preventDefault(); e.stopPropagation(); return ACT[a.dataset.act](a, e); }
  if (inLayer) return;
  const bk = e.target.closest('[data-back]');
  if (bk && !bk.disabled) { e.preventDefault(); return R.backTo(bk.dataset.back || ''); }
  const g = e.target.closest('[data-go]');
  if (g && !g.disabled) { e.preventDefault(); return go(g.dataset.go); }
});
document.addEventListener('keydown', (e) => {
  const menuEl = R.menu.el;
  if (menuEl && /^(ArrowDown|ArrowUp|Home|End|Tab)$/.test(e.key)) {
    const its = [...menuEl.querySelectorAll('.mi:not(:disabled)')]; if (!its.length) return;
    if (e.key === 'Tab') { const a = menuEl._anchor; closeMenu(); if (a && a.isConnected && a.focus) a.focus({ preventScroll: true }); return; }
    e.preventDefault(); const i = its.indexOf(document.activeElement);
    const n = e.key === 'Home' ? 0 : e.key === 'End' ? its.length - 1 : e.key === 'ArrowDown' ? (i + 1) % its.length : (i <= 0 ? its.length - 1 : i - 1);
    its[n].focus({ preventScroll: true }); return;
  }
  if (e.key === 'Escape') {
    if (menuEl) { const a = menuEl._anchor; closeMenu(); if (a && a.isConnected && a.focus) a.focus({ preventScroll: true }); return; }
    const top = layers[layers.length - 1]; if (top && !top.sticky) return top.close();
    if (document.body.classList.contains('side-open')) return document.body.classList.remove('side-open');
  }
});
document.addEventListener('scroll', (e) => { if (R.menu.el && !(e.target.closest && e.target.closest('.menu'))) closeMenu(); }, true);
addEventListener('resize', closeMenu);
$('#side-scrim').onclick = () => document.body.classList.remove('side-open');
{ let st = null; const c = $('#content'); c.addEventListener('scroll', () => { c.classList.add('scrolling'); clearTimeout(st); st = setTimeout(() => c.classList.remove('scrolling'), 900); }, { passive: true }); }

// ---------- AI access (Daylight's Accept popup, for Letter) ----------
// Daylight, Shelf and Letter share one Supabase project with one consent address (Daylight's). That address hands each request
// to the app whose MCP server it names, so a mail-mcp request arrives here as ?oauth_consent=1&authorization_id=…, and Letter
// is the only place that asks about Letter. Allow writes mail_mcp_grants, which the mail-mcp function checks on every call.
// Sending is never offered: the mail-mcp server has no send tool at all.
const AIS = [
  { id: 'claude', name: 'Claude', re: /claude|anthropic/i, logo: 'assets/Claude_AI_symbol.svg' },
  { id: 'chatgpt', name: 'ChatGPT', re: /chatgpt|openai/i, logo: 'assets/ChatGPT-Logo.svg.webp', invert: true },
];
const aiFor = (name) => AIS.find((a) => a.re.test(name || '')) || null;
const aiTile = (ai, small, label) => ai ? `<span class="ai-tile${small ? ' sm' : ''}" aria-hidden="true"><img src="${ai.logo}" alt="" decoding="async"${ai.invert ? ' style="filter:invert(1)"' : ''}></span>` : `<span class="ai-tile other${small ? ' sm' : ''}" aria-hidden="true">${ic('plug', 'sm')}</span>`;
const LETTER_TILE = '<span class="ai-tile shelf" aria-label="Letter"><img class="mk-d" src="assets/letter-dark.svg" alt=""><img class="mk-l" src="assets/letter-light.svg" alt=""></span>';
R.aiFor = aiFor; R.aiTile = aiTile;
function consentPopup({ name, host, cid, pref, onAllow, onDeny, onDone }) {
  // Read starts on because nothing works without it; everything that changes mail starts off.
  const perm = { read: pref.can_read !== false, search: pref.can_read === undefined || (pref.can_search ?? pref.can_read), draft: !!pref.can_draft, organize: !!(pref.can_organize || pref.can_triage) };
  const ai = aiFor(name); let done = false;
  const sw = (k, label, sub, extra = '') => `<div class="grant"><div class="k"><b>${label}${extra}</b><span>${sub}</span></div><button class="tog ${perm[k] ? 'on' : ''}" role="switch" aria-checked="${perm[k]}" data-p="${k}" aria-label="${label}"></button></div>`;
  openDialog({ title: 'Authorize connected application', cls: 'consent',
    body: `<div class="oc-logos">${aiTile(ai, false, name)}<span class="oc-swap">${ic('chevR')}</span>${LETTER_TILE}</div>
      <h3 class="oc-h">${esc(name)} wants to access your Letter account</h3>
      <p class="oc-redirect">Requesting app: ${esc(host)}</p>
      <div class="oc-account">${R.meAv('s40')}<span><small>Signed in as</small><b>${esc(S.me.name)}</b><span>${esc(S.me.email)}</span></span></div>
      <p class="oc-allow">This will allow ${esc(name)} to</p>
      <div class="oc-perms">${sw('read', 'Read', 'Open conversations in every connected account and see a triage summary.')}${sw('search', 'Search', 'Search all of your mail by sender, subject and words.')}${sw('draft', 'Draft', 'Write drafts for you to review. It can never send.')}${sw('organize', 'Organize', 'Archive, mark read, label, snooze, spam, rules, unsubscribing and Daylight events.', ' <span class="oc-sensitive">Sensitive</span>')}</div>
      <p class="oc-summary" id="oc-sum"></p><div class="err" id="oc-err" role="alert"></div>
      <p class="oc-never">${ic('lock', 'sm')}<span>${esc(name)} can never send mail from Letter. Only you can send.</span></p>
      <p class="oc-foot">You can disconnect ${esc(name)} from your Letter account at any time in Settings → AI access.</p>`,
    foot: '<button class="btn ghost" data-deny>Cancel</button><button class="btn primary" data-allow>Allow access</button>',
    onClose: () => { if (!done && onDeny) onDeny(true); },
    onMount: (dl, close) => {
      const allow = dl.querySelector('[data-allow]'), deny = dl.querySelector('[data-deny]'), err = dl.querySelector('#oc-err');
      const sync = () => {
        dl.querySelectorAll('[data-p]').forEach((b) => { b.classList.toggle('on', perm[b.dataset.p]); b.setAttribute('aria-checked', perm[b.dataset.p]); });
        const allowed = [perm.read && 'read your mail', perm.search && 'search it', perm.draft && 'write drafts', perm.organize && 'organize it'].filter(Boolean);
        dl.querySelector('#oc-sum').textContent = allowed.length ? `If you allow access, ${name} can ${allowed.join(', ')}.` : 'No access is selected. Turn on Read to let this connection use Letter.';
        allow.disabled = !perm.read;
      };
      dl.querySelector('.oc-perms').onclick = (e) => {
        const b = e.target.closest('[data-p]'); if (!b) return; const k = b.dataset.p; perm[k] = !perm[k];
        if (k === 'read' && !perm.read) perm.search = perm.draft = perm.organize = false;
        else if (perm[k]) perm.read = true;
        sync();
      };
      sync();
      allow.onclick = async () => {
        allow.disabled = deny.disabled = true; err.textContent = '';
        try {
          await q(sb.from('mail_mcp_grants').upsert({ user_id: S.me.id, client_id: cid, client_name: name, can_read: perm.read, can_search: perm.search, can_write: perm.draft || perm.organize, can_delete: false, can_triage: perm.organize, can_draft: perm.draft, can_organize: perm.organize, last_error: null, last_error_at: null, revoked_at: null, granted_at: new Date().toISOString() }, { onConflict: 'user_id,client_id' }));
          done = true;
          const redirect = onAllow ? await onAllow() : null;
          dl.querySelector('.dlg-b').innerHTML = `<div class="oc-logos">${aiTile(ai, false, name)}</div><h3 class="oc-h">${esc(name)} is connected</h3><p class="oc-redirect">${redirect ? `Returning you to ${esc(name)}…` : `${esc(name)} can use Letter now.`}</p>`;
          dl.querySelector('.dlg-f').innerHTML = redirect ? '' : '<button class="btn primary" data-cancel>Done</button>';
          const c = dl.querySelector('[data-cancel]'); if (c) c.onclick = close;
          if (redirect) location.assign(redirect);
          onDone && onDone();
        } catch (e) { err.textContent = errMsg(e) || 'Authorization failed'; allow.disabled = !perm.read; deny.disabled = false; }
      };
      deny.onclick = async () => {
        allow.disabled = deny.disabled = true;
        try { done = true; const redirect = onDeny ? await onDeny(false) : null; if (redirect) { dl.querySelector('.dlg-b').innerHTML = `<h3 class="oc-h">Access was not allowed</h3><p class="oc-redirect">Returning you to ${esc(name)}…</p>`; dl.querySelector('.dlg-f').innerHTML = ''; location.assign(redirect); } else close(); }
        catch (e) { err.textContent = errMsg(e) || 'Unable to deny'; allow.disabled = !perm.read; deny.disabled = false; }
      };
    } });
}
R.consentPopup = consentPopup;
async function maybeConsent() {
  const id = sessionStorage.getItem(OAUTH_KEY); if (!id) return false;
  sessionStorage.removeItem(OAUTH_KEY);
  const problem = (msg) => openDialog({ title: 'Unable to authorize', body: `<p>${esc(msg)}</p><p>Start the connection again from your assistant.</p>`, foot: '<button class="btn primary" data-cancel>OK</button>' });
  let info = {}; try { const r = await sb.rpc('mcp_consent_app', { p_authorization_id: id }); info = (!r.error && r.data) || {}; } catch (e) {}
  const home = { daylight: 'https://calendar.joeynatale.com/dashboard/', shelf: 'https://drive.joeynatale.com/' }[info.app];
  if (home) { location.replace(`${home}?oauth_consent=1&authorization_id=${encodeURIComponent(id)}`); return true; }
  let d, ready = null;
  try { const r = await sb.auth.oauth.getAuthorizationDetails(id); if (r.error) throw r.error; d = r.data; if (!d) throw Error('Authorization request not found'); }
  catch (e) { problem(errMsg(e)); return true; }
  if (!('authorization_id' in d)) {
    // Supabase approved an assistant it already knows. If that approval was for another app, Letter still has to ask.
    if (!d.redirect_url) { problem('The request had nowhere to return to.'); return true; }
    let has = true; if (info.client_id) { try { has = !!(await q(sb.from('mail_mcp_grants').select('client_id').eq('client_id', info.client_id).is('revoked_at', null).maybeSingle())); } catch (e) { problem(errMsg(e)); return true; } }
    if (has) { location.assign(d.redirect_url); return true; }
    ready = d.redirect_url; d = { client: { id: info.client_id, name: info.client_name }, redirect_uri: info.redirect_uri };
  }
  const cid = String((d.client && (d.client.id || d.client.client_id)) || '');
  if (!cid) { problem('The requesting app could not be identified.'); return true; }
  const name = String((d.client && (d.client.name || d.client.client_name)) || 'Unknown application').slice(0, 80);
  let host = 'Unspecified redirect'; try { host = new URL(d.redirect_uri).host; } catch (e) {}
  let pref = {}; try { pref = (await q(sb.from('mail_mcp_grants').select('*').eq('client_id', cid).is('revoked_at', null).maybeSingle())) || {}; } catch (e) {}
  consentPopup({ name, host, cid, pref,
    onAllow: async () => { if (ready) return ready; const r = await sb.auth.oauth.approveAuthorization(id, { skipBrowserRedirect: true }); if (r.error) throw r.error; if (!r.data || !r.data.redirect_url) throw Error('Approval did not return a client redirect'); return r.data.redirect_url; },
    onDeny: async (quiet) => { if (ready) return null; const r = await sb.auth.oauth.denyAuthorization(id, { skipBrowserRedirect: !quiet }).catch(() => ({})); if (quiet) return null; return r && r.data && r.data.redirect_url; } });
  return true;
}
// Assistants connected to this account that have no Letter access are offered in Settings → AI access, never in a popup.
R.MCP_READY = true;
R.otherAssistants = async () => {
  if (!(sb.auth.oauth && sb.auth.oauth.listGrants)) return [];
  const o = await sb.auth.oauth.listGrants(); if (o.error) return [];
  const list = Array.isArray(o.data) ? o.data : ((o.data && o.data.grants) || []);
  return list.map((a) => ({ id: a.client_id || (a.client && (a.client.id || a.client.client_id)), name: String((a.client && (a.client.name || a.client.client_name)) || a.client_name || 'Connected app').slice(0, 80) })).filter((a) => a.id);
};

// ---------- Sign in (Daylight/Shelf's screen with Letter's name and mark) ----------
const G_COLOR = '<svg width="19" height="19" viewBox="0 0 24 24" aria-hidden="true"><path fill="#4285F4" d="M23.5 12.3c0-.9-.1-1.5-.3-2.2H12v4.3h6.5c-.1 1.1-.8 2.7-2.4 3.8l3.7 2.9c2.3-2.1 3.7-5.2 3.7-8.8z"/><path fill="#34A853" d="M12 24c3.2 0 5.9-1.1 7.9-2.9l-3.7-2.9c-1 .7-2.4 1.2-4.2 1.2-3.2 0-5.9-2.1-6.8-5l-3.9 3C3.3 21.3 7.3 24 12 24z"/><path fill="#FBBC05" d="M5.2 14.4c-.2-.7-.4-1.5-.4-2.4s.1-1.7.4-2.4l-3.9-3C.5 8.2 0 10 0 12s.5 3.8 1.3 5.4l3.9-3z"/><path fill="#EA4335" d="M12 4.7c1.8 0 3 .8 3.7 1.4l3.3-3.2C17.9 1.1 15.2 0 12 0 7.3 0 3.3 2.7 1.3 6.6l3.9 3c.9-2.8 3.6-4.9 6.8-4.9z"/></svg>';
const AUTH_MARK = '<span class="auth-mark-img" aria-hidden="true"><img class="mk-d" src="assets/letter-dark.svg" alt=""><img class="mk-l" src="assets/letter-light.svg" alt=""></span>';
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const OAUTH_PENDING = 'letter.oauthPending';
const appUrl = () => location.origin + BASE;
let AUTH = null, authFlash = '';
(function oauthReturn() {
  try {
    const qs = new URLSearchParams(location.search), h = new URLSearchParams(location.hash.replace(/^#/, ''));
    const failed = !!(qs.get('error') || h.get('error') || qs.get('error_code') || h.get('error_code'));
    const pending = sessionStorage.getItem(OAUTH_PENDING), ok = !!(qs.get('code') || h.get('access_token'));
    if (pending) sessionStorage.removeItem(OAUTH_PENDING);
    if (failed) history.replaceState(null, '', location.pathname);
    if (failed || (pending && !ok)) authFlash = 'Google sign-in didn’t go through. Try again, or use your email and password.';
  } catch (e) {}
})();
function authMsg(e) {
  const m = errMsg(e);
  if (/invalid login credentials/i.test(m)) return 'That email and password don’t match an account. Check the password, or that this email has an account.';
  if (/email not confirmed/i.test(m)) return 'This account isn’t confirmed yet. Open the confirmation email, then sign in.';
  if (/banned/i.test(m)) return 'This account has been turned off.';
  if (/signups? not allowed|signup is disabled/i.test(m)) return 'Letter accounts are created by the owner.';
  if (/failed to fetch|network|reach letter/i.test(m)) return 'Can’t reach Letter. Check your connection and try again.';
  if (/rate limit|too many/i.test(m)) return 'Too many tries. Wait a minute and try again.';
  return m;
}
async function providerOn(name) {
  try { const r = await fetch(`${R.SB_URL}/auth/v1/settings`, { headers: { apikey: R.SB_KEY } }); if (!r.ok) return true; const j = await r.json(); return !j || !j.external || j.external[name] !== false; }
  catch (e) { return true; }
}
const passkeyOk = () => !!(window.PublicKeyCredential && sb.auth && typeof sb.auth.signInWithPasskey === 'function');
// The picture on the right: an inbox card, in the same floating-card treatment as Daylight's month and Shelf's Drive
function authArt() {
  const rows = [['#4C8DFF', 'Maya Chen', 'Homepage review, final round', true], ['#E5534B', 'Northwind Air', 'Your trip to Lisbon is confirmed', true], ['#4DBDB3', 'Sam Ortiz', 'Notes from Thursday', false], ['#E0AE57', 'Studio North', 'Invoice 0412', false]];
  const rowHtml = rows.map(([c, who, subj, unread]) => `<div class="auth-art-mail${unread ? ' on' : ''}"><i class="auth-art-dot" style="background:${c}"></i><span class="auth-art-who">${who}</span><span class="auth-art-subj">${subj}</span></div>`).join('');
  return `<div class="auth-art"><div class="auth-art-float"><div class="auth-art-card">
      <div class="auth-art-top"><p class="auth-art-label">Inbox</p><span class="auth-art-count">2 new</span></div>${rowHtml}
      <p class="auth-art-label">Accounts</p><div class="auth-art-accts"><span><i style="background:#4C8DFF"></i>Gmail</span><span><i style="background:#E5534B"></i>Gmail</span><span><i style="background:#4DBDB3"></i>Outlook</span></div></div></div>
    <p class="auth-art-tag"><b>Every inbox in one place.</b><span>Your Gmail and Outlook accounts in one calm inbox. One account with Daylight, Shelf and Recall.</span></p></div>`;
}
function authPill(id, label, input, eye) {
  return `<div class="auth-field"><div class="auth-pill" data-pill-for="${id}"><label class="auth-pill-label" for="${id}">${label}</label>${input}${eye ? `<button type="button" class="auth-eye" data-eye="${id}" aria-label="Show password" title="Show password">${ic('eye')}</button>` : ''}</div></div>`;
}
function authInner(mode, note) {
  const flash = (txt, kind = 'error') => txt ? `<div class="auth-msg is-${kind}" role="${kind === 'error' ? 'alert' : 'status'}"><span class="m-ic">${ic(kind === 'error' ? 'info' : 'check')}</span><span>${esc(txt)}</span></div>` : '';
  const head = (h, sub) => `<div class="auth-mark">${AUTH_MARK}</div><h1 class="auth-headline">${h}</h1>${sub ? `<p class="auth-subline">${esc(sub)}</p>` : ''}`;
  const email = authPill('au-email', 'Email', '<input class="auth-pill-input" id="au-email" type="email" autocomplete="email" inputmode="email" placeholder="Email address" required>');
  if (mode === 'sent') return head('Check your email') + `<div class="auth-sent"><span class="auth-sent-ic">${ic('check')}</span><p>${esc(note)}</p></div><button type="button" class="auth-primary" data-mode="in">Back to sign in</button>`;
  if (mode === 'reset') return head('Forgot password?', 'Enter the email for your account and we’ll send you a link to reset it.') + `<div class="auth-fields">${email}</div><div class="auth-err" id="au-err" role="alert"></div><button type="submit" class="auth-primary">Send reset link</button><div class="auth-back-row"><button type="button" class="auth-back" data-mode="in">Back to sign in</button></div>`;
  if (mode === 'newpw') return head('Set a new password', 'At least 8 characters.') + `<div class="auth-fields">${authPill('au-pw', 'New password', '<input class="auth-pill-input" id="au-pw" type="password" autocomplete="new-password" minlength="8" placeholder="Create a new password" required>', true)}</div><div class="auth-err" id="au-err" role="alert">${esc(note)}</div><button type="submit" class="auth-primary">Save password</button>`;
  const f = note || authFlash; authFlash = '';
  return head('Sign in') + `<div class="auth-fields">${email}${authPill('au-pw', 'Password', '<input class="auth-pill-input" id="au-pw" type="password" autocomplete="current-password" placeholder="Your password" required>', true)}</div>
    <div class="auth-err" id="au-err" role="alert"></div>
    <button type="submit" class="auth-primary">Log in</button>
    <div class="auth-forgot-row"><button type="button" class="auth-forgot" data-mode="reset">Forgot password?</button></div>
    ${flash(f)}
    <div class="auth-methods"><div class="auth-divider"><span>or</span></div><button type="button" class="auth-social" data-google><span class="auth-social-ic">${G_COLOR}</span><span>Continue with Google</span></button>${passkeyOk() ? `<button type="button" class="auth-social" data-passkey><span class="auth-social-ic">${ic('key')}</span><span>Use a passkey</span></button>` : ''}</div>`;
}
function showAuth(mode = 'in', note = '') {
  closeMenu(); layers.slice().reverse().forEach((l) => l.close());
  let first = false;
  if (!AUTH) {
    first = true;
    AUTH = document.createElement('div'); AUTH.className = 'signed-out auth-screen is-enter'; AUTH.setAttribute('role', 'dialog'); AUTH.setAttribute('aria-modal', 'true'); AUTH.setAttribute('aria-label', 'Sign in to Letter');
    AUTH.innerHTML = `<section class="auth-form-panel"><div class="auth-topbar"><span class="auth-brand">${AUTH_MARK}<span class="auth-wordmark">Letter</span></span><button type="button" class="auth-theme-btn" data-theme-toggle></button></div>
      <form class="auth-form-wrap" novalidate><div class="auth-form-inner"></div></form></section>
      <aside class="auth-visual-panel" aria-hidden="true"><span class="auth-visual-word">Letter</span>${authArt()}</aside>`;
    document.body.appendChild(AUTH);
    const tb = AUTH.querySelector('[data-theme-toggle]');
    const paintTb = () => { const dk = document.documentElement.dataset.theme !== 'light'; tb.innerHTML = ic(dk ? 'sun' : 'moon'); tb.title = tb.ariaLabel = dk ? 'Switch to light theme' : 'Switch to dark theme'; };
    paintTb(); tb.onclick = () => { S.cfg.theme = document.documentElement.dataset.theme === 'light' ? 'dark' : 'light'; R.saveLocal(); R.applyTheme(); paintTb(); };
    setTimeout(() => AUTH && AUTH.classList.remove('is-enter'), 900);
  }
  AUTH.dataset.mode = mode;
  const f = AUTH.querySelector('form'), inner = AUTH.querySelector('.auth-form-inner');
  const keep = (AUTH.querySelector('#au-email') || {}).value || '';
  inner.innerHTML = authInner(mode, note);
  const em = AUTH.querySelector('#au-email'); if (em && keep) em.value = keep;
  const err = AUTH.querySelector('#au-err') || { textContent: '' };
  const busy = (on) => $$('.auth-primary, .auth-social', AUTH).forEach((b) => { b.disabled = on; });
  AUTH.querySelectorAll('[data-pill-for]').forEach((p) => { p.onclick = (e) => { if (!e.target.closest('button')) p.querySelector('input').focus(); }; });
  AUTH.querySelectorAll('[data-mode]').forEach((b) => { b.onclick = () => showAuth(b.dataset.mode); });
  AUTH.querySelectorAll('[data-eye]').forEach((b) => { b.onclick = () => { const i = AUTH.querySelector('#' + b.dataset.eye), show = i.type === 'password'; i.type = show ? 'text' : 'password'; b.ariaLabel = b.title = show ? 'Hide password' : 'Show password'; b.classList.toggle('on', show); i.focus(); }; });
  const gb = AUTH.querySelector('[data-google]');
  if (gb) gb.onclick = async () => {
    err.textContent = ''; busy(true);
    try {
      if (!(await providerOn('google'))) { busy(false); err.textContent = 'Google sign-in isn’t turned on yet. Use your email and password for now.'; return; }
      try { sessionStorage.setItem(OAUTH_PENDING, String(Date.now())); sessionStorage.setItem('letter.after', curPath() + location.search); } catch (e) {}
      await q(sb.auth.signInWithOAuth({ provider: 'google', options: { redirectTo: appUrl() } }));
      setTimeout(() => { if (gb.isConnected) busy(false); }, 6000);
    } catch (e) { busy(false); err.textContent = 'We couldn’t start Google sign-in. Please try again.'; }
  };
  const pk = AUTH.querySelector('[data-passkey]');
  if (pk) pk.onclick = async () => {
    err.textContent = ''; busy(true);
    try { const r = await sb.auth.signInWithPasskey(); if (r && r.error) throw r.error; busy(false); }
    catch (e) {
      busy(false); const m = String(((e && e.name) || '') + ' ' + ((e && e.message) || '')).toLowerCase();
      err.textContent = /notallowed|abort|cancel|timed out/.test(m) ? 'Passkey sign-in was cancelled.' : /not enabled|disabled|not supported|unsupported/.test(m) ? 'Passkeys aren’t turned on yet.' : 'We couldn’t sign you in with that passkey. Try again or use your password.';
    }
  };
  f.onsubmit = async (e) => {
    e.preventDefault(); err.textContent = '';
    if (mode === 'sent') return;
    const email = ((AUTH.querySelector('#au-email') || {}).value || '').trim().toLowerCase(), pw = (AUTH.querySelector('#au-pw') || {}).value || '';
    if (mode !== 'newpw' && !EMAIL_RE.test(email)) { err.textContent = 'Enter a valid email address'; return; }
    if (mode === 'newpw' && pw.length < 8) { err.textContent = 'Use at least 8 characters'; return; }
    if (mode === 'in' && !pw) { err.textContent = 'Enter your password'; return; }
    const btn = f.querySelector('[type=submit]'); busy(true); const lbl = btn.textContent; btn.textContent = 'One moment…';
    try {
      if (mode === 'in') await q(sb.auth.signInWithPassword({ email, password: pw }));
      else if (mode === 'reset') { await q(sb.auth.resetPasswordForEmail(email, { redirectTo: appUrl() })); return showAuth('sent', `If ${email} has an account, a link to reset the password is on its way. It can take a minute to arrive.`); }
      else if (mode === 'newpw') { await q(sb.auth.updateUser({ password: pw })); hideAuth(); toast('Password updated'); if (!S.loaded) enterApp((await sb.auth.getUser()).data.user); }
    } catch (ex) { err.textContent = authMsg(ex); }
    if (btn.isConnected) { busy(false); btn.textContent = lbl; }
  };
  window.addEventListener('pageshow', () => { if (AUTH) busy(false); }, { once: true });
  setTimeout(() => { const i = AUTH && AUTH.querySelector('input'); if (i && (!first || matchMedia('(min-width: 900px)').matches)) i.focus(); }, 30);
}
function hideAuth(now) { if (!AUTH) return; const a = AUTH; AUTH = null; if (now || R.calmMotion()) return a.remove(); a.classList.add('out'); setTimeout(() => a.remove(), 220); }
const recovering = () => !!AUTH && AUTH.dataset.mode === 'newpw';
async function signOut() {
  closeMenu(); layers.slice().reverse().forEach((l) => l.close());
  R.guard = null;
  try { await sb.auth.signOut(); } catch (e) { R.fail(e, 'Couldn’t sign out'); }
}
R.signOut = signOut;

// ---------- Boot ----------
function hideBoot() { const b = $('#boot'); if (!b || b.classList.contains('out')) return; b.classList.add('out'); setTimeout(() => b.remove(), 260); }
function showBoot() {
  if ($('#boot')) return;
  const b = document.createElement('div'); b.className = 'boot'; b.id = 'boot';
  b.innerHTML = `<div class="boot-card"><span class="brand-tile" aria-hidden="true"><img class="mk-d" src="assets/letter-dark.svg" alt=""><img class="mk-l" src="assets/letter-light.svg" alt=""></span><span class="spin" role="progressbar" aria-label="Loading Letter"></span></div>`;
  document.body.appendChild(b);
}
function clearData() {
  R.stopProfileSync && R.stopProfileSync();
  Object.assign(S, { me: { id: null, email: '', name: '', avatarUrl: null }, meta: {}, accounts: [], labels: [], counts: {}, config: null, loaded: false });
  R.stopLive && R.stopLive();
  $('#side').innerHTML = ''; $('#content').innerHTML = '';
}
// One loading screen for the whole start: the page paints once, with real data, in its final place.
async function enterApp(user) {
  if (!user) return;
  if (S.me.id === user.id) { S.meta = user.user_metadata || {}; R.applyProfile(); if (S.loaded) renderSide(); if (!recovering()) hideAuth(); return; }
  clearData();
  S.me = { id: user.id, email: user.email || '', name: '' }; S.meta = user.user_metadata || {}; R.applyProfile();
  if (!recovering()) { showBoot(); hideAuth(true); }
  const after = sessionStorage.getItem('letter.after'); if (after != null) { sessionStorage.removeItem('letter.after'); }
  if (location.search && !/[?&](a|l|q)=/.test(location.search)) history.replaceState(null, '', location.pathname);
  if (after) history.replaceState(null, '', BASE + after);
  // What was on screen last time shows at once; fresh mail replaces it as it arrives.
  const cached = !recovering() && R.restoreSnapshot(user.id);
  if (cached) { route(); hideAuth(); hideBoot(); }
  try { await R.loadAll(); }
  catch (e) {
    if (S.me.id !== user.id) return;
    if (cached) return R.fail(e, 'Couldn’t refresh your mail', () => location.reload());
    hideBoot(); renderSide(); $('#content').innerHTML = R.emptyHtml('info', 'Couldn’t load Letter', esc(errMsg(e)), '<button class="btn primary" data-act="reload">Try again</button>'); return;
  }
  if (S.me.id !== user.id) return;
  // Pictures that every page shows are decoded before the first paint, so nothing pops in afterwards
  await Promise.race([Promise.all([S.me.avatarUrl, 'assets/letter-dark.svg', 'assets/letter-light.svg'].filter(Boolean).map((src) => new Promise((res) => { const im = new Image(); im.onload = im.onerror = res; im.src = src; }))), R.sleep(1500)]);
  route();
  if (R.startProfileSync && !R.demo) R.startProfileSync();
  if (!recovering()) hideAuth(); hideBoot();
  if (!R.demo) await maybeConsent();
  R.startLive && R.startLive();
  connectResult();
}
// The profile (name, photo, email) is the shared account's. A change made in Daylight or Shelf shows up here as soon as
// you come back to Letter: the account is read fresh from the server whenever the tab is shown again, and every minute.
let profT = 0;
async function refreshProfile() {
  if (!S.me.id || Date.now() - profT < 5000) return; profT = Date.now();
  try {
    const { data, error } = await sb.auth.getUser(); if (error || !data || !data.user || data.user.id !== S.me.id) return;
    const before = JSON.stringify([S.me.name, S.me.avatarUrl, S.me.email]);
    S.meta = data.user.user_metadata || {}; S.me.email = data.user.email || S.me.email; R.applyProfile();
    if (JSON.stringify([S.me.name, S.me.avatarUrl, S.me.email]) !== before) { renderSide(); if (!R.guard && !(R.settingsOpen && R.settingsOpen())) R.rerender(); }
  } catch (e) {}
}
R.refreshProfile = refreshProfile;
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') refreshProfile(); });
addEventListener('focus', refreshProfile);
setInterval(() => { if (document.visibilityState === 'visible') refreshProfile(); }, 60 * 1000);
function onAuth(ev, session) {
  if (ev === 'PASSWORD_RECOVERY') { hideBoot(); return showAuth('newpw'); }
  if (session && session.user) { if (ev !== 'TOKEN_REFRESHED') enterApp(session.user); return; }
  if (ev === 'SIGNED_OUT' || ev === 'INITIAL_SESSION') {
    if (ev === 'SIGNED_OUT' && R.dropSnapshot) { R.dropSnapshot(); S.wroteTo = null; }
    const wasIn = !!S.me.id;
    showAuth('in'); clearData(); hideBoot(); R.updateTitle();
    if (wasIn) { history.replaceState(null, '', BASE); toast('Signed out'); }
  }
}
// After Google or Microsoft sends you back: say what happened, in plain words.
function connectResult() {
  let r = null; try { r = JSON.parse(sessionStorage.getItem(CONNECT_KEY) || 'null'); sessionStorage.removeItem(CONNECT_KEY); } catch (e) {}
  if (!r) return;
  if (r.ok) { const a = S.accounts.find((x) => x.id === r.ok); toast(`${a ? a.email : 'Account'} is connected. The first sync is bringing in the last 60 days.`); return; }
  openDialog({ title: r.code === 'admin_consent' ? 'Your organization has to approve Letter' : 'The account wasn’t connected', body: `<p>${esc(r.msg || 'Something went wrong while connecting.')}</p>`, foot: '<button class="btn primary" data-cancel>OK</button>' });
}
R.applyTheme();
// Local preview with sample data (localhost only, ?demo=1): no sign-in, nothing leaves the page. See js/demo.js.
if (R.demo) { setTimeout(() => (R.demoSignedOut ? (showAuth('in'), hideBoot()) : enterApp(R.demoUser)), 0); }
else sb.auth.onAuthStateChange((ev, session) => { setTimeout(() => onAuth(ev, session), 0); });
})();

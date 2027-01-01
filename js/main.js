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
  closeMenu(); R.dropMenus(); if (R.dropPops) R.dropPops();
  closeDrawer();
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
  const setQ = (v, now) => { qx.hidden = !v; kb.hidden = !!v; clearTimeout(t); t = setTimeout(() => onQ(v), now ? 0 : R.store && R.store.complete ? 110 : 240); };
  // The suggestions step aside as you type, so the results can be seen filtering.
  qi.oninput = () => { setQ(qi.value); if (opts.popup && !qi.value) openPop(qi, setQ); else closePop(); };
  qi.addEventListener('search', () => { if (!qi.value) { setQ('', true); closePop(); } });
  if (opts.popup) { qi.onfocus = () => { if (!(R.MAIL || {}).label) qi.placeholder = 'Try from: or has:attachment'; openPop(qi, setQ); }; qi.onclick = () => openPop(qi, setQ); qi.onblur = () => { qi.placeholder = qi.getAttribute('aria-label'); setTimeout(() => { if (document.activeElement !== qi) closePop(); }, 150); }; }
  qi.onkeydown = (e) => {
    const its = POP ? [...POP.querySelectorAll('[data-pi]')] : [], cur = its.findIndex((x) => x.classList.contains('kb'));
    const mark = (n) => its.forEach((x, i) => x.classList.toggle('kb', i === n));
    if (its.length && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) { e.preventDefault(); return mark(e.key === 'ArrowDown' ? (cur + 1) % its.length : (cur <= 0 ? its.length - 1 : cur - 1)); }
    if (e.key === 'Enter') { if (cur >= 0) { e.preventDefault(); return its[cur].dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true })); } remember(qi.value); closePop(); setQ(qi.value, true); }
    if (e.key === 'Escape') { e.stopPropagation(); if (POP) return closePop(); if (qi.value) { qi.value = ''; setQ('', true); } else qi.blur(); }
    if (e.key === 'ArrowDown') { e.preventDefault(); qi.blur(); R.MAIL && (R.MAIL.kb = true); }
  };
  // Clearing shows the real list at once, and leaves the filter popup shut.
  qx.onclick = (e) => { e.preventDefault(); qi.value = ''; setQ('', true); clearTimeout(t); onQ(''); closePop(); qi.blur(); };
  if (keep) { qi.focus(); qi.setSelectionRange(qi.value.length, qi.value.length); closePop(); }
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
  const accts = S.accounts.length > 1 ? S.accounts.map((a) => `<button data-pi data-add="account:${esc(a.email)}">${R.provLogo(a)}<span>${esc(R.accFull(a))}</span></button>`).join('') : '';
  const folders = (R.MAIL || {}).label ? '' : (R.folderNames ? R.folderNames() : []).slice(0, 8).map((n) => `<button data-pi data-add="${esc(/\s/.test(n) ? `folder:"${n}"` : 'folder:' + n)}">${ic('folder', 'xs')}<span>${esc(n.split('/').join(' / '))}</span></button>`).join('');
  if (!POP) { POP = document.createElement('div'); POP.className = 'spop'; POP.setAttribute('role', 'listbox'); POP.setAttribute('aria-label', 'Search suggestions'); document.body.appendChild(POP); }
  const saved = R.savedSearches ? R.savedSearches() : [];
  POP.innerHTML = `${has ? `<button class="sp-rec" data-pi data-save="${esc(has)}">${ic('plus', 'sm')}<span>Save this search</span></button>` : ''}${saved.length ? `<div class="mh">Saved</div>${saved.map((x) => `<button class="sp-rec" data-pi data-set="${esc(x.q)}">${ic('search', 'sm')}<span>${esc(x.name)}</span></button>`).join('')}` : ''}${rec.length ? `<div class="mh">Recent</div>${rec.map((x) => `<button class="sp-rec" data-pi data-set="${esc(x)}">${ic('clock', 'sm')}<span>${esc(x)}</span></button>`).join('')}` : ''}
    <div class="mh">Filters</div><div class="sp-chips">${chips.map(([l, v]) => `<button data-pi data-add="${v}">${l}</button>`).join('')}</div>
    ${folders ? `<div class="mh">In a folder</div><div class="sp-chips">${folders}</div>` : ''}
    ${accts ? `<div class="mh">In one account</div><div class="sp-chips">${accts}</div>` : ''}
    <div class="sp-hint">Also <code>in:spam</code> <code>folder:travel</code> <code>before:2026-12-01</code> <code>older_than:1y</code></div>`;
  const box = qi.closest('.tb-search').getBoundingClientRect();
  POP.style.left = box.left + 'px'; POP.style.top = box.bottom + 6 + 'px'; POP.style.width = box.width + 'px';
  POP.onmousedown = (e) => {
    e.preventDefault(); const b = e.target.closest('[data-pi]'); if (!b) return;
    if (b.dataset.save != null) { closePop(); return R.saveSearch(b.dataset.save); }
    if (b.dataset.set != null) { qi.value = b.dataset.set; closePop(); remember(qi.value); return setQ(qi.value, true); }
    const v = b.dataset.add; qi.value = (qi.value.trim() + ' ' + v).trim(); qi.focus();
    if (v.endsWith(':')) { qi.setSelectionRange(qi.value.length, qi.value.length); return; }
    closePop(); remember(qi.value); setQ(qi.value, true);
  };
}
R.closeSearchPop = closePop;
addEventListener('resize', closePop);
R.renderToolbar = renderToolbar;
// Collapsed to icons, the sidebar names each one in a tooltip beside it (the browser's own is slow and easy to miss).
let TIP = null;
function hideTip() { if (TIP) { TIP.remove(); TIP = null; } }
function showTip(el) {
  if (!el || !(railOn() || tabletRail.matches)) return;
  const label = el.getAttribute('title') || el.dataset.tipr; if (!label) return;
  el.dataset.tipr = label; el.removeAttribute('title'); hideTip();
  TIP = document.createElement('div'); TIP.className = 'rail-tip'; TIP.setAttribute('role', 'tooltip'); TIP.textContent = label;
  document.body.appendChild(TIP);
  const b = el.getBoundingClientRect(); TIP.style.left = b.right + 10 + 'px'; TIP.style.top = Math.max(6, b.top + b.height / 2 - TIP.offsetHeight / 2) + 'px';
}
for (const [ev, fn] of [['mouseover', (e) => showTip(e.target.closest('button'))], ['focusin', (e) => showTip(e.target.closest('button'))], ['mouseout', hideTip], ['focusout', hideTip], ['click', hideTip]]) $('#sidebar').addEventListener(ev, fn);
$('#toolbar').addEventListener('click', (e) => {
  if (!e.target.closest('button, a') || e.target.closest('[data-act], [data-go], [data-back], .search')) return;
  const c = $('#content'); if (typeof c.onclick === 'function') c.onclick(e);
});
document.addEventListener('keydown', (e) => { const typing = /^(INPUT|TEXTAREA|SELECT)$/.test((document.activeElement || {}).tagName || '') || (document.activeElement || {}).isContentEditable; if (!typing && !e.metaKey && !e.ctrlKey && !R.layers.length && !R.menu.el && S.loaded) { if (e.key === ',') { e.preventDefault(); return R.openSettings(); } if (e.key === '?' && R.route.name !== 'mail') { e.preventDefault(); return R.shortcutsDialog(); } } if (e.key === '/' && !e.metaKey && !e.ctrlKey && !/^(INPUT|TEXTAREA|SELECT)$/.test((document.activeElement || {}).tagName || '') && !(document.activeElement || {}).isContentEditable && !R.layers.length && $('#tb-q')) { e.preventDefault(); $('#tb-q').focus(); } });

// ---------- Sidebar (Linear / Notion): two-line brand, Compose pill, mailboxes, collapsible accounts and folders, profile ----------
const RAIL_KEY = 'letter.rail', SEC_KEY = 'letter.sideClosed';
const railOn = () => { try { return localStorage.getItem(RAIL_KEY) === '1'; } catch (e) { return false; } };
function setRail(on) {
  try { localStorage.setItem(RAIL_KEY, on ? '1' : '0'); } catch (e) {}
  closeMenu(); document.documentElement.classList.toggle('side-rail', on); renderSide();
  const f = $(on ? '#sidebar .sidebar-expand' : '#collapseBtn'); if (f) f.focus({ preventScroll: true });
}
// Phones (below 640px): the sidebar is Daylight's off-canvas drawer.
function openDrawer() {
  if (innerWidth >= 640) return;
  if (railOn()) setRail(false);
  $('#sidebar').classList.add('drawer-open');
  if (!$('#drawerBackdrop')) { const bd = document.createElement('div'); bd.id = 'drawerBackdrop'; bd.onmousedown = (e) => {
    const am = R.menu.el && R.menu.el.classList.contains('app-menu') ? R.menu.el : null;
    if (!am) return closeDrawer();
    e.preventDefault(); const b = am._anchor; closeMenu(); if (b && b.isConnected) b.focus({ preventScroll: true });   // the menu goes first; the drawer stays
  }; document.body.appendChild(bd); }
}
function closeDrawer() { const sb0 = $('#sidebar'); if (sb0) sb0.classList.remove('drawer-open'); const bd = $('#drawerBackdrop'); if (bd) bd.remove(); }
const drawerOpen = () => !!$('#sidebar.drawer-open');
addEventListener('resize', () => { if (innerWidth >= 640 && drawerOpen()) closeDrawer(); });
const closedSecs = () => { try { return JSON.parse(localStorage.getItem(SEC_KEY) || '[]'); } catch (e) { return []; } };
function toggleSec(k) { const c = closedSecs(); const i = c.indexOf(k); i > -1 ? c.splice(i, 1) : c.push(k); try { localStorage.setItem(SEC_KEY, JSON.stringify(c)); } catch (e) {} renderSide(); }
let labelsAll = false;
const FOLDERS = R.FOLDERS;
R.accInitial = (a) => {
  const key = (x) => (String(x.label || x.display_name || x.email || '?').replace(/[^\p{L}\p{N}]/gu, '') || '?').toUpperCase(), k = key(a);
  const same = (S.accounts || []).map(key).filter((o) => o !== k && o[0] === k[0]);
  if (!same.length) return k[0];
  let i = 1; while (i < k.length - 1 && same.every((o) => o[i] === k[i])) i++;   // the first letter that tells them apart
  return k[0] + (k[i] || '');
};
R.accName = (a) => a.label && a.label !== S.me.name ? a.label : a.email;
// How an account is named wherever mail is tied to it: its provider and full address.
R.accFull = (a) => `${R.provName(a)} (${a.email})`;
R.accAv = (a, cls = '') => `<i class="acc-av ${cls}" style="--c:${a.color}" aria-hidden="true">${esc(R.accInitial(a))}</i>`;
const num = (n) => (n > 999 ? '999+' : String(n));
// The sidebar is Daylight's, element for element (css/sidebar.css is copied from its stylesheet); only what's inside differs.
// Daylight's icons and its icon() wrapper, so strokes and sizes match too.
const DL_ICONS = {
  plus: '<path d="M5 12h14"/><path d="M12 5v14"/>', chevD: '<path d="m6 9 6 6 6-6"/>', chevU: '<path d="m18 15-6-6-6 6"/>',
  collapse: '<path d="m11 17-5-5 5-5"/><path d="m18 17-5-5 5-5"/>', expand: '<path d="m6 17 5-5-5-5"/><path d="m13 17 5-5-5-5"/>',
  switch: '<path d="m7 15 5 5 5-5"/><path d="m7 9 5-5 5 5"/>',
  dotsV: '<circle cx="12" cy="5" r="1.6" fill="currentColor" stroke="none"/><circle cx="12" cy="12" r="1.6" fill="currentColor" stroke="none"/><circle cx="12" cy="19" r="1.6" fill="currentColor" stroke="none"/>',
};
const dlIcon = (name, size = 18) => `<svg class="ic" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${DL_ICONS[name]}</svg>`;
const rowIcon = (name) => ic(name).replace('<svg class="', '<svg width="18" height="18" class="ic ');
// Collapsed, unread is a dot; waiting drafts show nothing there.
const sideCount = (n, what) => `<span class="rail-hide side-num" aria-label="${n} ${what}">${num(n)}</span>${what === 'unread' ? '<b class="rail-badge" aria-hidden="true"></b>' : ''}`;
let sideHtml = '';
// The list fades out above the profile while there is more of it below.
function sideEdge() { const s = $('#sidebar .side-scroll'); if (s) s.classList.toggle('more', s.scrollTop + s.clientHeight < s.scrollHeight - 4); }
addEventListener('resize', sideEdge);
const tabletRail = matchMedia('(min-width: 640px) and (max-width: 899px)');   // the width where the sidebar is only its icons
tabletRail.addEventListener('change', () => { closeMenu(); if (S.me && $('#sidebar').firstElementChild) renderSide(); });
function renderSide() {
  const rail = railOn(); document.documentElement.classList.toggle('side-rail', rail);
  const side = $('#sidebar'); side.classList.toggle('rail', rail);
  const M = R.MAIL || {}, setOpen = R.settingsOpen && R.settingsOpen();
  const onMail = R.route.name === 'mail' && !setOpen;
  const curFolder = onMail && !M.q ? M.folder : '';
  const closed = closedSecs();
  const showCount = (R.lookOf ? R.lookOf('unreadCount') : S.cfg.unreadCount) !== 'hide';
  // One rule for counts: unread mail on Inbox, accounts and folders, and how much waits in Drafts and Spam. Zero shows nothing.
  const WHAT = { inbox: 'unread', drafts: 'saved', spam: 'in Spam' };
  const sideRow = (attrs, icon, label, on, extra = '') => `<button class="side-row${on ? ' active' : ''}" ${attrs} title="${esc(label)}" aria-current="${!!on}">${rowIcon(icon)}<span class="rail-hide">${esc(label)}</span>${extra}</button>`;
  const nav = ([key, label, icon]) => {
    const n = WHAT[key] ? (S.counts[key] || 0) : 0;
    return sideRow(`data-act="folder" data-f="${key}"`, icon, label, curFolder === key && !M.label, n && showCount ? sideCount(n, WHAT[key]) : '');
  };
  // Accounts and folders use Daylight's calendar rows: its section header with + and collapse, then one row each.
  const section = (k, title, addAct, addTitle, rows) => {
    // With no folders there is just the one "New folder" row under the heading.
    if (k === 'labels' && !byName.length) return `<div class="side-label rail-hide"><span>${title}</span></div><div class="cal-list">${rows}</div>`;
    const open = !closed.includes(k);
    return `<div class="side-label rail-hide"><span>${title}</span><span class="side-label-actions"><button class="side-label-btn add" data-act="${addAct}" title="${addTitle}" aria-label="${addTitle}">${dlIcon('plus', 16)}</button><button class="side-label-btn" data-act="sec" data-k="${k}" title="${open ? 'Collapse section' : 'Expand section'}" aria-label="${open ? 'Collapse' : 'Expand'} ${title}" aria-expanded="${open}">${dlIcon(open ? 'chevU' : 'chevD', 16)}</button></span></div>`
      + (rail || open ? `<div class="cal-list">${rows}</div>` : '');
  };
  // The account filter. The mailbox above stays the one highlighted row; the chosen account gets a tick, and
  // choosing it again goes back to every account.
  const acctRow = (a) => {
    const on = M.account === a.id;
    const n = S.counts['a:' + a.id] || 0, warn = a.status !== 'active' || R.isStale(a);
    const tip = `${a.email}${warn ? ' · ' + R.acctProblem(a) : ''}${n ? ' · ' + n + ' unread' : ''}${on ? ' · showing only this account. Choose again to show all.' : ''}`;
    return `<button class="cal-row acct" data-act="account" data-id="${on && onMail ? '' : a.id}" aria-pressed="${on}" title="${esc(tip)}"><span class="cal-check row-prov">${R.provLogo(a)}${n && showCount ? '<b class="rail-badge" aria-hidden="true"></b>' : ''}</span><span class="cal-name"><span class="em-user">${esc(a.email.split('@')[0])}</span><span class="em-host">@${esc(a.email.split('@')[1] || '')}</span></span>${warn ? `<span class="row-warn">${ic('warn', 'xs')}</span>` : ''}${on ? `<span class="row-end">${ic('check', 'xs')}</span>` : ''}${showCount ? `<span class="row-end side-num rail-hide">${n ? num(n) : ''}</span>` : ''}</button>`;
  };
  const uls = (S.labels || []).filter((l) => l.kind === 'user' && (!M.account || l.account_id === M.account));
  const byName = []; uls.forEach((l) => { if (!byName.some((x) => x.name.toLowerCase() === l.name.toLowerCase())) byName.push(l); });
  byName.sort((x, y) => x.name.toLowerCase().localeCompare(y.name.toLowerCase()));
  const openName = onMail && M.label ? R.folderName().toLowerCase() : '';
  const labelRow = (l) => {
    const path = l.name.split('/'), depth = path.length > 1 && byName.some((x) => x.name.toLowerCase() === path.slice(0, -1).join('/').toLowerCase()) ? path.length - 1 : 0;
    const sel = openName === l.name.toLowerCase(), n = S.counts['f:' + l.name.toLowerCase()] || 0, leaf = depth ? path[path.length - 1] : path.join(' / ');
    const tint = l.color ? ` style="color:${esc(l.color)}"` : '';
    return `<div class="cal-row folder${sel ? ' active' : ''}"${rail ? '' : ` style="padding-left:${8 + Math.min(depth, 3) * 16}px"`}><button class="folder-hit" data-act="label" data-id="${l.id}" aria-current="${sel}" title="${esc(l.name)}${n ? ` · ${n} unread` : ''}"><span class="cal-check row-prov"${tint}>${ic('folder', 'sm')}${n && showCount ? '<b class="rail-badge" aria-hidden="true"></b>' : ''}</span><span class="cal-name">${esc(leaf)}</span></button>${n && showCount ? `<span class="row-end side-num rail-hide" aria-label="${n} unread">${num(n)}</span>` : ''}<button class="cal-menu-btn icon-btn" data-x="folder-menu" data-n="${esc(l.name)}" aria-haspopup="menu" aria-label="Options for ${esc(l.name)}">${dlIcon('dotsV', 15)}</button></div>`;
  };
  const labels = (labelsAll ? byName : byName.slice(0, 6)).map(labelRow).join('')
    + (!byName.length ? `<button class="cal-row" data-act="add-label"><span class="cal-check row-prov">${dlIcon('plus', 16)}</span><span class="cal-name off">New folder</span></button>` : '')
    + (byName.length > 6 ? `<button class="cal-row" data-act="labels-more"><span class="cal-check row-prov">${dlIcon(labelsAll ? 'chevU' : 'chevD', 16)}</span><span class="cal-name off">${labelsAll ? 'Show fewer' : `Show ${byName.length - 6} more`}</span></button>` : '');
  const mark = '<span class="logo-tile"><img class="daylight-mark daylight-mark-light" src="assets/letter-light.svg" alt="" width="38" height="38"><img class="daylight-mark daylight-mark-dark" src="assets/letter-dark.svg" alt="" width="38" height="38"></span>';
  const create = rail
    ? `<button class="sidebar-add-rail" data-act="compose" title="Compose (c)" aria-label="Compose">${ic('pencil')}</button>`
    : `<div class="create-pill"><button class="create-main" data-act="compose" title="Compose (c)" aria-label="Compose">${dlIcon('plus', 20)}<span class="create-label">Compose</span></button></div>`;
  const who = S.me.name || S.me.email || '';
  const initials = who.trim().split(/\s+/).map((w) => w.charAt(0).toUpperCase()).slice(0, 2).join('') || '?';
  // Apps are switched from the open sidebar only. Collapsed, the chevrons open the sidebar first, then the menu.
  const shut = rail || tabletRail.matches;
  const brandInner = `${mark}<span class="rail-hide brand-text"><span class="brand-name">Letter</span><span class="brand-sub">Personal mail</span></span>`;
  const brand = rail && !tabletRail.matches ? `<button type="button" class="brand-home app-switch" data-act="rail-apps" title="Switch app" aria-label="Expand sidebar and switch app">${brandInner}<span class="app-chev app-grid" aria-hidden="true">${[5, 12, 19].map((y) => [5, 12, 19].map((x) => `<i style="left:${x - 2}px;top:${y - 2}px"></i>`).join('')).join('')}</span></button>`
    : shut ? `<button type="button" class="brand-home" data-act="account" data-id="" aria-label="Letter home" title="Letter home">${brandInner}</button>`
    : `<button type="button" class="brand-home app-switch" data-act="apps" title="Switch app" aria-label="Letter, switch app" aria-haspopup="menu" aria-expanded="false">${brandInner}<span class="app-chev" aria-hidden="true">${dlIcon('switch', 16)}</span></button>`;
  const html = `<div class="side-top">
      <div class="brand-row">
        ${brand}
        ${rail ? '' : `<button class="icon-btn" id="collapseBtn" data-act="rail" data-v="1" title="Collapse sidebar" aria-label="Collapse sidebar">${dlIcon('collapse', 16)}</button>`}
      </div>
      ${create}
    </div>
    <nav class="side-scroll" aria-label="Mailboxes">
      <div class="side-nav">${FOLDERS.map(nav).join('')}${sideRow('data-go="contacts"', 'contact', 'Contacts', R.route.name === 'contacts' && !setOpen)}</div>
      ${section('accounts', 'Accounts', 'add-account', 'Add account', S.accounts.map(acctRow).join(''))}
      ${rail && !byName.length ? '' : section('labels', 'Folders', 'add-label', 'New folder', labels)}
    </nav>
    <div class="side-bottom">
      ${rail ? `<button class="side-row sidebar-expand" data-act="rail" data-v="0" title="Expand sidebar" aria-label="Expand sidebar">${dlIcon('expand', 18)}<span class="rail-hide">Expand sidebar</span></button>` : ''}
      <div class="profile-wrap"><button class="profile-row" data-act="profile" title="Account" aria-haspopup="menu" aria-label="Account menu: ${esc(who)}">
        <span class="avatar">${S.me.avatarUrl ? `<img src="${esc(S.me.avatarUrl)}" alt="">` : esc(initials)}</span>
        <span class="rail-hide" style="min-width:0"><span class="profile-name">${esc(who)}</span><br><span class="profile-email">${esc(S.me.email || '')}</span></span>
        <span class="icon-btn rail-hide" style="pointer-events:none">${dlIcon('dotsV', 17)}</span>
      </button></div>
    </div>`;
  // Written only when something in it changed: background checks no longer redraw it under the pointer.
  if (html !== sideHtml || !side.firstElementChild) {
    const top = (side.querySelector('.side-scroll') || {}).scrollTop || 0;
    const had = side.contains(document.activeElement) && document.activeElement.closest('[data-act],[data-go]');
    const key = had ? ['act', 'f', 'id', 'k', 'go', 'v'].filter((n) => had.dataset[n] != null).map((n) => `[data-${n}="${CSS.escape(had.dataset[n])}"]`).join('') : '';
    side.innerHTML = sideHtml = html;
    const sc = side.querySelector('.side-scroll'); sc.scrollTop = top; sc.onscroll = sideEdge; sideEdge();
    if (key) { const again = side.querySelector(key); if (again) again.focus({ preventScroll: true }); }
    // An open switcher stays tied to the redrawn brand block, so clicking it again still closes it.
    const am = R.menu.el, sw = am && am.classList.contains('app-menu') && side.querySelector('[data-act="apps"]');
    if (sw) { am._anchor = sw; sw.setAttribute('aria-expanded', 'true'); }
  }
  R.updateTitle();
}
R.renderSide = renderSide;
// The apps' marks, drawn in the text colour of the theme (#111 on light, white on dark).
const APP_LOGOS = {
  letter: '<mask id="app-letter-m"><rect width="512" height="512" fill="white"/><path d="M112 176l144 104 144-104v36L256 316 112 212z" fill="black"/></mask><rect x="96" y="152" width="320" height="208" rx="12" mask="url(#app-letter-m)"/><rect x="64" y="392" width="384" height="24"/>',
  vault: '<mask id="app-vault-m"><rect width="512" height="512" fill="white"/><circle cx="256" cy="216" r="104" fill="black"/><circle cx="256" cy="216" r="76" fill="white"/><circle cx="256" cy="204" r="22" fill="black"/><path d="M243 214h26l7 46h-40z" fill="black"/><circle cx="342.3" cy="302.3" r="11" fill="black"/><circle cx="169.7" cy="302.3" r="11" fill="black"/><circle cx="169.7" cy="129.7" r="11" fill="black"/><circle cx="342.3" cy="129.7" r="11" fill="black"/></mask><circle cx="256" cy="216" r="140" mask="url(#app-vault-m)"/><rect x="64" y="392" width="384" height="24"/>',
  daylight: '<path d="M96 336a160 160 0 0 1 320 0z"/><rect x="64" y="368" width="384" height="24"/>',
  shelf: '<path d="M96 120a8 8 0 0 1 8-8h64a8 8 0 0 1 8 8v216H96z"/><path d="M196 184a8 8 0 0 1 8-8h48a8 8 0 0 1 8 8v152h-64z"/><path d="M274 159a8 8 0 0 1 5-10l59-20a8 8 0 0 1 10 5l66 202h-81z"/><rect x="64" y="368" width="384" height="24"/>',
};
const appLogo = (app) => `<svg class="app-logo" viewBox="0 0 512 512" fill="currentColor" aria-hidden="true">${APP_LOGOS[app]}</svg>`;

// ---------- Global actions ----------
const APPS = [['daylight', 'Daylight', 'https://calendar.joeynatale.com/'], ['letter', 'Letter', ''], ['shelf', 'Shelf', 'https://drive.joeynatale.com/'], ['vault', 'Vault', 'https://finance.joeynatale.com/']];
const ACT = {
  // The switcher beside the logo: a menu over the page, with the app you're in ticked.
  apps: (b) => {
    openMenu(b, APPS.map(([k, label, url]) => ({ label, lead: appLogo(k), check: !url, run: () => { if (url) location.assign(url); else ACT.account({ dataset: {} }); } })), { under: true, cls: 'app-menu' });   // your own app's row goes home
    const cur = R.menu.el && R.menu.el.querySelector('[aria-checked="true"]');
    if (cur) cur.focus({ preventScroll: true });
  },
  side: () => (drawerOpen() ? closeDrawer() : openDrawer()),
  rail: (b) => setRail(b.dataset.v === '1'),
  'rail-apps': () => { setRail(false); setTimeout(() => { const s = $('#sidebar .app-switch[data-act="apps"]'); if (s) s.click(); }, 60); },
  settings: (b) => { closeDrawer(); R.openSettings(b && b.dataset.sec); },
  account: (b) => { closeDrawer(); R.showMail({ folder: R.route.name === 'mail' && !(R.MAIL || {}).label && !(R.MAIL || {}).q ? (R.MAIL || {}).folder || 'inbox' : 'inbox', account: b.dataset.id || null, label: null, q: '' }); },
  folder: (b) => { closeDrawer(); R.showMail({ folder: b.dataset.f, account: (R.MAIL || {}).account || null, label: null, q: '' }); },
  'add-label': () => { closeDrawer(); if (S.accounts.length) R.newFolder(); else R.addAccountDialog(); },
  label: (b) => { closeDrawer(); const l = S.labels.find((x) => x.id === b.dataset.id); R.showMail({ folder: 'all', account: (R.MAIL || {}).account || null, label: b.dataset.id, q: '' }); },
  'add-account': () => { closeDrawer(); R.addAccountDialog(); },
  compose: () => { closeDrawer(); R.compose(); },
  search: () => { const i = $('#tb-q'); if (i) i.focus(); },
  profile: (b) => {
    openMenu(b, [{ who: { name: S.me.name, email: S.me.email } }, { sep: true },
      { label: 'Settings', icon: 'gear', run: () => R.openSettings() },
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
    const sw = menuEl._anchor && menuEl._anchor.matches && menuEl._anchor.matches('.app-switch') ? menuEl._anchor : null;
    closeMenu();
    // Clicking away from the switcher hands focus back to the brand block, unless you clicked something of its own.
    if (sw && sw.isConnected && !e.target.closest('a, button, input, textarea, select, [tabindex]')) sw.focus({ preventScroll: true });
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
    if (drawerOpen()) return closeDrawer();
  }
});
document.addEventListener('scroll', (e) => { if (R.menu.el && !(e.target.closest && e.target.closest('.menu'))) closeMenu(); }, true);
addEventListener('resize', closeMenu);
{ let st = null; const c = $('#content'); c.addEventListener('scroll', () => { c.classList.add('scrolling'); clearTimeout(st); st = setTimeout(() => c.classList.remove('scrolling'), 900); }, { passive: true }); }

// ---------- AI access (Daylight's Accept popup, for Letter) ----------
// Daylight, Shelf and Letter share one Supabase project with one consent address (Daylight's). That address hands each request
// to the app whose MCP server it names, so a mail-mcp request arrives here as ?oauth_consent=1&authorization_id=…, and Letter
// is the only place that asks about Letter. Allow writes mail_mcp_grants, which the mail-mcp function checks on every call.
// Sending, editing the signature and editing settings are never offered here: they start off and are switched on in Settings.
const AIS = [
  { id: 'muse', name: 'Muse', re: /\bmuse\b|muse\.ai/i, logo: 'assets/muse-circle.png' },
  { id: 'claude', name: 'Claude', re: /claude|anthropic/i, logo: 'assets/Claude_AI_symbol.svg' },
  { id: 'chatgpt', name: 'ChatGPT', re: /chatgpt|openai/i, logo: 'assets/ChatGPT-Logo.svg.webp', invert: true },
];
const aiFor = (name) => AIS.find((a) => a.re.test(name || '')) || null;
// The small round picture beside "Drafted by …".
R.aiMark = (name) => aiFor(name)?.id === 'muse' ? '<span class="muse-mark" aria-hidden="true"><img src="' + R.markSrc('assets/muse-circle.png') + '" alt=""></span>' : ic('sparkle', 'xs');
const aiTile = (ai, small, label) => ai ? `<span class="ai-tile ${ai.id}${small ? ' sm' : ''}" aria-hidden="true"><img src="${R.markSrc(ai.logo)}" alt="" decoding="async"${ai.invert ? ' style="filter:invert(1)"' : ''}></span>` : `<span class="ai-tile other${small ? ' sm' : ''}" aria-hidden="true">${ic('plug', 'sm')}</span>`;
const LETTER_TILE = '<span class="ai-tile shelf" aria-label="Letter"><img class="mk-d" src="assets/letter-dark.svg" alt=""><img class="mk-l" src="assets/letter-light.svg" alt=""></span>';
R.aiFor = aiFor; R.aiTile = aiTile;
function consentPopup({ name, host, cid, pref, onAllow, onDeny, onDone }) {
  // Read starts on because nothing works without it; everything that changes mail starts off.
  const perm = { read: pref.can_read !== false, search: pref.can_read === undefined || (pref.can_search ?? pref.can_read), triage: !!(pref.can_triage ?? pref.can_organize), draft: !!pref.can_draft, organize: !!pref.can_organize };
  const ai = aiFor(name); let done = false;
  const sw = (k, label, sub, extra = '') => `<div class="grant"><div class="k"><b>${label}${extra}</b><span>${sub}</span></div><button class="tog ${perm[k] ? 'on' : ''}" role="switch" aria-checked="${perm[k]}" data-p="${k}" aria-label="${label}"></button></div>`;
  openDialog({ title: 'Authorize connected application', cls: 'consent',
    body: `<div class="oc-logos">${aiTile(ai, false, name)}<span class="oc-swap">${ic('chevR')}</span>${LETTER_TILE}</div>
      <h3 class="oc-h">${esc(name)} wants to access your Letter account</h3>
      <p class="oc-redirect">Requesting app: ${esc(host)}</p>
      <div class="oc-account">${R.meAv('s40')}<span><small>Signed in as</small><b>${esc(S.me.name)}</b><span>${esc(S.me.email)}</span></span></div>
      <p class="oc-allow">This will allow ${esc(name)} to</p>
      <div class="oc-perms">${sw('read', 'Read', 'Open conversations in every connected account and see a triage summary.')}${sw('search', 'Search', 'Search all of your mail by sender, subject and words.')}${sw('triage', 'Triage', 'Archive, mark read, move to folders, snooze and move to or from spam.')}${sw('draft', 'Draft', 'Write drafts for you to review.')}${sw('organize', 'Organize', 'Rules, blocking senders and unsubscribing.', ' <span class="oc-sensitive">Sensitive</span>')}</div>
      <p class="oc-summary" id="oc-sum"></p><div class="err" id="oc-err" role="alert"></div>
      <p class="oc-never">${ic('lock', 'sm')}<span>This does not let ${esc(name)} send mail, edit your signature or change settings. Those stay off unless you turn them on in Settings → AI access.</span></p>
      <p class="oc-foot">You can disconnect ${esc(name)} from your Letter account at any time in Settings → AI access.</p>`,
    foot: '<button class="btn ghost" data-deny>Cancel</button><button class="btn primary" data-allow>Allow access</button>',
    onClose: () => { if (!done && onDeny) onDeny(true); },
    onMount: (dl, close) => {
      const allow = dl.querySelector('[data-allow]'), deny = dl.querySelector('[data-deny]'), err = dl.querySelector('#oc-err');
      const sync = () => {
        dl.querySelectorAll('[data-p]').forEach((b) => { b.classList.toggle('on', perm[b.dataset.p]); b.setAttribute('aria-checked', perm[b.dataset.p]); });
        const allowed = [perm.read && 'read your mail', perm.search && 'search it', perm.triage && 'triage it', perm.draft && 'write drafts', perm.organize && 'organize it'].filter(Boolean);
        dl.querySelector('#oc-sum').textContent = allowed.length ? `If you allow access, ${name} can ${allowed.join(', ')}.` : 'No access is selected. Turn on Read to let this connection use Letter.';
        allow.disabled = !perm.read;
      };
      dl.querySelector('.oc-perms').onclick = (e) => {
        const b = e.target.closest('[data-p]'); if (!b) return; const k = b.dataset.p; perm[k] = !perm[k];
        if (k === 'read' && !perm.read) perm.search = perm.triage = perm.draft = perm.organize = false;
        else if (perm[k]) perm.read = true;
        sync();
      };
      sync();
      allow.onclick = async () => {
        allow.disabled = deny.disabled = true; err.textContent = '';
        try {
          await q(sb.from('mail_mcp_grants').upsert({ user_id: S.me.id, client_id: cid, client_name: name, can_read: perm.read, can_search: perm.search, can_write: perm.draft || perm.organize, can_delete: false, can_triage: perm.triage, can_signature: false, can_settings: false, can_send: false, can_draft: perm.draft, can_organize: perm.organize, last_error: null, last_error_at: null, revoked_at: null, expires_at: null, granted_at: new Date().toISOString() }, { onConflict: 'user_id,client_id' }));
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
// Accounts that can also sign in with a short name. The sign-in service itself only knows emails.
const SIGNIN_NAMES = { testletter: 'testletter@joeynatale.com' };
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
    <p class="auth-art-tag"><b>Every inbox in one place.</b><span>Your Gmail and Outlook accounts in one calm inbox. One account with Daylight, Shelf and Vault.</span></p></div>`;
}
function authPill(id, label, input, eye) {
  return `<div class="auth-field"><div class="auth-pill" data-pill-for="${id}"><label class="auth-pill-label" for="${id}">${label}</label>${input}${eye ? `<button type="button" class="auth-eye" data-eye="${id}" aria-label="Show password" title="Show password">${ic('eye')}</button>` : ''}</div></div>`;
}
function authInner(mode, note) {
  const flash = (txt, kind = 'error') => txt ? `<div class="auth-msg is-${kind}" role="${kind === 'error' ? 'alert' : 'status'}"><span class="m-ic">${ic(kind === 'error' ? 'info' : 'check')}</span><span>${esc(txt)}</span></div>` : '';
  const head = (h, sub) => `<div class="auth-mark">${AUTH_MARK}</div><h1 class="auth-headline">${h}</h1>${sub ? `<p class="auth-subline">${esc(sub)}</p>` : ''}`;
  const email = authPill('au-email', 'Email', '<input class="auth-pill-input" id="au-email" type="text" autocomplete="email" inputmode="email" autocapitalize="none" autocorrect="off" spellcheck="false" placeholder="Email address" required>');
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
    const typed = ((AUTH.querySelector('#au-email') || {}).value || '').trim().toLowerCase(), email = (mode === 'in' && Object.hasOwn(SIGNIN_NAMES, typed) && SIGNIN_NAMES[typed]) || typed, pw = (AUTH.querySelector('#au-pw') || {}).value || '';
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
  b.innerHTML = `<div class="boot-shell" aria-hidden="true"><div class="bs-side"><span class="bs-brand"><img class="l" src="assets/letter-light.svg" alt=""><img class="d" src="assets/letter-dark.svg" alt=""><b>Letter</b></span>${'<i class="sk"></i>'.repeat(9)}</div><div class="bs-list">${'<div class="bs-row"><i class="sk"></i><span><i class="sk"></i><i class="sk"></i><i class="sk"></i></span></div>'.repeat(8)}</div><div class="bs-read"></div></div><span class="sr-only" role="progressbar" aria-label="Loading Letter"></span>`;
  document.body.appendChild(b);
}
function clearData() {
  S.visited = false;
  R.stopProfileSync && R.stopProfileSync();
  Object.assign(S, { me: { id: null, email: '', name: '', avatarUrl: null }, meta: {}, accounts: [], labels: [], counts: {}, config: null, loaded: false });
  R.stopLive && R.stopLive();
  $('#sidebar').innerHTML = ''; $('#content').innerHTML = '';
}
// One loading screen for the whole start: the page paints once, with real data, in its final place.
async function enterApp(user) {
  if (!user) return;
  if (S.me.id === user.id) { S.meta = user.user_metadata || {}; JNLook.account(user.id, S.meta); R.applyProfile(); if (S.loaded) renderSide(); if (!recovering()) hideAuth(); return; }
  clearData();
  S.me = { id: user.id, email: user.email || '', name: '' }; S.meta = user.user_metadata || {}; JNLook.account(user.id, S.meta); R.applyProfile();
  if (!R.demo) refreshProfile(); // the saved sign-in can be older than the account: name, photo, theme
  if (!recovering()) { showBoot(); hideAuth(true); }
  const after = sessionStorage.getItem('letter.after'); if (after != null) { sessionStorage.removeItem('letter.after'); }
  if (location.search && !/[?&](a|l|q)=/.test(location.search)) history.replaceState(null, '', location.pathname);
  if (after) history.replaceState(null, '', BASE + after);
  // What was on screen last time shows at once; fresh mail replaces it as it arrives.
  const [cached] = await Promise.all([!recovering() && !R.demo && R.restoreMail(user.id), R.warmDomains(user.id)]);
  if (S.me.id !== user.id) return;
  if (R.warmBodies) R.warmBodies(user.id);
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
// The profile (name, photo, email) and the look (theme, accent) are the shared account's. A change made in Daylight or Shelf shows up here as soon as
// you come back to Letter: the account is read fresh from the server whenever the tab is shown again, and every five minutes.
let profT = 0;
async function refreshProfile() {
  if (!S.me.id || Date.now() - profT < 5000) return; profT = Date.now();
  try {
    const { data, error } = await sb.auth.getUser(); if (error || !data || !data.user || data.user.id !== S.me.id) return;
    const before = JSON.stringify([S.me.name, S.me.avatarUrl, S.me.email]);
    S.meta = data.user.user_metadata || {}; JNLook.account(data.user.id, S.meta, true); S.me.email = data.user.email || S.me.email; R.applyProfile();
    if (JSON.stringify([S.me.name, S.me.avatarUrl, S.me.email]) !== before) { renderSide(); if (!R.guard && !(R.settingsOpen && R.settingsOpen())) R.rerender(); }
  } catch (e) {}
}
R.refreshProfile = refreshProfile;
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') refreshProfile(); });
addEventListener('focus', refreshProfile);
setInterval(() => { if (document.visibilityState === 'visible') refreshProfile(); }, 5 * 60 * 1000);
function onAuth(ev, session) {
  if (ev === 'PASSWORD_RECOVERY') { hideBoot(); return showAuth('newpw'); }
  if (session && session.user) { if (ev !== 'TOKEN_REFRESHED') enterApp(session.user); return; }
  if (ev === 'SIGNED_OUT' || ev === 'INITIAL_SESSION') {
    if (ev === 'SIGNED_OUT') { R.store.drop(); if (R.dropBodies) R.dropBodies(); R.dropLogos(); S.wroteTo = null; }
    const wasIn = !!S.me.id;
    JNLook.signedOut(); showAuth('in'); clearData(); hideBoot(); R.updateTitle();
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

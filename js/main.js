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
  document.body.insertAdjacentHTML('beforeend', `<div class="fatal"><div class="fatal-card"><span class="brand-tile" aria-hidden="true"><img class="mk-d" src="assets/letter-logo-dark.png" alt=""><img class="mk-l" src="assets/letter-logo-light.png" alt=""></span>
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
  document.title = (R.title ? R.title + ' · ' : '') + 'Letter';
}
R.routeNow = route;
R.rerender = () => { if (S.loaded) { const r = ROUTES.find((x) => x.name === R.route.name); if (r) r.fn($('#content'), ...R.route.params); } };
addEventListener('popstate', () => {
  if (R.guard) { const back = location.pathname; history.pushState(null, '', R.guardPath || back); return R.guard(() => { R.guard = null; history.back(); }); }
  route();
});
// Top bar (Shelf's): page title on the left, search and the page's actions on the right, the same height on every page.
function renderToolbar(title, actions = '', opts = {}) {
  const tb = $('#toolbar'); if (!tb) return;
  const keep = document.activeElement && document.activeElement.id === 'tb-q';
  const qv = opts.q != null ? opts.q : (R.MAIL ? R.MAIL.q : '');
  tb.innerHTML = `<button class="icon-btn menu-btn" data-act="side" aria-label="Open navigation">${ic('menu')}</button>
    <h1 class="tb-title">${esc(title || '')}</h1>
    <label class="search">${ic('search', 'sm')}<input id="tb-q" type="search" placeholder="Search mail" autocomplete="off" aria-label="Search mail" value="${esc(qv)}"><button type="button" class="search-x" data-search-x aria-label="Clear search" title="Clear search" ${qv ? '' : 'hidden'}>${ic('x', 'xs')}</button><kbd ${qv ? 'hidden' : ''}>/</kbd></label>
    <div class="tb-acts">${actions}</div>`;
  const qi = $('#tb-q'), qx = tb.querySelector('[data-search-x]'), kb = tb.querySelector('kbd');
  let t = 0;
  const setQ = (v, now) => { qx.hidden = !v; kb.hidden = !!v; clearTimeout(t); t = setTimeout(() => R.search && R.search(v), now ? 0 : 260); };
  qi.oninput = () => setQ(qi.value);
  qi.onkeydown = (e) => { if (e.key === 'Enter') setQ(qi.value, true); if (e.key === 'Escape') { e.stopPropagation(); if (qi.value) { qi.value = ''; setQ('', true); } else qi.blur(); } };
  qx.onclick = (e) => { e.preventDefault(); qi.value = ''; setQ('', true); qi.focus(); };
  if (keep) { qi.focus(); qi.setSelectionRange(qi.value.length, qi.value.length); }
}
R.renderToolbar = renderToolbar;
$('#toolbar').addEventListener('click', (e) => {
  if (!e.target.closest('button, a') || e.target.closest('[data-act], [data-go], [data-back], .search')) return;
  const c = $('#content'); if (typeof c.onclick === 'function') c.onclick(e);
});
document.addEventListener('keydown', (e) => { if (e.key === '/' && !e.metaKey && !e.ctrlKey && !/^(INPUT|TEXTAREA|SELECT)$/.test((document.activeElement || {}).tagName || '') && !(document.activeElement || {}).isContentEditable && !R.layers.length && $('#tb-q')) { e.preventDefault(); $('#tb-q').focus(); } });

// ---------- Sidebar (Daylight/Shelf's: brand, Compose pill, nav rows, accounts with color dots, labels, profile) ----------
const RAIL_KEY = 'letter.rail';
const railOn = () => { try { return localStorage.getItem(RAIL_KEY) === '1'; } catch (e) { return false; } };
function setRail(on) {
  try { localStorage.setItem(RAIL_KEY, on ? '1' : '0'); } catch (e) {}
  closeMenu(); document.documentElement.classList.toggle('side-rail', on); renderSide();
  const f = $(on ? '#side .side-expand' : '#side .side-collapse'); if (f) f.focus({ preventScroll: true });
}
const FOLDERS = R.FOLDERS;
const countBadge = (n, strong) => n ? `<span class="count${strong ? ' due' : ''}" aria-label="${n} unread">${n > 999 ? '999+' : n}</span>` : '';
function renderSide() {
  const rail = railOn(); document.documentElement.classList.toggle('side-rail', rail);
  const M = R.MAIL || {}, setOpen = R.settingsOpen && R.settingsOpen();
  const curFolder = setOpen ? '' : (R.route.name === 'mail' && !M.q ? M.folder : '');
  const nav = ([key, label, icon]) => {
    const sel = curFolder === key && !M.account && !M.label;
    const n = key === 'inbox' ? (S.counts.inbox || 0) : key === 'drafts' ? (S.counts.drafts || 0) : 0;
    return `<button class="nav side-row ${sel ? 'sel' : ''}" data-go="${key === 'inbox' ? '' : key}" title="${label}" ${sel ? 'aria-current="page"' : ''}>${ic(icon)}<span class="lbl">${label}</span>${countBadge(n, key === 'inbox')}</button>`;
  };
  const accts = S.accounts.map((a) => {
    const sel = !setOpen && M.account === a.id;
    const n = S.counts['a:' + a.id] || 0;
    const warn = a.status !== 'active' || R.isStale(a);
    return `<button class="side-row cls-row acct-row ${sel ? 'sel' : ''}" data-act="account" data-id="${a.id}" title="${esc(a.email)}${warn ? ' · ' + esc(R.acctProblem(a)) : ''}"><span class="cls-dot" style="--c:${a.color}"></span><span class="lbl">${esc(a.label || a.email)}</span>${warn ? `<span class="acct-warn" aria-label="Needs attention">${ic('warn', 'xs')}</span>` : countBadge(n)}</button>`;
  }).join('');
  const labels = (S.labels || []).filter((l) => l.kind === 'user').slice(0, 40).map((l) => {
    const sel = !setOpen && M.label === l.id; const a = S.accounts.find((x) => x.id === l.account_id);
    return `<button class="side-row cls-row ${sel ? 'sel' : ''}" data-act="label" data-id="${l.id}" title="${esc(l.name)}${a ? ' · ' + esc(a.email) : ''}"><span class="lbl-ic" style="--c:${a ? a.color : 'var(--ink3)'}">${ic('label', 'sm')}</span><span class="lbl">${esc(l.name)}</span></button>`;
  }).join('');
  $('#side').innerHTML = `
    <div class="side-top">
      <div class="brand-row">
        <button class="brand-home" data-go="" aria-label="Letter: Inbox" title="Inbox"><span class="logo-tile" aria-hidden="true"><img class="mk-d" src="assets/letter-mark-dark-128.png" alt=""><img class="mk-l" src="assets/letter-mark-light-128.png" alt=""></span><span class="brand-text"><span class="brand-name">Letter</span><span class="brand-sub">Every inbox in one place</span></span></button>
        <button class="icon-btn side-collapse" data-act="rail" data-v="1" aria-label="Collapse sidebar" title="Collapse sidebar">${ic('collapse', 'sm')}</button>
      </div>
      <button class="create-pill" data-act="compose" aria-label="Compose" title="Compose">${ic('pencil')}<span class="create-label">Compose</span></button>
    </div>
    <nav class="side-scroll" aria-label="Mailboxes">
      ${FOLDERS.slice(0, 3).map(nav).join('')}
      <div class="side-sec">${FOLDERS.slice(3).map(nav).join('')}</div>
      <div class="side-sec"><div class="side-sec-h"><span>Accounts</span><button class="icon-btn xs side-sec-add" data-act="add-account" aria-label="Add an account" title="Add an account">${ic('plus', 'sm')}</button></div>${accts || `<button class="side-row cls-row add-row" data-act="add-account"><span class="cls-dot add">${ic('plus', 'xs')}</span><span class="lbl">Add an account</span></button>`}</div>
      ${labels ? `<div class="side-sec"><div class="side-sec-h"><span>Labels</span></div>${labels}</div>` : ''}
    </nav>
    <div class="side-bottom">
      ${`<button class="nav side-row ${setOpen ? 'sel' : ''}" data-act="settings" title="Settings">${ic('gear')}<span class="lbl">Settings</span></button>`}
      <button class="nav side-row side-expand" data-act="rail" data-v="0" aria-label="Expand sidebar" title="Expand sidebar">${ic('expand')}<span class="lbl">Expand sidebar</span></button>
      <div class="profile-wrap">
        <button class="profile-row" data-act="profile" aria-haspopup="menu" aria-label="Account: ${esc(S.me.name)}" title="Account">${R.meAv('s38')}<span class="who"><b>${esc(S.me.name)}</b><span>${esc(S.me.email || '')}</span></span><span class="dots" aria-hidden="true">${ic('dotsV', 'sm')}</span></button>
      </div>
    </div>`;
}
R.renderSide = renderSide;
// Fade the bottom of the sidebar list only when more rows are hidden below.
function sideFade() { const el = $('#side .side-scroll'); if (el) el.classList.toggle('more', el.scrollHeight - el.scrollTop - el.clientHeight > 4); }
document.addEventListener('scroll', (e) => { if (e.target && e.target.classList && e.target.classList.contains('side-scroll')) sideFade(); }, true);
addEventListener('resize', sideFade);
new MutationObserver(sideFade).observe($('#side'), { childList: true });

// ---------- Global actions ----------
const ACT = {
  side: () => document.body.classList.toggle('side-open'),
  rail: (b) => setRail(b.dataset.v === '1'),
  settings: (b) => { document.body.classList.remove('side-open'); R.openSettings((b && b.dataset.sec) || 'general'); },
  account: (b) => { document.body.classList.remove('side-open'); R.showMail({ folder: 'inbox', account: b.dataset.id, label: null, q: '' }); },
  label: (b) => { document.body.classList.remove('side-open'); const l = S.labels.find((x) => x.id === b.dataset.id); R.showMail({ folder: 'all', account: l ? l.account_id : null, label: b.dataset.id, q: '' }); },
  'add-account': () => { document.body.classList.remove('side-open'); R.addAccountDialog(); },
  compose: () => { document.body.classList.remove('side-open'); R.compose ? R.compose() : R.openDialog({ title: 'Compose', body: '<p>Writing and sending mail arrives in phase 3, after you approve the first real send. Until then Letter is receive-only.</p>', foot: '<button class="btn primary" data-cancel>OK</button>' }); },
  search: () => { const i = $('#tb-q'); if (i) i.focus(); },
  profile: (b) => openMenu(b, [{ who: { name: S.me.name, email: S.me.email } }, { sep: true }, { label: 'Settings', icon: 'gear', run: () => R.openSettings() }, { label: 'Accounts', icon: 'mail', run: () => R.openSettings('accounts') }, { label: 'Log out', icon: 'signout', danger: true, run: signOut }], { beside: true }),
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
// Two ways in: Supabase sends the person to <site>/oauth/consent?authorization_id=… (when Letter is the project's consent
// page), or an assistant already connected to this account (Daylight/Shelf/Recall consent) has no Letter grant yet: Letter
// asks once with the same popup. Allow writes mail_mcp_grants, which the mail-mcp function checks on every call.
// Sending is never offered: the mail-mcp server has no send tool at all.
const AIS = [
  { id: 'claude', name: 'Claude', re: /claude|anthropic/i, logo: 'assets/Claude_AI_symbol.svg' },
  { id: 'chatgpt', name: 'ChatGPT', re: /chatgpt|openai/i, logo: 'assets/ChatGPT-Logo.svg.webp', invert: true },
];
const aiFor = (name) => AIS.find((a) => a.re.test(name || '')) || null;
const aiTile = (ai, small, label) => ai ? `<span class="ai-tile${small ? ' sm' : ''}" aria-hidden="true"><img src="${ai.logo}" alt="" decoding="async"${ai.invert ? ' style="filter:invert(1)"' : ''}></span>` : `<span class="ai-tile other${small ? ' sm' : ''}" aria-hidden="true">${ic('plug', 'sm')}</span>`;
const LETTER_TILE = '<span class="ai-tile shelf" aria-label="Letter"><img class="mk-d" src="assets/letter-logo-dark.png" alt=""><img class="mk-l" src="assets/letter-logo-light.png" alt=""></span>';
R.aiFor = aiFor; R.aiTile = aiTile;
function consentPopup({ name, host, cid, pref, onAllow, onDeny, onDone }) {
  const perm = { read: pref.can_read !== false, write: !!pref.can_write, del: !!pref.can_delete };
  const ai = aiFor(name); let done = false;
  const sw = (k, label, sub, extra = '') => `<div class="grant"><div class="k"><b>${label}${extra}</b><span>${sub}</span></div><button class="tog ${perm[k] ? 'on' : ''}" role="switch" aria-checked="${perm[k]}" data-p="${k}" aria-label="${label}"></button></div>`;
  openDialog({ title: 'Authorize connected application', cls: 'consent',
    body: `<div class="oc-logos">${aiTile(ai, false, name)}<span class="oc-swap">${ic('chevR')}</span>${LETTER_TILE}</div>
      <h3 class="oc-h">${esc(name)} wants to access your Letter account</h3>
      <p class="oc-redirect">Requesting app: ${esc(host)}</p>
      <div class="oc-account">${R.meAv('s40')}<span><small>Signed in as</small><b>${esc(S.me.name)}</b><span>${esc(S.me.email)}</span></span></div>
      <p class="oc-allow">This will allow ${esc(name)} to</p>
      <div class="oc-perms">${sw('read', 'Read my mail', 'See messages, conversations, labels and attachments names in every connected account.')}${sw('write', 'Organize mail and write drafts', 'Mark read or unread, star, label, archive, snooze, and save drafts for you to review. It can never send.')}${sw('del', 'Move mail to Trash', 'Move messages to Trash. Nothing is deleted forever.', ' <span class="oc-sensitive">Sensitive</span>')}</div>
      <p class="oc-summary" id="oc-sum"></p><div class="err" id="oc-err" role="alert"></div>
      <p class="oc-never">${ic('lock', 'sm')}<span>${esc(name)} can never send mail from Letter. Only you can send.</span></p>
      <p class="oc-foot">You can disconnect ${esc(name)} from your Letter account at any time in Settings → Connections.</p>`,
    foot: '<button class="btn ghost" data-deny>Cancel</button><button class="btn primary" data-allow>Allow access</button>',
    onClose: () => { if (!done && onDeny) onDeny(true); },
    onMount: (dl, close) => {
      const allow = dl.querySelector('[data-allow]'), deny = dl.querySelector('[data-deny]'), err = dl.querySelector('#oc-err');
      const sync = () => {
        dl.querySelectorAll('[data-p]').forEach((b) => { b.classList.toggle('on', perm[b.dataset.p]); b.setAttribute('aria-checked', perm[b.dataset.p]); });
        const allowed = [perm.read && 'read your mail', perm.write && 'organize it and save drafts', perm.del && 'move messages to Trash'].filter(Boolean);
        dl.querySelector('#oc-sum').textContent = allowed.length ? `If you allow access, ${name} can ${allowed.join(', and ')}.` : 'No access is selected. Turn on Read to let this connection use Letter.';
        allow.disabled = !perm.read;
      };
      dl.querySelector('.oc-perms').onclick = (e) => {
        const b = e.target.closest('[data-p]'); if (!b) return; const k = b.dataset.p; perm[k] = !perm[k];
        if (k === 'read' && !perm.read) { perm.write = false; perm.del = false; }
        if (k === 'write') { if (perm.write) perm.read = true; else perm.del = false; }
        if (k === 'del' && perm.del) { perm.write = true; perm.read = true; }
        sync();
      };
      sync();
      allow.onclick = async () => {
        allow.disabled = deny.disabled = true; err.textContent = '';
        try {
          await q(sb.from('mail_mcp_grants').upsert({ user_id: S.me.id, client_id: cid, client_name: name, can_read: perm.read, can_write: perm.write, can_delete: perm.del, revoked_at: null, granted_at: new Date().toISOString() }, { onConflict: 'user_id,client_id' }));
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
  let d;
  try { const r = await sb.auth.oauth.getAuthorizationDetails(id); if (r.error) throw r.error; d = r.data; if (!d) throw Error('Authorization request not found'); }
  catch (e) { problem(errMsg(e)); return true; }
  if (!('authorization_id' in d)) { if (d.redirect_url) location.assign(d.redirect_url); return true; }
  const cid = String((d.client && (d.client.id || d.client.client_id)) || '');
  if (!cid) { problem('The requesting app could not be identified.'); return true; }
  const name = String((d.client && (d.client.name || d.client.client_name)) || 'Unknown application').slice(0, 80);
  let host = 'Unspecified redirect'; try { host = new URL(d.redirect_uri).host; } catch (e) {}
  let pref = {}; try { pref = (await q(sb.from('mail_mcp_grants').select('can_read,can_write,can_delete').eq('client_id', cid).is('revoked_at', null).maybeSingle())) || {}; } catch (e) {}
  consentPopup({ name, host, cid, pref,
    onAllow: async () => { const r = await sb.auth.oauth.approveAuthorization(id); if (r.error) throw r.error; if (!r.data || !r.data.redirect_url) throw Error('Approval did not return a client redirect'); return r.data.redirect_url; },
    onDeny: async (quiet) => { const r = await sb.auth.oauth.denyAuthorization(id).catch(() => ({})); if (quiet) return null; return r && r.data && r.data.redirect_url; } });
  return true;
}
// Assistants already connected to this account (consented in Daylight, Shelf or Recall) that Letter hasn't been asked about
const ASKED_KEY = 'letter.askedClients';
async function maybeAskConnected() {
  if (!R.MCP_READY || !(sb.auth.oauth && sb.auth.oauth.listGrants)) return;
  try {
    const o = await sb.auth.oauth.listGrants(); if (o.error) return;
    const list = Array.isArray(o.data) ? o.data : ((o.data && o.data.grants) || []);
    const mine = await q(sb.from('mail_mcp_grants').select('client_id'));
    let asked = []; try { asked = JSON.parse(localStorage.getItem(ASKED_KEY) || '[]'); } catch (e) {}
    const known = new Set([...mine.map((g) => g.client_id), ...asked]);
    const next = list.map((a) => ({ id: a.client_id || (a.client && (a.client.id || a.client.client_id)), name: (a.client && (a.client.name || a.client.client_name)) || a.client_name || 'Connected app', uri: (a.client && (a.client.redirect_uris || [])[0]) || '' })).find((a) => a.id && !known.has(a.id));
    if (!next || layers.length) return;
    asked.push(next.id); try { localStorage.setItem(ASKED_KEY, JSON.stringify(asked.slice(-50))); } catch (e) {}
    let host = 'Already connected to your account'; try { if (next.uri) host = new URL(next.uri).host; } catch (e) {}
    consentPopup({ name: String(next.name).slice(0, 80), host, cid: next.id, pref: {}, onDone: () => { R.CONN && (R.CONN.loaded = false); } });
  } catch (e) { console.warn('connections', e); }
}

// ---------- Sign in (Daylight/Shelf's screen with Letter's name and mark) ----------
const G_COLOR = '<svg width="19" height="19" viewBox="0 0 24 24" aria-hidden="true"><path fill="#4285F4" d="M23.5 12.3c0-.9-.1-1.5-.3-2.2H12v4.3h6.5c-.1 1.1-.8 2.7-2.4 3.8l3.7 2.9c2.3-2.1 3.7-5.2 3.7-8.8z"/><path fill="#34A853" d="M12 24c3.2 0 5.9-1.1 7.9-2.9l-3.7-2.9c-1 .7-2.4 1.2-4.2 1.2-3.2 0-5.9-2.1-6.8-5l-3.9 3C3.3 21.3 7.3 24 12 24z"/><path fill="#FBBC05" d="M5.2 14.4c-.2-.7-.4-1.5-.4-2.4s.1-1.7.4-2.4l-3.9-3C.5 8.2 0 10 0 12s.5 3.8 1.3 5.4l3.9-3z"/><path fill="#EA4335" d="M12 4.7c1.8 0 3 .8 3.7 1.4l3.3-3.2C17.9 1.1 15.2 0 12 0 7.3 0 3.3 2.7 1.3 6.6l3.9 3c.9-2.8 3.6-4.9 6.8-4.9z"/></svg>';
const AUTH_MARK = '<span class="auth-mark-img" aria-hidden="true"><img class="mk-d" src="assets/letter-logo-dark.png" alt=""><img class="mk-l" src="assets/letter-logo-light.png" alt=""></span>';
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
  b.innerHTML = `<div class="boot-card"><span class="brand-tile" aria-hidden="true"><img class="mk-d" src="assets/letter-logo-dark.png" alt=""><img class="mk-l" src="assets/letter-logo-light.png" alt=""></span><span class="spin" role="progressbar" aria-label="Loading Letter"></span></div>`;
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
  try { await R.loadAll(); }
  catch (e) {
    if (S.me.id !== user.id) return;
    hideBoot(); renderSide(); $('#content').innerHTML = R.emptyHtml('info', 'Couldn’t load Letter', esc(errMsg(e)), '<button class="btn primary" data-act="reload">Try again</button>'); return;
  }
  if (S.me.id !== user.id) return;
  // Pictures that every page shows are decoded before the first paint, so nothing pops in afterwards
  await Promise.race([Promise.all([S.me.avatarUrl, 'assets/letter-mark-dark-128.png', 'assets/letter-mark-light-128.png'].filter(Boolean).map((src) => new Promise((res) => { const im = new Image(); im.onload = im.onerror = res; im.src = src; }))), R.sleep(1500)]);
  route();
  if (R.startProfileSync && !R.demo) R.startProfileSync();
  if (!recovering()) hideAuth(); hideBoot();
  const asked = R.demo ? true : await maybeConsent();
  if (!asked) setTimeout(maybeAskConnected, 1200);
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
    const wasIn = !!S.me.id;
    showAuth('in'); clearData(); hideBoot();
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

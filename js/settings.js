/* Letter — Settings (Shelf/Daylight's modal: left rail, grouped cards, Save pill) and connecting mail accounts. */
(() => {
'use strict';
const R = window.R;
const { $, $$, esc, ic, S, sb, q, toast, fail, openDialog, confirmDialog, errMsg } = R;
const BASE = window.LETTER_BASE || '/';
const COLORS = ['#4C8DFF', '#E5534B', '#4DBDB3', '#E0AE57', '#A58BEF', '#E57FA6', '#7CB86A', '#5FB7E5', '#8C8C8C'];
const provName = R.provName;

// ---------- Connecting an account ----------
// Exactly what happens, said before it happens. Letter never connects anything in the background.
const STEPS = {
  gmail: ['Google opens and asks which Google account to use.', 'Google shows “Google hasn’t verified this app”. Click Advanced, then “Go to Letter (unsafe)”. This shows once per account, because Letter is your own private app.', 'Allow both Gmail permissions: “View and modify but not delete your email” and “Send email on your behalf”. Letter needs both; if one is unticked, nothing is saved.', 'Letter copies the last 60 days of mail, then checks for changes every 2 minutes. Nothing is sent and nothing is deleted.'],
  outlook: ['Microsoft opens and asks which account to use: a personal Outlook.com/Hotmail account, or a work or school account.', 'Allow Letter to read and write your mail, send mail as you, and keep access (offline access).', 'A school or work account may say an administrator must approve Letter. If so, Letter tells you and saves nothing.', 'Letter copies the last 60 days of mail, then checks for changes every 2 minutes. Nothing is sent and nothing is deleted.'],
};
async function config() { if (S.config) return S.config; try { S.config = await R.mailApi('config'); } catch (e) { S.config = null; } return S.config; }
R.connectAccount = async (provider, reconnectId) => {
  if (provider === 'imap') return connectOther(reconnectId);
  if (PRESETS[provider]) return connectOther(null, provider);
  const cfg = await config();
  const pc = cfg && cfg[provider];
  if (pc && !pc.ready) {
    return openDialog({ title: `${provName(provider)} isn’t set up on the server yet`, body: `<p>Letter’s server is missing ${pc.missing.length > 1 ? 'these secrets' : 'this secret'}:</p><ul class="miss">${pc.missing.map((m) => `<li><code>${esc(m)}</code></li>`).join('')}</ul><p class="dlg-note">Add ${pc.missing.length > 1 ? 'them' : 'it'} in Supabase → Edge Functions → Secrets (project “main”). Never paste secrets into chat or the repository.</p>`, foot: '<button class="btn primary" data-cancel>OK</button>' });
  }
  const acct = reconnectId && S.accounts.find((a) => a.id === reconnectId);
  openDialog({ title: acct ? `Sign in again to ${acct.email}` : `Add a ${provName(provider)} account`, cls: 'connect-dlg',
    body: `<p class="dlg-lede">Here’s exactly what happens next:</p><ol class="steps">${STEPS[provider].map((s, i) => `<li><span class="num">${i + 1}</span><div>${esc(s)}</div></li>`).join('')}</ol>`,
    foot: `<button class="btn ghost" data-cancel>Cancel</button><button class="btn primary" data-go-connect>${ic('ext', 'sm')}Continue to ${provider === 'gmail' ? 'Google' : 'Microsoft'}</button>`,
    onMount: (d) => {
      const b = d.querySelector('[data-go-connect]');
      b.onclick = async () => {
        b.disabled = true; b.textContent = 'Opening…';
        try {
          const r = await R.api('/oauth/start', { provider, account_id: reconnectId || undefined, return_to: location.origin + BASE });
          location.assign(r.url);
        } catch (e) {
          b.disabled = false; b.textContent = 'Try again';
          if (e.code === 'missing_config') { S.config = null; d.querySelector('.dlg-b').insertAdjacentHTML('beforeend', `<p class="err">Missing on the server: ${(e.missing || []).map((m) => `<code>${esc(m)}</code>`).join(', ')}</p>`); }
          else d.querySelector('.dlg-b').insertAdjacentHTML('beforeend', `<p class="err">${esc(errMsg(e))}</p>`);
        }
      };
    } });
};
// Any other mail service: an address and its password. Letter finds the servers itself; they can also be typed in.
// The services that have their own entry: where each one makes the password it wants here.
const PRESETS = {
  icloud: { name: 'iCloud', ph: 'name@icloud.com', pass: 'App-specific password', sub: '@icloud.com, @me.com, @mac.com', link: 'https://appleid.apple.com', linkText: 'Open appleid.apple.com',
    steps: ['Sign in at appleid.apple.com. Two-factor authentication has to be on.', 'Open Sign-In and Security, then App-Specific Passwords.', 'Make one named Letter and paste it below. Your Apple ID password won’t work here.', 'Use your iCloud Mail address, not an alias or a Hide My Email address.'] },
  yahoo: { name: 'Yahoo', ph: 'name@yahoo.com', pass: 'App password', sub: '@yahoo.com, @ymail.com', link: 'https://login.yahoo.com/account/security', linkText: 'Open Yahoo security', steps: ['In Yahoo’s account security, choose “Generate app password”.', 'Paste it below.'] },
  fastmail: { name: 'Fastmail', ph: 'name@fastmail.com', pass: 'App password', sub: 'Fastmail and your own domain on it', link: 'https://app.fastmail.com/settings/security/apps', linkText: 'Open Fastmail', steps: ['In Fastmail, open Settings, Privacy & Security, then App passwords.', 'Make one with mail access (IMAP and SMTP) and paste it below.'] },
  zoho: { name: 'Zoho', ph: 'name@zoho.com', pass: 'Password or app password', sub: 'Zoho Mail', link: 'https://accounts.zoho.com/home#security/app_password', linkText: 'Open Zoho security', steps: ['In Zoho Mail’s settings, turn on IMAP access.', 'With two-step sign-in on, make an app password and paste it below.'] },
  aol: { name: 'AOL', ph: 'name@aol.com', pass: 'App password', sub: '@aol.com', link: 'https://login.aol.com/account/security', linkText: 'Open AOL security', steps: ['In AOL’s account security, choose “Generate app password”.', 'Paste it below.'] },
};
function connectOther(reconnectId, preset) {
  const acct = reconnectId && S.accounts.find((a) => a.id === reconnectId), srv = (acct && acct.server) || {};
  const pre = PRESETS[preset || (acct && R.provKey(acct))];
  const f = (id, label, input, note = '') => `<div class="of"><label for="of-${id}">${label}</label>${input}${note}</div>`;
  const inp = (id, o = {}) => `<input class="inp" id="of-${id}" ${o.type ? `type="${o.type}"` : ''} value="${esc(o.value || '')}" placeholder="${esc(o.ph || '')}" autocomplete="${o.ac || 'off'}" autocapitalize="off" spellcheck="false" maxlength="300">`;
  const port = (id, list, on) => `<select class="inp" id="of-${id}" aria-label="Port">${list.map((p) => `<option value="${p}" ${p === on ? 'selected' : ''}>${p}</option>`).join('')}</select>`;
  const box = (k, title, h, ports) => `<div class="of-sv"><b>${title}</b><div class="of-host">${f(k + 'h', 'Server', inp(k + 'h', { value: h.host, ph: k === 'i' ? 'imap.example.com' : 'smtp.example.com' }))}${f(k + 'p', 'Port', port(k + 'p', ports, h.port || ports[0]))}</div>${f(k + 'u', 'User name', inp(k + 'u', { value: k === 'i' ? srv.user : '', ph: k === 'i' ? 'Your email address' : 'Same as incoming' }))}${k === 's' ? f('sw', 'Password', inp('sw', { type: 'password', ph: 'Same as incoming', ac: 'new-password' })) : ''}</div>`;
  openDialog({ title: acct ? `Sign in again to ${acct.email}` : pre ? `Add ${pre.name}` : 'Add another email', cls: 'connect-dlg other-dlg',
    body: `<form id="of" novalidate>
      ${pre ? `<ol class="of-steps">${pre.steps.map((x) => `<li>${esc(x)}</li>`).join('')}</ol><a class="btn sm outline" href="${pre.link}" target="_blank" rel="noopener noreferrer" style="justify-self:start">${ic('ext', 'sm')}${pre.linkText}</a>` : ''}
      ${f('email', 'Email address', `<input class="inp" id="of-email" type="email" value="${esc(acct ? acct.email : '')}" ${acct ? 'readonly' : ''} placeholder="${pre ? pre.ph : 'name@example.com'}" autocomplete="email" autocapitalize="off" spellcheck="false" maxlength="300">`)}
      <div class="of-tip" hidden role="status"></div>
      ${f('pass', pre ? pre.pass : 'Password', inp('pass', { type: 'password', ac: 'current-password' }))}
      ${acct ? '' : f('name', 'Your name', inp('name', { value: S.me.name, ac: 'name' }))}
      <button type="button" class="link of-more" aria-expanded="false">${ic('chevR', 'xs')}Server settings</button>
      <div class="of-srv" hidden>${box('i', 'Incoming mail (IMAP)', srv.imap || {}, [993, 143])}${box('s', 'Outgoing mail (SMTP)', srv.smtp || srv.smtp_wanted || {}, [465, 587, 2525])}<p class="dlg-note">Leave the servers empty and Letter finds them from the address.</p></div>
      <p class="dlg-note">The password is encrypted on Letter’s server and used only to reach this mailbox. Letter copies the last 60 days of mail. Nothing is sent and nothing is deleted.</p>
      <p class="err" role="alert" hidden></p><input type="submit" hidden></form>`,
    foot: `<button class="btn ghost" data-cancel>Cancel</button><button class="btn outline" data-test>Test connection</button><button class="btn primary" data-go>${acct ? 'Sign in' : 'Add account'}</button>`,
    onMount: (d, close) => {
      const g = (id) => d.querySelector('#of-' + id), v = (id) => (g(id) ? g(id).value.trim() : ''), go = d.querySelector('[data-go]'), err = d.querySelector('.err'), tip = d.querySelector('.of-tip'), more = d.querySelector('.of-more'), srvEl = d.querySelector('.of-srv');
      const show = (m) => { err.textContent = m || ''; err.hidden = !m; };
      const unfold = (on) => { srvEl.hidden = !on; more.setAttribute('aria-expanded', on); };
      more.onclick = () => unfold(srvEl.hidden);
      let asked = '', oauth = null;
      // As soon as the address is typed: who runs it, and whether it needs a special password.
      const look = async () => {
        const email = v('email'); if (acct || email === asked || !/^[^\s@]+@[^\s@]+\.[a-z]{2,}$/i.test(email)) return; asked = email; oauth = null; tip.hidden = true; go.disabled = false;
        const r = await R.mailApi('imap_detect', { email }).catch(() => null); if (!r || v('email') !== email || !d.isConnected) return;
        if (r.oauth) { oauth = r.oauth; tip.innerHTML = `<span>This is a ${r.oauth === 'gmail' ? 'Google' : 'Microsoft'} account, so it signs in on ${r.oauth === 'gmail' ? 'Google' : 'Microsoft'}’s own page. No password needed here.</span><button type="button" class="btn sm primary" data-oauth>Continue with ${r.oauth === 'gmail' ? 'Google' : 'Microsoft'}</button>`; go.disabled = true; }
        else if (r.note && !pre) tip.innerHTML = `<span>${esc(r.note)}</span>${/^https:/.test(r.help || '') ? `<a class="btn sm outline" href="${esc(r.help)}" target="_blank" rel="noopener noreferrer">${ic('ext', 'sm')}Make one</a>` : ''}`;
        else if (r.imap) tip.innerHTML = `<span>Found ${esc(r.imap.host)}</span>`;
        tip.hidden = !tip.innerHTML;
        if (!r.oauth && !r.found) unfold(true);
      };
      g('email').addEventListener('blur', look); g('pass').addEventListener('focus', look);
      tip.onclick = (e) => { if (e.target.closest('[data-oauth]')) { const p = oauth; close(); setTimeout(() => R.connectAccount(p), 180); } };
      const submit = async (test) => {
        show(''); if (oauth) return;
        const email = v('email'), password = g('pass').value;
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) { show('Enter the full email address, like name@example.com.'); return g('email').focus(); }
        if (!password) { show('Enter the password for this account.'); return g('pass').focus(); }
        const typed = !srvEl.hidden && v('ih');
        const btn = test ? d.querySelector('[data-test]') : go, label = btn.textContent;
        btn.disabled = true; btn.textContent = test ? 'Testing…' : 'Signing in…';
        try {
          const r = await R.mailApi(test ? 'imap_test' : 'imap_connect', { email, password, name: v('name'), account_id: reconnectId || undefined,
            ...(typed ? { imap: { host: v('ih'), port: +v('ip'), user: v('iu') }, ...(v('sh') ? { smtp: { host: v('sh'), port: +v('sp'), user: v('su'), password: g('sw').value } } : {}) } : {}) });
          if (test) { btn.disabled = false; btn.textContent = label; tip.innerHTML = `<span>It works: signed in and found ${r.folders} folder${r.folders === 1 ? '' : 's'}. ${esc(r.note || 'Sending works too.')} Nothing was saved.</span>`; tip.hidden = false; return; }
          close(); toast(r.note || (acct ? `${email} is connected again` : `${email} added. Its mail is on the way.`));
          await R.reloadAccounts(); if (SET) draw(); R.renderSide();
          [3000, 9000, 20000].forEach((ms) => setTimeout(() => R.reloadAccounts().then(() => { if (SET) draw(); R.refreshList && R.refreshList(); }), ms));
        } catch (e) {
          btn.disabled = false; btn.textContent = label; show(errMsg(e));
          if (['not_found', 'no_host', 'no_connection', 'bad_port'].includes(e.code)) unfold(true);
        }
      };
      go.onclick = () => submit(); d.querySelector('[data-test]').onclick = () => submit(true); d.querySelector('form').onsubmit = (e) => { e.preventDefault(); submit(); };
      setTimeout(() => g(acct ? 'pass' : 'email').focus(), 60);
    } });
}
const pick = (key, name, sub) => `<button class="prov" data-p="${key}"><span class="prov-ic">${R.provLogo(key)}</span><span><b>${name}</b><small>${sub}</small></span>${ic('chevR', 'sm')}</button>`;
R.addAccountDialog = () => openDialog({ title: 'Add an account', cls: 'pick-dlg',
  body: `<div class="pick-prov">${pick('icloud', 'iCloud', PRESETS.icloud.sub)}${pick('gmail', 'Gmail', 'Personal Gmail or Google Workspace')}${pick('outlook', 'Outlook', 'Outlook.com, Hotmail, Live, work or school')}${Object.keys(PRESETS).filter((k) => k !== 'icloud').map((k) => pick(k, PRESETS[k].name, PRESETS[k].sub)).join('')}${pick('imap', 'Other email', 'Your own domain or any other service (IMAP)')}</div>`,
  onMount: (d, close) => { $$('[data-p]', d).forEach((b) => { b.onclick = () => { close(); setTimeout(() => R.connectAccount(b.dataset.p), 180); }; }); } });

// ---------- Settings ----------
let DRAFT = null, SET = null;
const SECTIONS = [['general', 'Profile', 'user'], ['appearance', 'Appearance', 'sun'], ['reading', 'Inbox & reading', 'inbox'], ['accounts', 'Accounts', 'mail'], ['labels', 'Folders', 'folder'], ['rules', 'Rules', 'filter'], ['spam', 'Spam & senders', 'shield'], ['shortcuts', 'Shortcuts', 'keyboard'], ['writing', 'Writing & alerts', 'pen'], ['ai', 'AI access', 'sparkle'], ['about', 'About & data', 'info']];
const KEYS = ['readerWidth', 'remoteImages', 'textSize', 'theme', 'rows', 'markRead', 'readingPane', 'shortcuts', 'categories', 'unreadCount', 'darkMail', 'undoSend', 'unsubCleanup'];
// A setting never saved counts as its default, so putting something back really is "no change".
const DEFAULTS = { readerWidth: 'default', remoteImages: 'safe', textSize: 'm', theme: 'system', rows: 'two', markRead: 'open', readingPane: 'right', shortcuts: true, categories: true, unreadCount: 'show', darkMail: 'original', undoSend: 5, unsubCleanup: '' };
const cfgEq = (a, b) => KEYS.every((k) => String(a[k] ?? DEFAULTS[k]) === String(b[k] ?? DEFAULTS[k]));
const dirty = () => !!DRAFT && (!cfgEq(DRAFT.cfg, S.cfg) || DRAFT.name.trim() !== S.me.name);
function saveBar() {
  const d = dirty(), noName = !!DRAFT && !DRAFT.name.trim();
  return `<div class="set-bar pill${d ? ' dirty in' : ''}${noName ? ' bad' : ''}" ${d ? '' : 'hidden'} role="region" aria-label="Unsaved changes"><span class="sb-note">${noName ? 'Enter a display name to save' : 'Unsaved changes'}</span><button class="btn sm ghost" data-s="discard">Discard</button><button class="btn sm primary" data-s="save" ${noName ? 'disabled' : ''}>Save changes</button></div>`;
}
function syncBar() { if (!SET) return; const b = SET.wrap.querySelector('.set-bar'); if (b) b.outerHTML = saveBar(); }
function discard() { DRAFT = { cfg: { ...S.cfg }, name: S.me.name }; preview(); draw(); toast('Changes discarded'); }
async function save() {
  if (!DRAFT) return false;
  const name = DRAFT.name.trim().slice(0, 60); if (!name) { toast('Display name can’t be empty'); return false; }
  const btn = SET && SET.wrap.querySelector('[data-s="save"]'); if (btn) { btn.disabled = true; btn.textContent = 'Saving…'; }
  try {
    if (!cfgEq(DRAFT.cfg, S.cfg)) await R.saveSettingsRow(DRAFT.cfg);
    if (name !== S.me.name && !R.demo) { const r = await sb.auth.updateUser({ data: { full_name: name } }); if (r.error) throw r.error; S.meta = (r.data && r.data.user && r.data.user.user_metadata) || { ...S.meta, full_name: name }; R.applyProfile(); }
  } catch (e) { fail(e, 'Couldn’t save settings'); syncBar(); return false; }
  const paneChanged = ['readerWidth', 'textSize', 'readingPane', 'rows', 'categories', 'unreadCount', 'darkMail'].some((k) => DRAFT.cfg[k] !== S.cfg[k]);
  S.cfg = { ...DRAFT.cfg }; R.saveLocal(); R.applyTheme(); applyDensity();
  DRAFT = { cfg: { ...S.cfg }, name: S.me.name };
  R.renderSide(); if (SET) draw(); if (paneChanged && R.paintMail) R.paintMail();
  toast('Settings saved'); return true;
}
const applyDensity = () => R.applyTheme();
R.applyDensity = applyDensity;
// Density, text size, reader width and the unread count show on the mail behind Settings as they are picked. Nothing is
// kept until Save: Discard (or closing without saving) puts the saved look back.
R.lookOf = (k) => { const c = DRAFT ? DRAFT.cfg : S.cfg; return c[k] ?? S.cfg[k] ?? DEFAULTS[k]; };
function preview() { R.applyTheme(); R.renderSide(); }

function acctCard(a) {
  const bad = a.status !== 'active' || R.isStale(a);
  return `<div class="set-group acct-card" data-acct="${a.id}">
    <div class="set-row acct-head"><span class="prov-ic sm">${R.provLogo(a)}</span><div class="k"><b>${esc(a.email)}</b><span>${provName(a)}${a.account_kind === 'work' ? ' · work or school' : a.account_kind === 'workspace' ? ' · Google Workspace' : ''} · <span class="${bad ? 'bad-txt' : ''}">${esc(R.syncLine(a))}</span></span></div>
      ${a.status === 'reauth' ? `<button class="btn sm primary" data-s="reconnect" data-id="${a.id}">Sign in again</button>` : `<button class="btn sm outline" data-s="sync" data-id="${a.id}">${ic('refresh', 'sm')}Sync now</button>`}</div>
    ${bad ? `<div class="set-row acct-problem"><span class="mb-ic">${ic('warn', 'sm')}</span><div class="k"><span>${esc(R.acctProblem(a))}${a.last_error && a.status !== 'reauth' ? ' · ' + esc(a.last_error) : ''}</span></div></div>` : ''}
    ${a.provider === 'imap' && !R.canSend(a) ? `<div class="set-row acct-problem"><span class="mb-ic">${ic('info', 'sm')}</span><div class="k"><span>${esc((a.server || {}).send_note || 'This account receives mail in Letter but can’t send.')}</span></div><button class="btn sm outline" data-s="reconnect" data-id="${a.id}">Change</button></div>` : ''}
    ${a.provider === 'imap' ? `<div class="set-row"><div class="k"><b>Aliases</b><span>Other addresses that deliver here. A reply goes from the one the message was sent to.</span></div><input class="inp inline" data-acct-alias="${a.id}" value="${esc(((a.server || {}).aliases || []).join(', '))}" placeholder="alias@${esc(a.email.split('@')[1])}" maxlength="600" autocapitalize="off" spellcheck="false" aria-label="Aliases for ${esc(a.email)}"></div>` : ''}
    <div class="set-row"><div class="k"><b>Name in Letter</b></div><input class="inp inline" data-acct-label="${a.id}" value="${esc(a.label || '')}" placeholder="${esc(a.email.split('@')[0])}" maxlength="40" aria-label="Name in Letter"></div>
    <div class="set-row"><div class="k"><b>Color</b></div><div class="swatches">${COLORS.map((c) => `<button class="sw ${a.color.toUpperCase() === c ? 'on' : ''}" style="--c:${c}" data-s="color" data-id="${a.id}" data-c="${c}" aria-label="Color ${c}" aria-pressed="${a.color.toUpperCase() === c}"><i></i></button>`).join('')}</div></div>
    <div class="set-row sig-row"><div class="k"><b>Signature</b><span>Added to new messages, replies and forwards from this account. Saves as you type.</span></div>
      <div class="sig-ed">${R.rich.toolbar()}<div class="sig-body" contenteditable="true" role="textbox" aria-multiline="true" aria-label="Signature for ${esc(a.email)}" data-sig="${a.id}" data-ph="Your name, title, links…">${R.rich.clean(a.signature_html)}</div></div></div>
    <div class="set-row"><div class="k"><b>Remove from Letter</b><span>Deletes Letter’s copy. Nothing changes in ${provName(a)}.</span></div><button class="link subtle-danger" data-s="remove" data-id="${a.id}">Remove</button></div>
  </div>`;
}
const tc = (v) => v === 'system' ? `<div class="tc system"><div class="tc light"><div class="tc-s"><i class="a"></i><i></i><i></i></div><div class="tc-m"><i class="r"></i><i class="r"></i></div></div><div class="tc dark"><div class="tc-s"><i class="a"></i><i></i><i></i></div><div class="tc-m"><i class="r"></i><i class="r"></i></div></div></div>` : `<div class="tc ${v}"><div class="tc-s"><i class="a"></i><i></i><i></i><i></i></div><div class="tc-m"><i class="r"></i><i class="r"></i><i class="r"></i></div></div>`;
let LOAD_N = 0;   // goes up when a section's data arrives, so search looks again
const LOAD = {};   // section data loaded from the server: rules, senders, grants, audit
async function need(k, fn) { if (LOAD[k] && LOAD[k].at > Date.now() - 15000) return LOAD[k].v; try { LOAD[k] = { v: await fn(), at: Date.now() }; LOAD_N++; } catch (e) { LOAD[k] = { v: null, err: errMsg(e), at: Date.now() }; } return LOAD[k].v; }
const reload = (k) => { delete LOAD[k]; draw(); };
const asking = {};
const loading = (k, fn) => { if (!LOAD[k]) { (asking[k] = asking[k] || need(k, fn).finally(() => { delete asking[k]; })).then(() => SET && !document.querySelector('.rt-pop') && draw(true)); return '<div class="list-ed"><div class="empty"><span class="spin sm"></span></div></div>'; } return null; };
const p3Note = '<div class="set-group"><div class="set-row"><span class="n-ic" style="color:var(--warn)">' + ic('info', 'sm') + '</span><div class="k"><b>Waiting for the server update</b><span>This turns on once Letter’s December database update is applied in Supabase.</span></div></div></div>';
const sameAi = (g) => (LOAD.grants.v || []).filter((x) => !x.revoked_at && String(x.client_name || 'Assistant').toLowerCase() === String(g.client_name || 'Assistant').toLowerCase());
const MCP_URL = () => `${R.SB_URL}/functions/v1/mail-mcp`;
// Revoking also withdraws the sign-in approval, so the next connection asks again instead of silently reusing it.
async function endAi(g) {
  const all = sameAi(g).map((x) => x.client_id);
  await q(sb.from('mail_mcp_grants').update({ revoked_at: new Date().toISOString() }).in('client_id', all));
  if (!R.demo) for (const id of all) { try { await sb.auth.oauth.revokeGrant({ clientId: id }); } catch (e) {} }
}
// Checks everything on Letter's side. Only the assistant itself can prove its own end, which "last used" shows.
async function testAi(cid) {
  const set = (ok, text) => { if (!SET) return; (SET.test = SET.test || {})[cid] = { ok, text }; draw(); };
  set(true, 'Testing…');
  try {
    if (R.demo) return set(true, 'Letter’s side is working.');
    const r = await fetch(MCP_URL(), { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}', signal: AbortSignal.timeout(15000) });
    if (r.status !== 401) return set(false, `Letter’s connector answered ${r.status} where a sign-in request was expected.`);
    const c = await q(sb.rpc('mail_mcp_check', { p_client_id: cid }));
    if (!c.approved) return set(false, 'The sign-in approval is missing. Press Reconnect.');
    if (!c.signed_in) return set(false, 'The assistant’s sign-in has ended. Press Reconnect.');
    if (!c.access) return set(false, 'Read is off, so every request is refused.');
    set(true, 'Letter’s side is working. “Last used” updates when the assistant gets through.');
  } catch (e) { set(false, errMsg(e) || 'Couldn’t reach Letter’s connector.'); }
}
const SCOPES = [['can_read', 'Read', 'Open conversations'], ['can_search', 'Search', 'Search all mail'], ['can_triage', 'Triage', 'Archive, mark read, move to folders, snooze, spam'], ['can_draft', 'Draft', 'Write drafts for you to review'], ['can_organize', 'Organize', 'Rules, blocking, unsubscribing']];
// Off for every connection until you switch them on here. The Allow popup never offers them.
const SENSITIVE = [['can_signature', 'Edit signature', 'Read and rewrite your signatures'], ['can_settings', 'Edit settings', 'Theme, density and reading settings'], ['can_send', 'Send email', 'Send mail as you, without asking first']];
const scopeOn = (g, k) => k === 'can_read' ? !!g.can_read : k === 'can_search' ? !!(g.can_search ?? g.can_read) : SENSITIVE.some(([s]) => s === k) ? g[k] === true : !!(g[k] ?? g.can_write);
const scopeCell = (g, [k, n, d]) => `<div class="scope"><div class="k"><b>${n}</b><span>${d}</span></div>${R.tog('scope:' + g.client_id + ':' + k, scopeOn(g, k), `aria-label="${n}"`)}</div>`;
const expiryText = (g) => !g.expires_at ? '' : new Date(g.expires_at) <= new Date() ? 'Expired' : 'Ends ' + new Date(g.expires_at).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
// Which accounts, until when, and a one-click way back to looking only.
const limitsHtml = (g) => {
  const on = (id) => !Array.isArray(g.accounts) || g.accounts.includes(id), id = esc(g.client_id);
  return `<div class="ai-limits"><div class="ai-limit"><span>Accounts</span><div class="ai-chips">${S.accounts.map((a) => `<button class="ai-chip ${on(a.id) ? 'on' : ''}" aria-pressed="${on(a.id)}" data-s="ai-account" data-id="${id}" data-a="${a.id}">${R.provLogo(a)}<span>${esc(a.email)}</span></button>`).join('')}</div></div>
    <div class="ai-limit"><label for="exp-${id}">Access ends</label><select class="inp ai-exp" id="exp-${id}" data-ai-exp="${id}"><option value="keep" selected>${g.expires_at ? expiryText(g) : 'Never (until revoked)'}</option>${g.expires_at ? '<option value="0">Never (until revoked)</option>' : ''}<option value="1">In 24 hours</option><option value="7">In 7 days</option><option value="30">In 30 days</option></select>
    <button class="btn sm outline" data-s="ai-readonly" data-id="${id}">Make read-only</button></div></div>`;
};
const scopesHtml = (g) => `<div class="scopes">${SCOPES.map((s) => scopeCell(g, s)).join('')}<div class="scope-h">Only when you turn them on</div>${SENSITIVE.map((s) => scopeCell(g, s)).join('')}${g.can_send === true ? `<p class="scope-warn" role="note">${ic('warn', 'sm')}<span>This assistant can send mail as you from any connected account.</span></p>` : ''}</div>`;
function saveGrant(g, patch, done = 'Access updated. It applies to the next request.') {
  const all = sameAi(g); all.forEach((x) => Object.assign(x, patch)); draw();
  q(sb.from('mail_mcp_grants').update(patch).in('client_id', all.map((x) => x.client_id))).then(() => toast(done)).catch((x) => { fail(x, 'Couldn’t save'); reload('grants'); });
}
document.addEventListener('change', (e) => {
  const sel = e.target.closest && e.target.closest('[data-ai-exp]'); if (!sel || sel.value === 'keep') return;
  const g = (LOAD.grants.v || []).find((x) => x.client_id === sel.dataset.aiExp); if (!g) return;
  saveGrant(g, { expires_at: +sel.value ? new Date(Date.now() + +sel.value * 864e5).toISOString() : null }, 'Saved');
});
function setScope(g, k, on) {
  const patch = { [k]: on };
  if (k === 'can_read' && !on) Object.assign(patch, { can_search: false, can_triage: false, can_draft: false, can_organize: false, can_write: false, can_signature: false, can_settings: false, can_send: false });
  if (k !== 'can_read' && on) patch.can_read = true;
  // Switching one of these must not quietly change the others: older connections read them from can_write.
  for (const o of ['can_triage', 'can_draft', 'can_organize']) if (!(o in patch) && g[o] == null) patch[o] = !!g.can_write;
  saveGrant(g, patch);
}
// A setting saved on its own, at once; the page's unsaved changes are left as they are.
R.setPref = async (k, v) => { S.cfg = { ...S.cfg, [k]: v }; if (DRAFT) DRAFT.cfg[k] = v; R.saveLocal(); R.applyTheme(); await R.saveSettingsRow(S.cfg, k); };
const cssHex = (n) => { const v = getComputedStyle(document.documentElement).getPropertyValue(n).trim(); return /^#[0-9a-f]{6}$/i.test(v) ? v : '#888888'; };
const accentName = () => (JNLook.ACCENTS.find(([v]) => v === (S.cfg.accent || '')) || [])[1];
// A colour too close to the background isn't used as it is (look.js): the swatch shows what is really on screen.
const faint = () => !accentName() && document.documentElement.getAttribute('data-accent') === 'low';
const accentLabel = () => accentName() || (faint() ? `${esc(S.cfg.accent)} is too faint on this theme, so ${document.documentElement.dataset.theme === 'light' ? 'black' : 'white'} is used` : 'custom ' + esc(S.cfg.accent));
// The activity log is written by the server, which says label for what Letter calls a folder.
const folderWords = (t) => String(t).replace(/\bAdded label (“[^”]*”) on\b/, 'Moved to the folder $1:').replace(/\bRemoved label (“[^”]*”) on\b/, 'Taken out of the folder $1:').replace(/\blabels\b/g, 'folders').replace(/\blabel\b/g, 'folder').replace(/\bLabel\b/g, 'Folder');
// Small pictures of what Density and the reading pane do.
const densityPreview = (rows) => `<div class="pv-rows${rows === 'one' ? ' one' : ''}" data-preview="rows" aria-hidden="true">${[['Maya Chen', 'Homepage review, final round', 'Round four is up. We tightened the hero.'], ['Sam Ortiz', 'Notes from Thursday', 'Attached, sorted by sign-up date.']].map(([w, s, p]) => `<div><i></i><span><b>${w}</b><em>${s}</em><small>${p}</small></span></div>`).join('')}</div>`;
// The same message at the three widths, drawn to scale against a wide reading pane.
const widthPreview = (v) => `<div class="pv-width" data-preview="readerWidth" data-w="${v}" aria-hidden="true"><div><b></b><i></i><i></i><i></i></div></div>`;
const panePreview = (v) => `<div class="pv-pane${v === 'off' ? ' off' : ''}" data-preview="readingPane" aria-hidden="true"><i></i><i></i><i></i></div>`;
// The look changed (here, in Daylight or in Shelf): Settings shows it, and it never counts as an unsaved change
R.lookChanged = () => { if (!SET) return; DRAFT.cfg.theme = S.cfg.theme; DRAFT.cfg.accent = S.cfg.accent; if (!(document.activeElement && document.activeElement.matches('[data-accent-custom]'))) R.redrawSettings(); };
const extra = (k) => (R.setExtra && R.setExtra[k] ? R.setExtra[k]() : '');
const SEC = {
  writing: () => '<h2>Writing & alerts</h2><p class="lede">Notifications, templates, saved searches and your away reply.</p>',
  general: () => `<h2>Profile</h2><p class="lede">One account for Daylight, Letter, Shelf and Vault. Changes show up in all four.</p>
    <div class="set-group"><div class="set-group-title">Profile</div><div class="set-row">${R.meAv('s56')}<div class="k"><b>${esc(S.me.name)}</b><span>${esc(S.me.email)}</span></div>
      <button class="btn sm outline" data-s="avatar">${S.me.avatarUrl ? 'Change photo' : 'Upload photo'}</button>${S.me.avatarUrl ? '<button class="btn sm ghost" data-s="avatar-remove">Remove</button>' : ''}</div>
      <div class="set-row"><div class="k"><b>Display name</b><span>How you appear across your apps</span></div><input class="inp inline" data-cfg="name" value="${esc(DRAFT.name)}" maxlength="60" aria-label="Display name"></div>
      <div class="set-row"><div class="k"><b>Log out</b><span>Signs you out of Letter on this device</span></div><button class="btn sm outline" data-s="signout">${ic('signout', 'sm')}Log out</button></div></div>`,
  appearance: () => `${''}<h2>Appearance</h2><p class="lede">Theme and accent apply right away, in Daylight, Letter, Shelf and Vault. The rest previews as you pick it and is kept when you save.</p>
    <div class="theme-cards" role="radiogroup" aria-label="Theme">${[['system', 'System'], ['light', 'Light'], ['dark', 'Dark']].map(([v, l]) => `<button class="theme-card ${S.cfg.theme === v ? 'on' : ''}" data-seg="theme" data-v="${v}" role="radio" aria-checked="${S.cfg.theme === v}">${tc(v)}<span>${l}</span></button>`).join('')}</div>
    <div class="set-group"><div class="set-group-title acc-t">Accent color<span class="sw-name">${faint() ? '' : 'Using '}${accentLabel()}</span></div>
      <div class="accent-sw" role="radiogroup" aria-label="Accent color">${JNLook.ACCENTS.map(([v, l]) => `<button class="swatch ${(S.cfg.accent || '') === v ? 'on' : ''}" style="--sw:${v || 'var(--accent-own)'};--sw-check:${v ? JNLook.onAccent(v) : 'var(--on-accent-own)'}" data-seg="accent" data-v="${v}" role="radio" aria-checked="${(S.cfg.accent || '') === v}" aria-label="${l}" title="${l}"><em>${l}</em></button>`).join('')}
        <label class="swatch custom ${accentName() ? '' : 'on'}" style="--sw:${faint() ? 'var(--accent)' : esc(S.cfg.accent || '#888888')};--sw-check:${faint() ? 'var(--on-accent)' : JNLook.onAccent(S.cfg.accent || '#888888')}" title="Custom color"><input type="color" value="${esc((S.cfg.accent || cssHex('--accent-own')).toLowerCase())}" data-accent-custom aria-label="Custom accent color"><span>${ic('plus', 'xs')}</span><em>Custom</em></label></div></div>
    <div class="set-group"><div class="set-group-title">Display</div>
      <div class="set-row"><div class="k"><b>Density</b><span>Comfortable shows a preview line under each subject</span></div>${R.seg('rows', DRAFT.cfg.rows, [['two', 'Comfortable'], ['one', 'Compact']])}</div>
      ${densityPreview(DRAFT.cfg.rows)}
      <div class="set-row"><div class="k"><b>Reader width</b><span>How wide a conversation’s text can get</span></div>${R.seg('readerWidth', DRAFT.cfg.readerWidth || 'default', [['narrow', 'Narrow'], ['default', 'Default'], ['wide', 'Wide']])}</div>
      ${widthPreview(DRAFT.cfg.readerWidth || 'default')}
      <div class="set-row"><div class="k"><b>Text size</b><span>Mail lists, conversations and writing</span></div>${R.seg('textSize', DRAFT.cfg.textSize || 'm', [['s', 'Small'], ['m', 'Default'], ['l', 'Large']])}</div>
      <div class="set-row"><div class="k"><b>Counts in the sidebar</b><span>Small numbers beside mailboxes, accounts and folders. Nothing shows at zero.</span></div>${R.seg('unreadCount', DRAFT.cfg.unreadCount || 'show', [['show', 'Show'], ['hide', 'Hide']])}</div>
      <div class="set-row"><div class="k"><b>Designed emails in dark mode</b><span>White card shows the sender’s own colors. Darkened flips them to match Letter.</span></div>${R.seg('darkMail', DRAFT.cfg.darkMail === 'invert' ? 'invert' : 'original', [['original', 'White card'], ['invert', 'Darkened']])}</div></div>`,
  reading: () => `<h2>Inbox & reading</h2><p class="lede">How your inbox is arranged and how conversations open.</p>
    <div class="set-group"><div class="set-group-title">Inbox</div>
      <div class="set-row"><div class="k"><b>Group by category</b><span>Primary, Updates and Promotions tabs at the top of the Inbox</span></div>${R.tog('categories', DRAFT.cfg.categories !== false, R.P3 ? '' : 'disabled')}</div>
      <div class="set-row"><div class="k"><b>Reading pane</b><span>Side by side, or the conversation takes the whole page</span></div>${R.seg('readingPane', DRAFT.cfg.readingPane || 'right', [['right', 'Side by side'], ['off', 'Full page']])}</div>
      ${panePreview(DRAFT.cfg.readingPane || 'right')}
      <div class="set-row"><div class="k"><b>Mark as read</b><span>When a conversation counts as read</span></div>${R.seg('markRead', DRAFT.cfg.markRead, [['open', 'When opened'], ['manual', 'Only when I say']])}</div></div>
    <div class="set-group"><div class="set-group-title">Sending</div>
      <div class="set-row"><div class="k"><b>Undo send</b><span>Seconds you have to take a message back after pressing Send</span></div>${R.seg('undoSend', String(DRAFT.cfg.undoSend ?? 5), [['0', 'Off'], ['5', '5 s'], ['10', '10 s'], ['20', '20 s']])}</div>
      </div>
    <div class="set-group"><div class="set-group-title">Privacy</div>
      <div class="set-row"><div class="k"><b>Remote pictures</b><span>Unfamiliar: hidden for spam, suspicious mail and people you’ve never written to</span></div>${R.seg('remoteImages', DRAFT.cfg.remoteImages || 'safe', [['safe', 'Unfamiliar'], ['ask', 'Always ask'], ['always', 'Always load']])}</div></div>`,
  accounts: () => `<h2>Accounts</h2><p class="lede">Every account in your unified inbox: Gmail, Outlook and any other email (IMAP). Sign-ins stay encrypted on Letter’s server, never in this browser.</p>
    ${S.accounts.map(acctCard).join('')}
    <div class="set-group"><div class="set-row"><span class="prov-ic sm">${ic('plus', 'sm')}</span><div class="k"><b>Add an account</b><span>Gmail, Outlook, or any other email address</span></div><button class="btn sm outline" data-s="add" data-p="gmail">Gmail</button><button class="btn sm outline" data-s="add" data-p="outlook">Outlook</button><button class="btn sm outline" data-s="add" data-p="imap">Other</button></div></div>`,
  labels: () => R.labelsSec(),
  rules: () => { if (!R.P3) return '<h2>Rules</h2><p class="lede">Sort new mail automatically.</p>' + p3Note; const l = loading('rules', R.D.rules); const rules = LOAD.rules && LOAD.rules.v || [];
    const desc = (r) => { const m = [r.match.from && `from ${r.match.from}`, r.match.subject && `subject has “${r.match.subject}”`, r.match.to && `to ${r.match.to}`].filter(Boolean).join(' and '); const a = [r.actions.label && `move to the folder “${r.actions.label}”`, r.actions.archive && 'skip the Inbox', r.actions.read && 'mark read', r.actions.star && 'star', r.actions.spam && 'send to Spam'].filter(Boolean).join(', '); return `If ${m}: ${a}`; };
    return `<h2>Rules</h2><p class="lede">Sort new mail as it arrives, in every account. Unsubscribing and Muse can add rules too; each says where it came from.</p>
    <div class="set-group">${l || `<div class="list-ed">${rules.length ? rules.map((r) => `<div class="li"><span class="tag-ic">${r.created_by === 'muse' ? R.aiMark('Muse') : ic(r.created_by === 'unsubscribe' ? 'mailX' : 'filter', 'sm')}</span><div class="t"><b>${esc(desc(r))}</b><span>${r.created_by === 'unsubscribe' ? 'From unsubscribing' : r.created_by === 'muse' ? 'Made by Muse' : 'Made by you'} · used ${r.hits || 0} time${r.hits === 1 ? '' : 's'}</span></div>${R.tog('rule:' + r.id, r.enabled !== false, `aria-label="Rule on: ${esc(desc(r))}"`)}<button class="btn sm ghost" data-s="rule-edit" data-id="${r.id}">Edit</button></div>`).join('') : '<div class="empty">No rules yet.</div>'}</div>`}
      <div class="add-line"><button class="btn sm primary" data-s="rule-new">${ic('plus', 'sm')}New rule</button></div></div>`; },
  spam: () => { if (!R.P3) return '<h2>Spam & senders</h2><p class="lede">Blocked, trusted and unsubscribed senders.</p>' + p3Note; const l = loading('senders', R.D.senders); const all = LOAD.senders && LOAD.senders.v || [];
    const list = (kind, empty, btn) => { const xs = all.filter((x) => x.kind === kind); return `<div class="list-ed">${xs.length ? xs.map((x) => { let note = {}; try { note = JSON.parse(x.note || '{}'); } catch (e) {} return `<div class="li">${R.personAv(x.name, x.address.replace(/^@/, ''), 's28')}<div class="t"><b>${esc(x.address)}</b><span>${esc(x.name || '')}${kind === 'unsubscribed' ? `${x.name ? ' · ' : ''}${note.method === 'one_click' ? 'One-click' : note.method === 'mailto' ? 'By email' : 'On their page'} · ${R.fmtDate(x.created_at)}${(note.undo || []).length ? ` · ${(note.undo || []).length} cleaned up` : ''}` : kind === 'block' ? ' · future mail goes to Spam' : ' · never flagged as spam'}</span></div><button class="btn sm ghost" data-s="${btn[0]}" data-a="${esc(x.address)}">${btn[1]}</button></div>`; }).join('') : `<div class="empty">${empty}</div>`}</div>`; };
    const level = S.cfg.spamSensitivity || 'normal';
    const WHAT = { low: 'Only clear forgeries: a failed sender check, a look-alike domain, or a name that doesn’t match the address.', normal: 'Forgeries, plus mail that shows two weaker signs together, such as pressure language and a different reply address.', high: 'Any single weak sign is enough. Expect some warnings on honest mail.' };
    return `<h2>Spam & senders</h2><p class="lede">Gmail and Outlook decide what goes to the Spam folder. Letter adds warnings on top, and never deletes anything on its own. Verified companies are never flagged unless you do it yourself.</p>
    <div class="set-group"><div class="set-group-title">Warnings</div><div class="set-row"><div class="k"><b>How cautious</b><span>${WHAT[level]}</span></div>${R.seg('spamSensitivity', level, [['low', 'Fewer'], ['normal', 'Balanced'], ['high', 'More']])}</div></div>
    ${l || `<div class="set-group"><div class="set-group-title">Blocked</div>${list('block', 'Nobody is blocked.', ['unblock', 'Unblock'])}<div class="add-line"><input class="inp" id="blk-in" placeholder="name@example.com or @example.com" aria-label="Address to block"><button class="btn sm outline" data-s="block-add" disabled>Block</button></div></div>
    <div class="set-group"><div class="set-group-title">Unsubscribed</div>${list('unsubscribed', 'You haven’t unsubscribed from anything in Letter yet.', ['undo-unsub', 'Undo'])}</div>
    <div class="set-group"><div class="set-group-title">Always trusted</div>${list('allow', 'Senders you mark “Not spam” or “It’s safe” appear here.', ['unallow', 'Remove'])}<div class="add-line"><input class="inp" id="alw-in" placeholder="name@example.com or @example.com" aria-label="Address to trust"><button class="btn sm outline" data-s="allow-add" disabled>Trust</button></div></div>`}`; },
  shortcuts: () => `<h2>Shortcuts</h2><p class="lede">Keys for moving through mail without the mouse. Press ? anywhere to see them.</p>
    <div class="set-group"><div class="set-row"><div class="k"><b>Keyboard shortcuts</b><span>Turn off if keys get in the way</span></div>${R.tog('shortcuts', DRAFT.cfg.shortcuts)}</div></div>
    <div class="set-group"><div class="kbd-list">${R.SHORTCUTS.map(([k, l]) => l ? `<div class="kbd-row"><span>${esc(l)}</span>${R.keysHtml(k)}</div>` : `<div class="kbd-group">${esc(k)}</div>`).join('')}</div></div>`,
  ai: () => {
    const head = `<h2>AI access</h2><p class="lede">Let Muse or another assistant read, search, draft and organize your mail. Sending, editing your signature and changing settings stay off unless you turn them on below.</p>`;
    const conn = `<div class="set-group"><div class="set-group-title">Connect an assistant</div>
      <div class="set-row"><div class="k"><b>Letter’s connector address</b><span>Paste it into your assistant as a custom connector, sign in, and choose Allow. A new connection starts with Read and Search only.</span><details class="mcp-d"><summary>Show address</summary><code class="mcp-url">${esc(MCP_URL())}</code></details></div><button class="btn sm primary" data-s="copy-mcp">${ic('copy', 'sm')}Copy address</button></div></div>`;
    if (!R.P3) return head + conn + p3Note;
    const l = loading('grants', R.D.grants), l2 = loading('audit', R.D.audit);
    // Reconnecting registers an assistant afresh, so one assistant can hold several grants. They show and change as one.
    const by = new Map();
    for (const g of (LOAD.grants && LOAD.grants.v || []).filter((x) => !x.revoked_at)) { const k = String(g.client_name || 'Assistant').toLowerCase(); const have = by.get(k); if (!have) by.set(k, { ...g }); else if ((g.last_used_at || g.granted_at) > (have.last_used_at || have.granted_at)) by.set(k, { ...g }); }
    const gs = [...by.values()];
    if (!SET.others) { SET.others = []; R.otherAssistants && R.otherAssistants().then((x) => { if (SET) { SET.others = x; if (SET.others.length) draw(); } }).catch(() => {}); }
    const named = new Set([...by.keys()]);
    const offers = [...new Map(SET.others.filter((o) => !named.has(o.name.toLowerCase())).map((o) => [o.name.toLowerCase(), o])).values()];
    const au = LOAD.audit && LOAD.audit.v || [];
    return head + conn + `<div class="set-group"><div class="set-group-title">Connected assistants</div>${l || (gs.length ? gs.map((g) => { const ai = R.aiFor(g.client_name); return `<div class="set-row" style="flex-wrap:wrap">${R.aiTile(ai, true)}<div class="k"><b>${esc(ai ? ai.name : g.client_name || 'Assistant')}</b><span>Connected ${R.fmtDate(g.granted_at)}${g.last_used_at ? ` · last used ${R.fmtAgo(g.last_used_at)}` : ' · not used yet'}${g.expires_at ? ` · ${esc(expiryText(g).replace(/^E/, 'e'))}` : ''}</span>${g.last_error ? `<span class="bad-txt">Last error${g.last_error_at ? ' ' + R.fmtAgo(g.last_error_at) : ''}: ${esc(g.last_error)}</span>` : ''}${SET.test && SET.test[g.client_id] ? `<span class="ai-test ${SET.test[g.client_id].ok ? 'ok' : 'bad-txt'}" role="status">${esc(SET.test[g.client_id].text)}</span>` : ''}</div>
        <div class="ai-acts"><button class="btn sm outline" data-s="ai-test" data-id="${esc(g.client_id)}">Test connection</button><button class="btn sm outline" data-s="ai-reconnect" data-id="${esc(g.client_id)}">Reconnect</button><button class="btn sm danger" data-s="revoke" data-id="${esc(g.client_id)}">Revoke</button></div>
        ${limitsHtml(g)}${scopesHtml(g)}</div>`; }).join('') : '<div class="list-ed"><div class="empty">No assistant has access to your mail.</div></div>')}${offers.map((o) => `<div class="set-row">${R.aiTile(R.aiFor(o.name), true)}<div class="k"><b>${esc(o.name)}</b><span>Connected to your account, with no access to your mail</span></div><button class="btn sm outline" data-s="give" data-id="${esc(o.id)}" data-name="${esc(o.name)}">Give access</button></div>`).join('')}</div>
      <div class="set-group audit"><div class="set-group-title">Activity</div>${l2 || `<div class="list-ed">${au.length ? au.slice(0, SET.auditN || 40).map((x) => `<div class="li"><span class="tag-ic">${ic(/^send_/.test(x.tool) ? 'send' : /settings/.test(x.tool) ? 'sliders' : /draft|signature/.test(x.tool) ? 'pen' : /rule|block/.test(x.tool) ? 'filter' : /daylight/.test(x.tool) ? 'calPlus' : 'zap', 'sm')}</span><div class="t"><b class="${x.undone_at ? 'undone' : ''}">${esc(folderWords(x.result || x.tool))}</b><span title="${esc(new Date(x.created_at).toLocaleString())}">${esc(x.client_name || 'Assistant')} · ${esc(String(x.target || '').replace(/\b(\d+) (\w+)\(s\)/g, (_, n, w) => `${n} ${w}${n === '1' ? '' : 's'}`))}${x.meta && (x.meta.account || x.meta.accounts) ? ` · ${esc(x.meta.account || x.meta.accounts.join(', '))}` : ''} · ${esc(new Date(x.created_at).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }))}${x.undone_at ? ' · undone' : ''}</span></div>${x.undo && !x.undone_at ? `<button class="btn sm ghost" data-s="undo-mcp" data-id="${x.id}">${ic('undo', 'sm')}Undo</button>` : ''}</div>`).join('') : '<div class="empty">Nothing yet. Everything an assistant reads or changes shows here.</div>'}${au.length > (SET.auditN || 40) ? '<div class="empty"><button class="btn sm ghost" data-s="audit-more">Show older activity</button></div>' : ''}</div>`}</div>`;
  },
  about: () => `<h2>About & data</h2><p class="lede">What Letter keeps and where.</p>
    <div class="set-group">
      <div class="set-row"><div class="k"><b>Your mail</b><span>A copy of the last 60 days lives in your own database rows (only you can read them). Gmail and Outlook stay the source of truth.</span></div></div>
      <div class="set-row"><div class="k"><b>Sign-ins</b><span>Google and Microsoft tokens are encrypted on Letter’s server and never reach the browser.</span></div></div>
      <div class="set-row"><div class="k"><b>Staying current</b><span>Every account is checked every 2 minutes. Letter warns you if one falls behind.</span></div></div>
      <div class="set-row"><div class="k"><b>Shelf and Daylight</b><span>Attach from Shelf and save attachments to Shelf, all with the same account.</span></div><a class="btn sm outline" href="https://drive.joeynatale.com/" target="_blank" rel="noopener">Shelf</a><a class="btn sm outline" href="https://calendar.joeynatale.com/" target="_blank" rel="noopener">Daylight</a></div>
      <div class="set-row"><div class="k"><b>Privacy policy</b><span>How Letter uses Google and Microsoft data</span></div><a class="btn sm outline" href="privacy/" target="_blank" rel="noopener">${ic('ext', 'sm')}Open</a></div></div>`,
};
function draw(keepTyping) {
  if (!SET) return;
  const { wrap, sec } = SET;
  const rail = wrap.querySelector('.settings-rail');
  if (!rail.querySelector('.sr-find')) {
    rail.innerHTML = `<div class="sr-title">Settings</div><input class="sr-find" type="search" placeholder="Search settings" aria-label="Search settings" autocomplete="off"><div class="sr-list"></div>`;
    const find = rail.querySelector('.sr-find');
    find.oninput = () => { drawRail(); findRows(true); };
    find.onkeydown = (e) => { if (e.key === 'Escape' && find.value) { e.stopPropagation(); find.value = ''; drawRail(); findRows(); } };
  }
  drawRail();
  const pane = wrap.querySelector('.settings-pane');
  // Every section is on one page. A redraw keeps the section at the top exactly where it was, and (after a background
  // load) leaves alone the one being typed in.
  const at = topSection(pane), offset = at ? at.offsetTop - pane.scrollTop : 0;
  const html = (k) => SEC[k]() + extra(k);
  const wire = (sec) => sec.querySelectorAll('.sig-ed').forEach((box) => { const ed = box.querySelector('[data-sig]'); R.rich.wire(box, ed, () => saveSignature(ed)); });
  if (!pane.querySelector('.set-sec')) {
    pane.innerHTML = `<div class="pane-inner enter">${SECTIONS.map(([k, l]) => `<section class="set-sec" data-sec="${k}" aria-label="${esc(l)}">${html(k)}</section>`).join('')}</div>${saveBar()}`;
    wire(pane);
  } else {
    const typing = document.activeElement && document.activeElement.matches('input:not([type="checkbox"]), textarea, [contenteditable="true"]') ? document.activeElement.closest('.set-sec') : null;
    pane.querySelectorAll('.set-sec').forEach((el) => { if (keepTyping && el === typing) return; el.innerHTML = html(el.dataset.sec); wire(el); });
    syncBar();
  }
  sizeLast(pane); findRows();
  if (SET.pinned) scrollToSection(SET.pinned);
  else if (at) { const now = pane.querySelector(`.set-sec[data-sec="${at.dataset.sec}"]`); if (now) pane.scrollTop = now.offsetTop - offset; }
}
const topSection = (pane) => { let cur = null; for (const el of pane.querySelectorAll('.set-sec')) if (!cur || el.offsetTop <= pane.scrollTop + 1) cur = el; return cur; };
// The last section is at least a page tall, so it can be scrolled to the top like the others.
function sizeLast(pane) { const el = pane.querySelector('.set-sec:last-of-type'); if (el) el.style.minHeight = Math.max(0, pane.clientHeight - 30) + 'px'; }
function railSel(sec) {
  if (!SET) return; SET.sec = sec;
  try { localStorage.setItem('letter.setsec', sec); } catch (e) {}
  SET.wrap.querySelectorAll('.settings-rail [data-sec]').forEach((b) => { const on = b.dataset.sec === sec; b.classList.toggle('sel', on); if (on) b.setAttribute('aria-current', 'true'); else b.removeAttribute('aria-current'); });
}
function scrollToSection(sec, smooth) {
  const pane = SET.wrap.querySelector('.settings-pane'), el = pane.querySelector(`.set-sec[data-sec="${sec}"]`); if (!el) return;
  const top = sec === SECTIONS[0][0] ? 0 : el.offsetTop;
  pane.scrollTo({ top, behavior: smooth && !matchMedia('(prefers-reduced-motion: reduce)').matches ? 'smooth' : 'instant' });
}
// A section asked for by name stays in place (even while things above it finish loading) until you scroll yourself.
function goSection(sec, smooth) { if (!SET) return; SET.pinned = sec; railSel(sec); scrollToSection(sec, smooth); }
// The rail follows the section at the top of the page; at the very end it is the last one.
function spy() {
  if (!SET || SET.pinned) return;
  const pane = SET.wrap.querySelector('.settings-pane'), edge = pane.scrollTop + 60; let cur = SECTIONS[0][0];
  pane.querySelectorAll('.set-sec').forEach((el) => { if (el.offsetTop <= edge) cur = el.dataset.sec; });
  if (pane.scrollTop + pane.clientHeight >= pane.scrollHeight - 2) cur = SECTIONS[SECTIONS.length - 1][0];
  if (cur !== SET.sec) railSel(cur);
}
const sigT = {};
function saveSignature(ed) {
  const id = ed.dataset.sig, acct = S.accounts.find((x) => x.id === id); if (!acct) return;
  acct.signature_html = R.rich.clean(ed.innerHTML);
  const html = acct.signature_html;
  clearTimeout(sigT[id]); sigT[id] = setTimeout(() => { if (!R.demo) q(sb.from('mail_accounts').update({ signature_html: html }).eq('id', id)).catch((x) => fail(x, 'Couldn’t save the signature')); }, 600);
}
// A background refresh leaves the page alone while a signature is being typed, so the cursor stays put.
R.redrawSettings = () => { if (SET && !document.activeElement?.closest?.('.sig-ed') && !document.querySelector('.rt-pop')) draw(); };
// The rail, narrowed to the sections that mention what was typed (their names, row titles and descriptions).
const words = {};
function sectionText(k) {
  if (words[k] == null || words[k + '@'] !== LOAD_N) { const d = document.createElement('div'); try { d.innerHTML = SEC[k]() + extra(k); } catch (e) {} words[k] = d.textContent.toLowerCase(); words[k + '@'] = LOAD_N; }
  return words[k];
}
function drawRail() {
  if (!SET) return;
  const rail = SET.wrap.querySelector('.settings-rail'), v = rail.querySelector('.sr-find').value.trim().toLowerCase();
  const hits = SECTIONS.filter(([k, l]) => !v || l.toLowerCase().includes(v) || sectionText(k).includes(v));
  rail.querySelector('.sr-list').innerHTML = hits.map(([k, l, i]) => `<button class="nav ${k === SET.sec ? 'sel' : ''}" data-sec="${k}" title="${l}">${ic(i)}<span class="lbl">${l}</span></button>`).join('') || '<p class="sr-none">Nothing matches.</p>';
}
// What was typed is marked on the page too, and the page goes to the first row that has it.
function findRows(go) {
  if (!SET) return;
  const v = SET.wrap.querySelector('.sr-find').value.trim().toLowerCase(), pane = SET.wrap.querySelector('.settings-pane');
  pane.querySelectorAll('.found').forEach((el) => el.classList.remove('found'));
  if (!v) return;
  const secs = SECTIONS.filter(([k, l]) => l.toLowerCase().includes(v) || sectionText(k).includes(v)).sort((a, b) => b[1].toLowerCase().includes(v) - a[1].toLowerCase().includes(v)).map(([k]) => pane.querySelector(`.set-sec[data-sec="${k}"]`));
  const rows = (sec) => [...sec.querySelectorAll('.set-row, .li, .kbd-row, .accent-sw, .theme-card, .scope')].filter((el) => (el.textContent + ' ' + (el.closest('.set-group')?.querySelector('.set-group-title')?.textContent || '')).toLowerCase().includes(v));
  secs.forEach((sec) => rows(sec).forEach((el) => el.classList.add('found')));
  if (!go || !secs.length) return;
  const sec = secs[0], named = SECTIONS.find(([k]) => k === sec.dataset.sec)[1].toLowerCase().includes(v), row = named ? null : rows(sec)[0];
  goSection(sec.dataset.sec);
  if (row) { const at = row.getBoundingClientRect().top - pane.getBoundingClientRect().top + pane.scrollTop; if (at - sec.offsetTop > pane.clientHeight * .6) { SET.pinned = null; pane.scrollTo({ top: at - 90, behavior: 'instant' }); } }
}
let labelT = 0;
let aliasT = 0;
async function act(a, b) {
  if (a === 'save') return save();
  if (a === 'copy-mcp') { try { await navigator.clipboard.writeText(MCP_URL()); toast('Connector address copied', { icon: 'check' }); } catch (e) { toast(MCP_URL()); } return; }
  if (a === 'rule-new') return R.X.ruleDialog({});
  if (a === 'rule-edit') return R.X.ruleDialog({}, (LOAD.rules.v || []).find((r) => r.id === b.dataset.id));
  if (a === 'unblock') { await R.X.unblock(b.dataset.a); return reload('senders'); }
  if (a === 'undo-unsub') { b.disabled = true; try { const r = await R.mailApi('undo_unsubscribe', { address: b.dataset.a }); toast(`Undone. ${r.restored || 0} put back, Spam rule removed.`); R.refreshList && R.refreshList(); } catch (e) { fail(e, 'Couldn’t undo'); } return reload('senders'); }
  if (a === 'unallow') { try { await q(sb.from('mail_senders').delete().eq('address', b.dataset.a).eq('kind', 'allow')); } catch (e) { fail(e, 'Couldn’t remove'); } return reload('senders'); }
  if (a === 'block-add' || a === 'allow-add') { const inp = SET.wrap.querySelector(a === 'block-add' ? '#blk-in' : '#alw-in'); const v = inp.value.trim().toLowerCase(); if (!/^(@[^\s@]+\.[^\s@]+|[^\s@]+@[^\s@]+\.[^\s@]+)$/.test(v)) { inp.classList.add('bad'); return toast('Enter an email address or @domain', { err: true }); } if (a === 'block-add') await R.X.block(v); else { try { await q(sb.from('mail_senders').upsert({ user_id: S.me.id, address: v, kind: 'allow' }, { onConflict: 'user_id,address,kind' })); toast(`${v} is trusted`); } catch (e) { fail(e, 'Couldn’t save'); } } return reload('senders'); }
  if (a === 'give') return R.consentPopup({ name: b.dataset.name, host: 'Already connected to your account', cid: b.dataset.id, pref: {}, onDone: () => reload('grants') });
  if (a === 'revoke') { const g = (LOAD.grants.v || []).find((x) => x.client_id === b.dataset.id); return confirmDialog({ title: `Revoke ${g.client_name || 'this assistant'}?`, text: 'It loses access to Letter immediately. Its past actions stay in the activity log, and you can connect it again any time.', ok: 'Revoke', run: async () => { try { await endAi(g); toast(`${g.client_name || 'Assistant'} can’t use Letter any more`); } catch (e) { fail(e, 'Couldn’t revoke'); } reload('grants'); } }); }
  if (a === 'ai-test') return testAi(b.dataset.id);
  if (a === 'audit-more') { SET.auditN = (SET.auditN || 40) + 80; return draw(); }
  if (a === 'ai-readonly') { const g = (LOAD.grants.v || []).find((x) => x.client_id === b.dataset.id); return saveGrant(g, { can_read: true, can_search: true, can_triage: false, can_draft: false, can_organize: false, can_write: false, can_signature: false, can_settings: false, can_send: false }, 'This assistant can now only read and search'); }
  if (a === 'ai-account') { const g = (LOAD.grants.v || []).find((x) => x.client_id === b.dataset.id); const all = S.accounts.map((x) => x.id); const have = new Set(Array.isArray(g.accounts) ? g.accounts : all); have.has(b.dataset.a) ? have.delete(b.dataset.a) : have.add(b.dataset.a); const list = all.filter((x) => have.has(x)); return saveGrant(g, { accounts: list.length === all.length ? null : list }); }
  if (a === 'ai-reconnect') { const g = (LOAD.grants.v || []).find((x) => x.client_id === b.dataset.id); const n = g.client_name || 'this assistant'; return confirmDialog({ title: `Reconnect ${n}?`, text: `Letter forgets this connection. Then, in ${n}, disconnect Letter and connect it again, and choose Allow.`, ok: 'Reconnect', danger: false, run: async () => { try { await endAi(g); toast(`Now connect Letter again from ${n}`); } catch (e) { fail(e, 'Couldn’t reset the connection'); } reload('grants'); } }); }
  if (a === 'undo-mcp') { b.disabled = true; try { await R.mailApi('undo_mcp', { id: b.dataset.id }); toast('Undone', { icon: 'undo' }); R.refreshList && R.refreshList(); } catch (e) { fail(e, 'Couldn’t undo that'); } return reload('audit'); }
  if (a === 'discard') return discard();
  if (a === 'avatar') { const [f] = await R.pickFile('image/*'); if (f) { await R.setAvatar(f); draw(); } return; }
  if (a === 'avatar-remove') { await R.removeAvatar(); return draw(); }
  if (a === 'signout') return R.signOut();
  if (a === 'add') return R.connectAccount(b.dataset.p);
  if (a === 'reconnect') { const x = S.accounts.find((y) => y.id === b.dataset.id); return R.connectAccount(x.provider, x.id); }
  if (a === 'sync') {
    b.disabled = true; b.innerHTML = `<span class="spin sm"></span>Syncing`;
    try { const r = await R.mailApi('sync', { account_id: b.dataset.id }); await R.reloadAccounts(); toast(r.ok ? 'Up to date' : 'Sync failed: ' + ((r.results || [])[0] || {}).error); } catch (e) { fail(e, 'Couldn’t sync'); }
    return draw();
  }
  if (a === 'color') {
    const acct = S.accounts.find((x) => x.id === b.dataset.id); acct.color = b.dataset.c; draw(); R.renderSide(); R.paintMail && R.paintMail(true);
    try { if (!R.demo) await q(sb.from('mail_accounts').update({ color: b.dataset.c }).eq('id', acct.id)); } catch (e) { fail(e, 'Couldn’t save the color'); }
    return;
  }
  if (a === 'remove') {
    const acct = S.accounts.find((x) => x.id === b.dataset.id);
    return confirmDialog({ title: `Remove ${acct.email}?`, text: `Letter signs out of this ${provName(acct)} account and deletes its copy of the mail. Your mail in ${provName(acct)} is not touched. You can add it again later.`, ok: 'Remove', run: async () => {
      try { await R.mailApi('remove_account', { account_id: acct.id }); toast(`${acct.email} removed`); await R.reloadAccounts(); draw(); R.refreshList && R.refreshList(); } catch (e) { fail(e, 'Couldn’t remove the account'); }
    } });
  }
}
function click(e) {
  const t = e.target.closest('[data-tog]');
  if (t && t.dataset.tog.startsWith('rule:')) { const id = t.dataset.tog.slice(5); const r = (LOAD.rules.v || []).find((x) => x.id === id); r.enabled = r.enabled === false; t.classList.toggle('on', r.enabled); R.D.saveRule({ id, enabled: r.enabled, name: r.name, match: r.match, actions: r.actions }).then(() => toast(r.enabled ? 'Rule on' : 'Rule paused')).catch((x) => fail(x, 'Couldn’t save')); return; }
  if (t && t.dataset.tog.startsWith('scope:')) {
    const [, cid, k] = t.dataset.tog.split(':'); const g = (LOAD.grants.v || []).find((x) => x.client_id === cid); const on = !scopeOn(g, k);
    if (k !== 'can_send' || !on) return setScope(g, k, on);
    const n = (R.aiFor(g.client_name) || {}).name || g.client_name || 'this assistant';
    return confirmDialog({ title: `Let ${n} send mail as you?`, text: `This lets the AI send mail as you. ${n} will be able to send from any of your connected accounts without asking you first, and sent mail can’t be taken back. An email could also try to trick it into sending something. Every send is listed under Activity, and you can switch this off at any time.`, ok: 'Allow sending', run: () => setScope(g, k, true) });
  }
  if (t) { const k = t.dataset.tog; DRAFT.cfg[k] = !(DRAFT.cfg[k] ?? (k === 'categories')); if (k === 'categories') DRAFT.cfg[k] = !(t.classList.contains('on')); t.classList.toggle('on', DRAFT.cfg[k]); t.setAttribute('aria-checked', DRAFT.cfg[k]); return syncBar(); }
  const sg = e.target.closest('[data-seg]'); if (sg) {
    const k = sg.dataset.seg, v = sg.dataset.v;
    $$(`[data-seg="${k}"]`, SET.wrap).forEach((x) => { const on = x === sg; x.classList.toggle('on', on); x.setAttribute('aria-checked', on); });
    if (k === 'spamSensitivity') { S.cfg = { ...S.cfg, spamSensitivity: v }; DRAFT.cfg.spamSensitivity = v; R.saveLocal(); draw(); R.saveSettingsRow({ ...S.cfg }).then(() => R.mailApi('retriage')).then(() => { toast('Warnings updated', { icon: 'check' }); R.refreshList && R.refreshList(); }).catch((x) => fail(x, 'Couldn’t apply that')); return; }
    if (k === 'theme' || k === 'accent') { R.pickLook({ [k]: v }); R.saveSettingsRow({ ...S.cfg }).catch(() => {}); return; }
    DRAFT.cfg[k] = k === 'undoSend' ? Number(v) : v;
    const pv = SET.wrap.querySelector(`[data-preview="${k}"]`);
    if (pv && k === 'readerWidth') pv.dataset.w = v;
    else if (pv) pv.classList.toggle(k === 'rows' ? 'one' : 'off', v === (k === 'rows' ? 'one' : 'off'));
    if (['rows', 'textSize', 'readerWidth', 'unreadCount'].includes(k)) preview();
    return syncBar();
  }
  const b = e.target.closest('[data-s]'); if (!b) return;
  return act(b.dataset.s, b);
}
R.openSettings = (sec, onClose) => {
  if (R.dropPops) R.dropPops();
  // Opens where you left it, unless something asked for a particular section.
  if (!sec) { try { sec = localStorage.getItem('letter.setsec'); } catch (e) {} if (!SECTIONS.some((x) => x[0] === sec)) sec = 'general'; }
  Object.keys(LOAD).forEach((k) => delete LOAD[k]);
  R.menu.close();
  if (SET) return goSection(sec, true);
  DRAFT = { cfg: { ...S.cfg }, name: S.me.name };
  const wrap = document.createElement('div');
  wrap.innerHTML = `<div class="scrim"></div><div class="settings" role="dialog" aria-modal="true" aria-label="Settings"><nav class="settings-rail"></nav><div class="settings-pane"></div><button class="icon-btn settings-close" aria-label="Close settings" title="Close">${ic('x')}</button></div>`;
  wrap.style.cssText = `position:relative;z-index:${100 + R.layers.length}`;
  $('#layer').appendChild(wrap);
  const entry = { el: wrap, settings: true };
  const shut = () => { wrap.classList.add('closing'); wrap.style.pointerEvents = 'none'; setTimeout(() => wrap.remove(), 170); const i = R.layers.indexOf(entry); if (i > -1) R.layers.splice(i, 1); SET = null; DRAFT = null; preview(); onClose && onClose(); };
  const close = () => {
    if (!dirty()) return shut();
    openDialog({ title: 'Discard unsaved changes?', body: '<p>You changed settings without saving them.</p>',
      foot: '<button class="btn ghost" data-cancel>Keep editing</button><button class="btn" data-discard>Discard</button><button class="btn primary" data-save>Save changes</button>',
      onMount: (d, c) => { d.querySelector('[data-discard]').onclick = () => { c(); shut(); toast('Changes discarded'); }; d.querySelector('[data-save]').onclick = async () => { c(); if (await save()) shut(); }; } });
  };
  entry.close = close; R.layers.push(entry);
  wrap.querySelector('.scrim').onclick = close; wrap.querySelector('.settings-close').onclick = close;
  SET = { wrap, sec, close };
  R.closeSettings = close;
  wrap.querySelector('.settings-rail').onclick = (e) => { const b = e.target.closest('[data-sec]'); if (b) goSection(b.dataset.sec, true); };
  const pane = wrap.querySelector('.settings-pane');
  pane.addEventListener('click', click);
  pane.addEventListener('input', (e) => {
    if (e.target.matches('[data-accent-custom]')) {
      const v = e.target.value.toUpperCase(), sw = e.target.closest('.swatch');
      R.pickLook({ accent: v === '#4C8DFF' ? '' : v });
      $$('.accent-sw .swatch', pane).forEach((x) => x.classList.toggle('on', x === sw));
      sw.style.setProperty('--sw', v); sw.style.setProperty('--sw-check', JNLook.onAccent(v)); pane.querySelector('.acc-t .sw-name').textContent = 'Using custom ' + v;
      return;
    }
    if (e.target.dataset.cfg === 'name') { DRAFT.name = e.target.value; syncBar(); }
    if (e.target.id === 'blk-in' || e.target.id === 'alw-in') pane.querySelector(e.target.id === 'blk-in' ? '[data-s="block-add"]' : '[data-s="allow-add"]').disabled = !/^(@[^\s@]+\.[^\s@]+|[^\s@]+@[^\s@]+\.[^\s@]+)$/.test(e.target.value.trim());
    if (e.target.dataset.sig) saveSignature(e.target);
    const al = e.target.dataset.acctAlias;
    if (al) {
      const acct = S.accounts.find((x) => x.id === al), list = e.target.value.toLowerCase().split(/[\s,;]+/).filter((x) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(x)).slice(0, 10);
      acct.server = { ...(acct.server || {}), aliases: list };
      clearTimeout(aliasT); aliasT = setTimeout(() => { if (!R.demo) R.api('imap_aliases', { account_id: al, aliases: list }).catch((x) => fail(x, 'Couldn’t save the aliases')); }, 900);
    }
    const id = e.target.dataset.acctLabel;
    if (id) {
      const acct = S.accounts.find((x) => x.id === id); acct.label = e.target.value.trim() || null; R.renderSide();
      clearTimeout(labelT); labelT = setTimeout(() => { if (!R.demo) q(sb.from('mail_accounts').update({ label: acct.label }).eq('id', id)).catch((x) => fail(x, 'Couldn’t save the name')); }, 500);
    }
  });
  // Scrolling, touching or typing in the page hands the rail back to the scroll position.
  ['wheel', 'touchstart', 'pointerdown', 'keydown'].forEach((t) => pane.addEventListener(t, () => { if (SET) SET.pinned = null; }, { passive: true }));
  let tick = 0;
  pane.addEventListener('scroll', () => { if (!tick) tick = requestAnimationFrame(() => { tick = 0; spy(); }); }, { passive: true });
  addEventListener('resize', () => { if (SET && SET.wrap === wrap) sizeLast(pane); });
  draw(); R.renderSide(); goSection(sec);
  wrap.querySelector('.settings').setAttribute('tabindex', '-1'); wrap.querySelector('.settings').focus({ preventScroll: true });
};
R.settingsOpen = () => !!SET;
R.addRoute(/^settings$/, 'settings', (c) => {
  R.renderRoute('', c);
  R.openSettings(null, () => { if (R.route.name === 'settings') R.go('', { replace: true }); });
});
})();

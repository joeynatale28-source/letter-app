/* Letter — Settings (Shelf/Daylight's modal: left rail, grouped cards, Save pill) and connecting mail accounts. */
(() => {
'use strict';
const R = window.R;
const { $, $$, esc, ic, S, sb, q, toast, fail, openDialog, confirmDialog, errMsg } = R;
const BASE = window.LETTER_BASE || '/';
const COLORS = ['#4C8DFF', '#E5534B', '#4DBDB3', '#E0AE57', '#A58BEF', '#E57FA6', '#7CB86A', '#5FB7E5', '#8C8C8C'];
const provName = (p) => (p === 'gmail' ? 'Gmail' : 'Outlook');

// ---------- Connecting an account ----------
// Exactly what happens, said before it happens. Letter never connects anything in the background.
const STEPS = {
  gmail: ['Google opens and asks which Google account to use.', 'Google shows “Google hasn’t verified this app”. Click Advanced, then “Go to Letter (unsafe)”. This shows once per account, because Letter is your own private app.', 'Allow both Gmail permissions: “View and modify but not delete your email” and “Send email on your behalf”. Letter needs both; if one is unticked, nothing is saved.', 'Letter copies the last 60 days of mail, then checks for changes every 2 minutes. Nothing is sent and nothing is deleted.'],
  outlook: ['Microsoft opens and asks which account to use: a personal Outlook.com/Hotmail account, or a work or school account.', 'Allow Letter to read and write your mail, send mail as you, and keep access (offline access).', 'A school or work account may say an administrator must approve Letter. If so, Letter tells you and saves nothing.', 'Letter copies the last 60 days of mail, then checks for changes every 2 minutes. Nothing is sent and nothing is deleted.'],
};
async function config() { if (S.config) return S.config; try { S.config = await R.mailApi('config'); } catch (e) { S.config = null; } return S.config; }
R.connectAccount = async (provider, reconnectId) => {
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
R.addAccountDialog = () => openDialog({ title: 'Add an account', cls: 'pick-dlg',
  body: `<div class="pick-prov"><button class="prov" data-p="gmail"><span class="prov-ic g">${ic('mail')}</span><span><b>Gmail</b><small>Personal Gmail or Google Workspace</small></span>${ic('chevR', 'sm')}</button>
    <button class="prov" data-p="outlook"><span class="prov-ic o">${ic('mail')}</span><span><b>Outlook</b><small>Outlook.com, Hotmail, Live, work or school</small></span>${ic('chevR', 'sm')}</button></div>`,
  onMount: (d, close) => { $$('[data-p]', d).forEach((b) => { b.onclick = () => { close(); setTimeout(() => R.connectAccount(b.dataset.p), 180); }; }); } });

// ---------- Settings ----------
let DRAFT = null, SET = null;
const SECTIONS = [['general', 'General', 'user'], ['accounts', 'Accounts', 'mail'], ['appearance', 'Appearance', 'sun'], ['reading', 'Reading', 'inbox'], ['shortcuts', 'Shortcuts', 'keyboard'], ['connections', 'Connections (MCP)', 'plug'], ['about', 'About & data', 'info']];
const KEYS = ['theme', 'rows', 'markRead', 'readingPane', 'shortcuts'];
const cfgEq = (a, b) => KEYS.every((k) => String(a[k]) === String(b[k]));
const dirty = () => !!DRAFT && (!cfgEq(DRAFT.cfg, S.cfg) || DRAFT.name.trim() !== S.me.name);
function saveBar() {
  const d = dirty(), noName = !!DRAFT && !DRAFT.name.trim();
  return `<div class="set-bar pill${d ? ' dirty in' : ''}${noName ? ' bad' : ''}" ${d ? '' : 'hidden'} role="region" aria-label="Unsaved changes"><span class="sb-note">${noName ? 'Enter a display name to save' : 'Unsaved changes'}</span><button class="btn sm ghost" data-s="discard">Discard</button><button class="btn sm primary" data-s="save" ${noName ? 'disabled' : ''}>Save changes</button></div>`;
}
function syncBar() { if (!SET) return; const b = SET.wrap.querySelector('.set-bar'); if (b) b.outerHTML = saveBar(); }
function discard() { DRAFT = { cfg: { ...S.cfg }, name: S.me.name }; draw(); toast('Changes discarded'); }
async function save() {
  if (!DRAFT) return false;
  const name = DRAFT.name.trim().slice(0, 60); if (!name) { toast('Display name can’t be empty'); return false; }
  const btn = SET && SET.wrap.querySelector('[data-s="save"]'); if (btn) { btn.disabled = true; btn.textContent = 'Saving…'; }
  try {
    if (!cfgEq(DRAFT.cfg, S.cfg)) await R.saveSettingsRow(DRAFT.cfg);
    if (name !== S.me.name && !R.demo) { const r = await sb.auth.updateUser({ data: { full_name: name } }); if (r.error) throw r.error; S.meta = (r.data && r.data.user && r.data.user.user_metadata) || { ...S.meta, full_name: name }; R.applyProfile(); }
  } catch (e) { fail(e, 'Couldn’t save settings'); syncBar(); return false; }
  const paneChanged = DRAFT.cfg.readingPane !== S.cfg.readingPane || DRAFT.cfg.rows !== S.cfg.rows;
  S.cfg = { ...DRAFT.cfg }; R.saveLocal(); R.applyTheme(); applyDensity();
  DRAFT = { cfg: { ...S.cfg }, name: S.me.name };
  R.renderSide(); if (SET) draw(); if (paneChanged && R.paintMail) R.paintMail();
  toast('Settings saved'); return true;
}
function applyDensity() { document.body.classList.toggle('one', S.cfg.rows === 'one'); document.body.classList.remove('comfy', 'compact'); }
R.applyDensity = applyDensity;

function acctCard(a) {
  const bad = a.status !== 'active' || R.isStale(a);
  return `<div class="set-group acct-card" data-acct="${a.id}">
    <div class="set-row acct-head"><span class="prov-ic sm ${a.provider === 'gmail' ? 'g' : 'o'}">${ic('mail', 'sm')}</span><div class="k"><b>${esc(a.email)}</b><span>${provName(a.provider)}${a.account_kind === 'work' ? ' · work or school' : a.account_kind === 'workspace' ? ' · Google Workspace' : ''} · <span class="${bad ? 'bad-txt' : ''}">${esc(R.syncLine(a))}</span></span></div>
      ${a.status === 'reauth' ? `<button class="btn sm primary" data-s="reconnect" data-id="${a.id}">Sign in again</button>` : `<button class="btn sm" data-s="sync" data-id="${a.id}">${ic('refresh', 'sm')}Sync now</button>`}</div>
    ${bad ? `<div class="set-row acct-problem"><span class="mb-ic">${ic('warn', 'sm')}</span><div class="k"><span>${esc(R.acctProblem(a))}${a.last_error && a.status !== 'reauth' ? ' · ' + esc(a.last_error) : ''}</span></div></div>` : ''}
    <div class="set-row"><div class="k"><b>Name in Letter</b><span>Shown in the sidebar instead of the address</span></div><input class="inp inline" data-acct-label="${a.id}" value="${esc(a.label || '')}" placeholder="${esc(a.email.split('@')[0])}" maxlength="40" aria-label="Name in Letter"></div>
    <div class="set-row"><div class="k"><b>Color</b><span>The dot on this account’s mail</span></div><div class="swatches">${COLORS.map((c) => `<button class="sw ${a.color.toUpperCase() === c ? 'on' : ''}" style="--c:${c}" data-s="color" data-id="${a.id}" data-c="${c}" aria-label="Color ${c}"></button>`).join('')}</div></div>
    <div class="set-row"><div class="k"><b>Remove from Letter</b><span>Signs Letter out of this account and deletes Letter’s copy of its mail. Nothing changes in ${provName(a.provider)}.</span></div><button class="btn sm danger" data-s="remove" data-id="${a.id}">Remove</button></div>
  </div>`;
}
const SEC = {
  general: () => `<h2>General</h2><p class="lede">Your profile. One account for Letter, Daylight, Shelf and Recall.</p>
    <div class="set-group"><div class="identity">${R.meAv('s56')}<div class="k"><b>${esc(S.me.name)}</b><span>${esc(S.me.email)}</span></div>
      <div class="pic-acts"><button class="btn sm" data-s="avatar">${S.me.avatarUrl ? 'Change photo' : 'Upload photo'}</button>${S.me.avatarUrl ? '<button class="btn sm ghost" data-s="avatar-remove">Remove</button>' : ''}</div></div>
      <div class="set-row"><div class="k"><b>Display name</b><span>Changes show up in Letter, Daylight, Shelf and Recall</span></div><input class="inp inline" data-cfg="name" value="${esc(DRAFT.name)}" maxlength="60" aria-label="Display name"></div></div>
    <div class="set-group"><div class="set-group-title">Session</div>
      <div class="set-row"><div class="k"><b>Sign out</b><span>Signs you out of Letter on this device</span></div><button class="btn sm" data-s="signout">${ic('signout', 'sm')}Log out</button></div></div>`,
  accounts: () => `<h2>Accounts</h2><p class="lede">Gmail and Outlook accounts in your unified inbox. Sign-ins are kept encrypted on Letter’s server, never in this browser.</p>
    ${S.accounts.map(acctCard).join('')}
    <div class="set-group"><div class="set-group-title">Add an account</div>
      <div class="set-row"><span class="prov-ic sm g">${ic('mail', 'sm')}</span><div class="k"><b>Gmail</b><span>Personal Gmail or Google Workspace</span></div><button class="btn sm" data-s="add" data-p="gmail">${ic('plus', 'sm')}Add Gmail</button></div>
      <div class="set-row"><span class="prov-ic sm o">${ic('mail', 'sm')}</span><div class="k"><b>Outlook</b><span>Outlook.com, Hotmail, Live, work or school</span></div><button class="btn sm" data-s="add" data-p="outlook">${ic('plus', 'sm')}Add Outlook</button></div></div>`,
  appearance: () => `<h2>Appearance</h2><p class="lede">How Letter looks. Theme changes apply right away.</p>
    <div class="set-group"><div class="set-group-title">Theme</div>
      <div class="theme-cards three" role="radiogroup" aria-label="Theme">${[['system', 'System'], ['light', 'Light'], ['dark', 'Dark']].map(([v, l]) => `<button class="theme-card ${S.cfg.theme === v ? 'on' : ''}" data-seg="theme" data-v="${v}" role="radio" aria-checked="${S.cfg.theme === v}"><div class="tc-preview tc-${v}"><div class="tc-side"><i class="tc-line a"></i><i class="tc-line"></i><i class="tc-line"></i></div><div class="tc-main"><i class="tc-row"></i><i class="tc-row"></i><i class="tc-row"></i><i class="tc-row"></i></div></div><div class="tc-label">${l}</div></button>`).join('')}</div>
      <div class="set-row"><div class="k"><b>Conversation rows</b><span>Two lines: sender and time, then subject and preview. One line: denser, everything on one row.</span></div>${R.seg('rows', DRAFT.cfg.rows, [['two', 'Two lines'], ['one', 'One line']])}</div></div>`,
  reading: () => `<h2>Reading</h2><p class="lede">How conversations open.</p>
    <div class="set-group"><div class="set-group-title">Reading</div>
      <div class="set-row"><div class="k"><b>Reading pane</b><span>Right shows the list and the conversation side by side</span></div>${R.seg('readingPane', DRAFT.cfg.readingPane || 'right', [['right', 'Right'], ['off', 'Full page']])}</div>
      <div class="set-row"><div class="k"><b>Mark as read</b><span>When a conversation counts as read</span></div>${R.seg('markRead', DRAFT.cfg.markRead, [['open', 'When opened'], ['manual', 'Only when I say']])}</div></div>`,
  shortcuts: () => `<h2>Shortcuts</h2><p class="lede">Gmail-style keys for moving through mail.</p>
    <div class="set-group"><div class="set-row"><div class="k"><b>Keyboard shortcuts</b><span>Press ? anywhere in Letter to see them</span></div>${R.tog('shortcuts', DRAFT.cfg.shortcuts)}</div></div>
    <div class="set-group">${R.SHORTCUTS.map(([k, l]) => `<div class="set-row kbd-row"><div class="k"><span>${esc(l)}</span></div><span class="kbd-keys">${k.split(' ').map((x) => /^(\/|or|then)$/.test(x) ? `<i>${esc(x)}</i>` : `<kbd>${esc(x)}</kbd>`).join('')}</span></div>`).join('')}</div>`,
  connections: () => `<h2>Connections (MCP)</h2><p class="lede">Muse can read, triage, label, archive and draft through Letter’s MCP server, after you approve it with the same Allow access popup as Daylight. Sending is never available to an assistant.</p>
    <div class="set-group"><div class="set-row"><span class="ai-tile other sm" aria-hidden="true">${ic('plug', 'sm')}</span><div class="k"><b>Letter MCP server</b><span>${R.MCP_READY ? 'Add it as a custom connector.' : 'Arrives in phase 4.'}</span></div>${R.MCP_READY ? `<button class="btn sm" data-s="copy-mcp">${ic('copy', 'sm')}Copy address</button>` : ''}</div></div>`,
  about: () => `<h2>About & data</h2><p class="lede">What Letter does and where your things are kept.</p>
    <div class="set-group"><div class="set-group-title">Letter</div>
      <div class="set-row"><div class="k"><b>Your mail</b><span>Letter keeps a copy of the last 60 days in your account’s database (row-level security: only you). Gmail and Outlook stay the source of truth.</span></div></div>
      <div class="set-row"><div class="k"><b>Sign-ins</b><span>Google and Microsoft tokens are encrypted (AES-256) on Letter’s server and never reach the browser.</span></div></div>
      <div class="set-row"><div class="k"><b>Staying up to date</b><span>Letter checks every account every 2 minutes and shows a warning if an account falls behind.</span></div></div>
      <div class="set-row"><div class="k"><b>Shelf and Daylight</b><span>Attachments from Shelf and invites to Daylight arrive in phase 3.</span></div><a class="btn sm" href="https://drive.joeynatale.com/" target="_blank" rel="noopener">${ic('ext', 'sm')}Open Shelf</a></div>
      <div class="set-row"><div class="k"><b>Privacy</b><span>How Letter uses Google and Microsoft data</span></div><a class="btn sm" href="privacy/" target="_blank" rel="noopener">${ic('ext', 'sm')}Privacy policy</a></div></div>`,
};
function draw() {
  if (!SET) return;
  const { wrap, sec } = SET;
  wrap.querySelector('.settings-rail').innerHTML = `<div class="sr-title">Settings</div>` + SECTIONS.map(([k, l, i]) => `<button class="nav ${k === sec ? 'sel' : ''}" data-sec="${k}" title="${l}">${ic(i)}<span class="lbl">${l}</span></button>`).join('');
  const pane = wrap.querySelector('.settings-pane');
  const same = pane.dataset.sec === sec, keep = same ? pane.scrollTop : 0;
  pane.dataset.sec = sec;
  pane.innerHTML = `<div class="pane-inner${same ? '' : ' enter'}">${SEC[sec]()}</div>${saveBar()}`;
  pane.scrollTop = keep;
}
R.redrawSettings = () => { if (SET) draw(); };
let labelT = 0;
async function act(a, b) {
  if (a === 'save') return save();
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
    return confirmDialog({ title: `Remove ${acct.email}?`, text: `Letter signs out of this ${provName(acct.provider)} account and deletes its copy of the mail. Your mail in ${provName(acct.provider)} is not touched. You can add it again later.`, ok: 'Remove', run: async () => {
      try { await R.mailApi('remove_account', { account_id: acct.id }); toast(`${acct.email} removed`); await R.reloadAccounts(); draw(); R.refreshList && R.refreshList(); } catch (e) { fail(e, 'Couldn’t remove the account'); }
    } });
  }
}
function click(e) {
  const t = e.target.closest('[data-tog]'); if (t) { const k = t.dataset.tog; DRAFT.cfg[k] = !DRAFT.cfg[k]; t.classList.toggle('on', DRAFT.cfg[k]); t.setAttribute('aria-checked', DRAFT.cfg[k]); return syncBar(); }
  const sg = e.target.closest('[data-seg]'); if (sg) {
    const k = sg.dataset.seg, v = sg.dataset.v;
    $$(`[data-seg="${k}"]`, SET.wrap).forEach((x) => { const on = x === sg; x.classList.toggle('on', on); x.setAttribute('aria-checked', on); });
    if (k === 'theme') { S.cfg = { ...S.cfg, theme: v }; DRAFT.cfg.theme = v; R.saveLocal(); R.applyTheme(); R.saveSettingsRow({ ...S.cfg }).catch(() => {}); if (R.paintMail) R.paintMail(); return; }
    DRAFT.cfg[k] = v; return syncBar();
  }
  const b = e.target.closest('[data-s]'); if (!b) return;
  return act(b.dataset.s, b);
}
R.openSettings = (sec = 'general', onClose) => {
  R.menu.close();
  if (SET) { SET.sec = sec; return draw(); }
  DRAFT = { cfg: { ...S.cfg }, name: S.me.name };
  const wrap = document.createElement('div');
  wrap.innerHTML = `<div class="scrim"></div><div class="settings" role="dialog" aria-modal="true" aria-label="Settings"><nav class="settings-rail"></nav><div class="settings-pane"></div><button class="icon-btn settings-close" aria-label="Close settings" title="Close">${ic('x')}</button></div>`;
  wrap.style.cssText = `position:relative;z-index:${100 + R.layers.length}`;
  $('#layer').appendChild(wrap);
  const entry = { el: wrap, settings: true };
  const shut = () => { wrap.classList.add('closing'); wrap.style.pointerEvents = 'none'; setTimeout(() => wrap.remove(), 170); const i = R.layers.indexOf(entry); if (i > -1) R.layers.splice(i, 1); SET = null; DRAFT = null; R.renderSide(); onClose && onClose(); };
  const close = () => {
    if (!dirty()) return shut();
    openDialog({ title: 'Discard unsaved changes?', body: '<p>You changed settings without saving them.</p>',
      foot: '<button class="btn ghost" data-cancel>Keep editing</button><button class="btn" data-discard>Discard</button><button class="btn primary" data-save>Save changes</button>',
      onMount: (d, c) => { d.querySelector('[data-discard]').onclick = () => { c(); shut(); toast('Changes discarded'); }; d.querySelector('[data-save]').onclick = async () => { c(); if (await save()) shut(); }; } });
  };
  entry.close = close; R.layers.push(entry);
  wrap.querySelector('.scrim').onclick = close; wrap.querySelector('.settings-close').onclick = close;
  SET = { wrap, sec, close };
  wrap.querySelector('.settings-rail').onclick = (e) => { const b = e.target.closest('[data-sec]'); if (b) { SET.sec = b.dataset.sec; draw(); } };
  const pane = wrap.querySelector('.settings-pane');
  pane.addEventListener('click', click);
  pane.addEventListener('input', (e) => {
    if (e.target.dataset.cfg === 'name') { DRAFT.name = e.target.value; syncBar(); }
    const id = e.target.dataset.acctLabel;
    if (id) {
      const acct = S.accounts.find((x) => x.id === id); acct.label = e.target.value.trim() || null; R.renderSide();
      clearTimeout(labelT); labelT = setTimeout(() => { if (!R.demo) q(sb.from('mail_accounts').update({ label: acct.label }).eq('id', id)).catch((x) => fail(x, 'Couldn’t save the name')); }, 500);
    }
  });
  draw(); R.renderSide();
  wrap.querySelector('.settings').setAttribute('tabindex', '-1'); wrap.querySelector('.settings').focus({ preventScroll: true });
};
R.settingsOpen = () => !!SET;
R.addRoute(/^settings$/, 'settings', (c) => {
  R.renderRoute('', c);
  R.openSettings('general', () => { if (R.route.name === 'settings') R.go('', { replace: true }); });
});
})();

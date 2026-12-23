/* Letter — compose: a writing-first floating sheet (Superhuman, Apple Mail).
   From / To / Subject only; Cc and Bcc on demand. Contacts autocomplete with name and email. Attach from this device or
   from Shelf. Drafts save to Letter's server as you type (mail_drafts), so they follow you and Muse's drafts show here.
   Send: a short undo window, then the `mail` function sends through Gmail or Outlook. It always ends in Sent or a clear
   error with Retry, never an endless spinner (60 s limit, then Letter checks what happened). Schedule send uses the
   same draft with a send time; the server's 2-minute job sends it. */
(() => {
'use strict';
const R = window.R;
const { $, $$, esc, ic, S, toast, fail, openMenu, openDialog, errMsg } = R;
const LOCAL_KEY = 'letter.draft.v2';
const EMAIL_RE = /^[^\s@<>(),;:"]+@[^\s@<>(),;:"]+\.[^\s@<>(),;:"]{2,}$/;
const MAX_UPLOAD = 18 * 1024 * 1024;
let CS = null;
R.composeOpen = () => !!CS;

// ---------- People for autocomplete: Contacts first, then everyone you've written to or heard from ----------
let PEOPLE = null;
async function people() {
  if (PEOPLE) return PEOPLE;
  const map = new Map();
  const add = (email, name, w) => { const e = String(email || '').toLowerCase().trim(); if (!EMAIL_RE.test(e) || S.accounts.some((a) => a.email.toLowerCase() === e)) return; const p = map.get(e) || { email: e, name: '', w: 0 }; if (name && !p.name) p.name = name; p.w += w; map.set(e, p); };
  try { (S.contacts || []).forEach((c) => add(c.email, c.custom_name || c.name, 5 + (c.messages || 0))); } catch (e) {}
  try { const rows = await R.D.recentPeople(); rows.forEach((m) => { if (m.folder === 'sent') (m.to_addrs || []).forEach((t) => add(t.email, t.name, 3)); else add(m.from_email, m.from_name, 1); }); } catch (e) {}
  PEOPLE = [...map.values()].sort((a, b) => b.w - a.w);
  setTimeout(() => { PEOPLE = null; }, 5 * 60e3);
  return PEOPLE;
}
const parseAddr = (raw) => { const m = String(raw).match(/^\s*"?([^"<]*?)"?\s*<([^>]+)>\s*$/); return m ? { name: m[1].trim(), email: m[2].trim().toLowerCase() } : { name: '', email: String(raw).trim().replace(/^<|>$/g, '').toLowerCase() }; };

// ---------- Building a reply / forward ----------
const quoteHead = (m) => `On ${new Date(m.received_at).toLocaleString([], { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' })}, ${esc(m.from_name || m.from_email)} &lt;${esc(m.from_email)}&gt; wrote:`;
async function seedFrom(mode, m) {
  const acct = S.accounts.find((a) => a.id === m.account_id) || S.accounts[0];
  const me = (acct ? acct.email : '').toLowerCase();
  const fromMe = String(m.from_email).toLowerCase() === me;
  let to = [], cc = [];
  if (mode === 'reply' || mode === 'reply_all') {
    to = fromMe ? (m.to_addrs || []) : ((m.reply_to || []).length ? m.reply_to : [{ name: m.from_name, email: m.from_email }]);
    if (mode === 'reply_all') cc = [...(m.to_addrs || []), ...(m.cc_addrs || [])].filter((x) => x.email && x.email.toLowerCase() !== me && !to.some((t) => t.email.toLowerCase() === x.email.toLowerCase()));
  }
  const base = String(m.subject || '').replace(/^((re|fwd?|aw|sv):\s*)+/i, '');
  const subject = mode === 'forward' ? 'Fwd: ' + base : 'Re: ' + base;
  let orig = '', bAtts = null;
  try { const b = await (R.BODY.get(m.id) || R.mailApi('body', { id: m.id })); bAtts = b.attachments || null; orig = b.html || `<pre style="white-space:pre-wrap;font:inherit">${esc(b.text || '')}</pre>`; } catch (e) { orig = `<p>${esc(m.snippet || '')}</p>`; }
  const quoted = mode === 'forward'
    ? `<div class="q-prev">---------- Forwarded message ---------<br>From: ${esc(m.from_name || '')} &lt;${esc(m.from_email)}&gt;<br>Date: ${esc(new Date(m.received_at).toLocaleString())}<br>Subject: ${esc(m.subject || '')}<br>To: ${esc((m.to_addrs || []).map((x) => x.email).join(', '))}</div><br>${orig}`
    : `<div class="q-prev">${quoteHead(m)}</div><blockquote type="cite">${orig}</blockquote>`;
  const atts = mode === 'forward' ? (bAtts || m.attachments || []).filter((x) => x.id).map((x) => ({ kind: 'message', message_id: m.id, att: x.id, name: x.name, mime: x.mime, size: x.size })) : [];
  return { account_id: acct ? acct.id : '', mode, ref_message_id: m.id, to_addrs: to.map((x) => ({ name: x.name || '', email: String(x.email).toLowerCase() })), cc_addrs: cc.map((x) => ({ name: x.name || '', email: String(x.email).toLowerCase() })), bcc_addrs: [], subject, html: '', quoted, attachments: atts };
}

// ---------- Open ----------
R.compose = async function compose(opts = {}) {
  if (CS && !opts.draft && !opts.msg && !opts.to) { restore(); return; }
  if (CS) { if (!(await closeSheet(true))) return; }
  const accts = S.accounts.filter((a) => a.status === 'active');
  let d;
  if (opts.draft) d = { ...opts.draft, quoted: '' };
  else if (opts.msg) d = await seedFrom(opts.mode || 'reply', opts.msg);
  else { let local = null; try { local = !R.P3 ? JSON.parse(localStorage.getItem(LOCAL_KEY) || 'null') : null; } catch (e) {} d = local || { account_id: (accts.find((a) => a.id === (R.MAIL && R.MAIL.account)) || accts[0] || {}).id || '', mode: 'new', to_addrs: [], cc_addrs: [], bcc_addrs: [], subject: '', html: '', attachments: [] }; }
  if (opts.to) d.to_addrs = [].concat(opts.to).map((x) => typeof x === 'string' ? parseAddr(x) : x);
  if (!accts.some((a) => a.id === d.account_id)) d.account_id = (accts[0] || {}).id || '';
  // A signature from the account, once, on new messages
  const acct0 = accts.find((a) => a.id === d.account_id);
  if (!opts.draft && !d.html && acct0 && acct0.signature_html) d.html = `<p><br></p><div class="sig">${acct0.signature_html}</div>`;
  build(d, opts);
};
function titleOf(d) { return d.subject ? d.subject : d.mode === 'forward' ? 'Forward' : d.mode && d.mode.startsWith('reply') ? 'Reply' : 'New message'; }
function build(d, opts) {
  const el = document.createElement('section'); el.className = 'cs'; el.setAttribute('role', 'dialog'); el.setAttribute('aria-label', 'Compose');
  const scrim = document.createElement('div'); scrim.className = 'cs-scrim'; scrim.hidden = true;
  const more = d.cc_addrs.length || d.bcc_addrs.length;
  el.innerHTML = `<div class="cs-h"><b data-title>${esc(titleOf(d))}</b>
      <button class="icon-btn sm" data-cs="min" data-tip="Minimize" aria-label="Minimize">${ic('minus', 'sm')}</button>
      <button class="icon-btn sm" data-cs="big" data-tip="Expand" aria-label="Expand">${ic('maximize', 'sm')}</button>
      <button class="icon-btn sm" data-cs="close" data-tip="Close  Esc" aria-label="Close">${ic('x', 'sm')}</button></div>
    ${d.source === 'muse' ? `<div class="cs-sched" style="margin-top:2px">${R.aiMark(d.source_name || 'Muse')}Drafted by ${esc(d.source_name || 'Muse')}. Review it, then send it yourself.</div>` : ''}
    <div class="cs-f"><span class="lab">From</span><button type="button" class="cs-from" data-from aria-haspopup="menu"></button></div>
    <div class="cs-f" data-row="to"><label for="cs-to">To</label><div class="cs-rc" data-list="to_addrs"><input id="cs-to" type="text" autocomplete="off" spellcheck="false" aria-label="To"></div>${more ? '' : '<button type="button" class="cs-ccb" data-ccb>Cc Bcc</button>'}</div>
    <div class="cs-f" data-row="cc" ${more ? '' : 'hidden'}><label for="cs-cc">Cc</label><div class="cs-rc" data-list="cc_addrs"><input id="cs-cc" type="text" autocomplete="off" spellcheck="false" aria-label="Cc"></div></div>
    <div class="cs-f" data-row="bcc" ${more ? '' : 'hidden'}><label for="cs-bcc">Bcc</label><div class="cs-rc" data-list="bcc_addrs"><input id="cs-bcc" type="text" autocomplete="off" spellcheck="false" aria-label="Bcc"></div></div>
    <div class="cs-f"><label for="cs-subj">Subject</label><input id="cs-subj" class="subj" type="text" autocomplete="off" value="${esc(d.subject || '')}"></div>
    <div class="cs-body" contenteditable="true" role="textbox" aria-multiline="true" aria-label="Message" data-ph="Write something…"></div>
    ${d.quoted ? '<button type="button" class="cs-quote-t" data-quote title="Show the quoted message">•••</button>' : ''}
    <div class="cs-sched-box"></div><div class="cs-err-box"></div>
    <div class="cs-atts"></div>
    <div class="cs-foot">
      <div class="cs-send"><button type="button" data-send title="Send (⌘Enter)">${ic('send', 'sm')}<span>Send</span></button><button type="button" class="split" data-sched aria-label="Schedule send" title="Schedule send">${ic('chevD', 'xs')}</button></div>
      <button type="button" class="icon-btn sm" data-fmt="bold" data-tip="Bold  ⌘B" aria-label="Bold">${ic('bold', 'sm')}</button>
      <button type="button" class="icon-btn sm" data-fmt="italic" data-tip="Italic  ⌘I" aria-label="Italic">${ic('italic', 'sm')}</button>
      <button type="button" class="icon-btn sm" data-fmt="link" data-tip="Link  ⌘K" aria-label="Link">${ic('link', 'sm')}</button>
      <button type="button" class="icon-btn sm" data-fmt="ulist" data-tip="Bulleted list" aria-label="Bulleted list">${ic('ulist', 'sm')}</button>
      <span class="sep"></span>
      <button type="button" class="icon-btn sm" data-attach data-tip="Attach" aria-label="Attach" aria-haspopup="menu">${ic('clip', 'sm')}</button>
      <span class="sp"></span><span class="cs-saved" aria-live="polite"></span>
      <button type="button" class="icon-btn sm" data-cs="discard" data-tip="Discard draft" aria-label="Discard draft">${ic('trash', 'sm')}</button>
    </div>`;
  document.body.append(scrim, el);
  CS = { el, scrim, d, dirty: false, saving: null, sending: false };
  const body = el.querySelector('.cs-body'); body.innerHTML = d.html || '';
  paintFrom(); ['to_addrs', 'cc_addrs', 'bcc_addrs'].forEach(paintList); paintAtts(); paintSched();
  wire();
  setTimeout(() => { if (!CS) return; const t = d.to_addrs.length ? (d.subject ? body : el.querySelector('#cs-subj')) : el.querySelector('#cs-to'); t.focus(); if (t === body) placeCaretStart(body); }, 40);
  if (opts.big) toggleBig();
  if (opts.error) showErr(opts.error);
}
function placeCaretStart(elm) { try { const r = document.createRange(); r.setStart(elm, 0); r.collapse(true); const s = getSelection(); s.removeAllRanges(); s.addRange(r); } catch (e) {} }
function paintFrom() {
  const a = S.accounts.find((x) => x.id === CS.d.account_id);
  CS.el.querySelector('[data-from]').innerHTML = a ? `${R.accAv(a)}<span>${esc(a.display_name || S.me.name)}</span><span class="em">${esc(a.email)}</span>${ic('chevD', 'xs')}` : '<span class="em">Connect an account to send</span>';
}
function paintList(k) {
  const box = CS.el.querySelector(`[data-list="${k}"]`), inp = box.querySelector('input');
  box.querySelectorAll('.rchip').forEach((c) => c.remove());
  CS.d[k].forEach((v, i) => {
    const c = document.createElement('span'); const ok = EMAIL_RE.test(v.email); c.className = 'rchip' + (ok ? '' : ' bad');
    const nm = R.nameFor(v.email, v.name);
    c.title = v.email; c.innerHTML = `${R.personAv(nm, v.email, 's20')}<span>${esc(nm || v.email)}</span><button type="button" aria-label="Remove ${esc(v.email)}" data-rm="${k}:${i}">${ic('x', 'xs')}</button>`;
    box.insertBefore(c, inp);
  });
}
function paintAtts() {
  const box = CS.el.querySelector('.cs-atts');
  box.innerHTML = (CS.d.attachments || []).map((x, i) => `<span class="cs-att" title="${esc(x.name)}">${ic(x.kind === 'shelf' ? 'drive' : /^image\//.test(x.mime || '') ? 'image' : 'file', 'sm')}<span>${esc(x.name)}</span><small>${esc(R.fmtSize(x.size))}</small><button type="button" data-rmatt="${i}" aria-label="Remove ${esc(x.name)}">${ic('x', 'xs')}</button></span>`).join('');
}
function paintSched() {
  const box = CS.el.querySelector('.cs-sched-box');
  box.innerHTML = CS.d.status === 'scheduled' && CS.d.send_at ? `<div class="cs-sched">${ic('clock', 'xs')}Scheduled for ${esc(new Date(CS.d.send_at).toLocaleString([], { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }))} <button type="button" data-unsched class="link" style="font-weight:600">Cancel</button></div>` : '';
  const u = box.querySelector('[data-unsched]'); if (u) u.onclick = () => { CS.d.status = 'draft'; CS.d.send_at = null; paintSched(); saveNow(); toast('Schedule cancelled. It’s a draft again.'); };
  const lbl = CS.el.querySelector('[data-send] span'); if (lbl) lbl.textContent = CS.d.status === 'scheduled' ? 'Send now' : 'Send';
}
function showErr(msg) {
  const box = CS.el.querySelector('.cs-err-box');
  box.innerHTML = msg ? `<div class="cs-err" role="alert">${ic('warn', 'sm')}<span>${esc(msg)}</span><button type="button" data-retry>Try again</button></div>` : '';
  const r = box.querySelector('[data-retry]'); if (r) r.onclick = () => send();
}
const isEmpty = () => { const d = CS.d; const txt = (CS.el.querySelector('.cs-body').textContent || '').trim(); return !d.to_addrs.length && !d.cc_addrs.length && !d.bcc_addrs.length && !String(d.subject || '').trim() && !txt && !(d.attachments || []).length; };

// ---------- Autosave ----------
let saveT = 0;
function collect() {
  const d = CS.d, el = CS.el;
  d.subject = el.querySelector('#cs-subj').value;
  d.html = el.querySelector('.cs-body').innerHTML;
  ['to', 'cc', 'bcc'].forEach((k) => commitInput(k + '_addrs', el.querySelector('#cs-' + k), true));
  return d;
}
// Send waits for someone to send to.
function syncSend() {
  if (!CS) return;
  const typed = ['to', 'cc', 'bcc'].map((n) => CS.el.querySelector('#cs-' + n).value.trim()).filter(Boolean);
  const all = [...['to_addrs', 'cc_addrs', 'bcc_addrs'].flatMap((k) => (CS.d[k] || []).map((x) => x.email)), ...typed];
  const ok = all.length > 0 && all.every((e) => EMAIL_RE.test(e.replace(/^.*<|>.*$/g, '')));
  const b = CS.el.querySelector('[data-send]'); b.disabled = !ok; b.title = ok ? 'Send (⌘Enter)' : 'Add a valid address in To first';
}
function markDirty() { if (!CS) return; syncSend(); CS.dirty = true; setSaved('Saving…'); clearTimeout(saveT); saveT = setTimeout(saveNow, 900); const t = CS.el.querySelector('[data-title]'); t.textContent = titleOf({ ...CS.d, subject: CS.el.querySelector('#cs-subj').value }); }
function setSaved(t, err) { const s = CS && CS.el.querySelector('.cs-saved'); if (s) { s.textContent = t; s.classList.toggle('err', !!err); } }
async function saveNow() {
  if (!CS) return; clearTimeout(saveT);
  const d = collect();
  if (isEmpty() && !d.id) { setSaved(''); try { localStorage.removeItem(LOCAL_KEY); } catch (e) {} return; }
  if (!R.P3) { try { localStorage.setItem(LOCAL_KEY, JSON.stringify(d)); } catch (e) {} CS.dirty = false; setSaved('Saved on this device'); return; }
  const row = rowOf(d, false);
  const p = (CS.saving = (async () => {
    try { const r = await R.D.saveDraft(row); if (CS && CS.d === d) { d.id = r.id; d.status = r.status; } CS && (CS.dirty = false); setSaved('Saved'); R.loadCounts && R.loadCounts().then(R.renderSide); return r; }
    catch (e) { setSaved('Not saved', true); throw e; }
  })());
  try { return await p; } catch (e) { return null; } finally { if (CS && CS.saving === p) CS.saving = null; }
}
function rowOf(d, withQuote) {
  const html = d.html + (withQuote && d.quoted ? `<br>${d.quoted}` : '');
  const row = { account_id: d.account_id, mode: d.mode || 'new', ref_message_id: d.ref_message_id || null, to_addrs: d.to_addrs, cc_addrs: d.cc_addrs, bcc_addrs: d.bcc_addrs, subject: d.subject || '', html, attachments: d.attachments || [], status: d.status === 'scheduled' ? 'scheduled' : 'draft', send_at: d.status === 'scheduled' ? d.send_at : null };
  if (d.id) row.id = d.id;
  if (d.source) { row.source = d.source; row.source_name = d.source_name || null; }
  return row;
}

// ---------- Recipients ----------
function commitInput(k, inp, quiet) {
  const raw = inp.value; if (!raw.trim()) return false;
  const parts = raw.split(/[,;\n]+|\s+(?=[^\s<]+@)/).map((x) => x.trim()).filter(Boolean).map(parseAddr).filter((x) => x.email);
  if (!parts.length) return false;
  for (const p of parts) if (!CS.d[k].some((x) => x.email === p.email)) CS.d[k].push(p);
  inp.value = ''; paintList(k); if (!quiet) markDirty(); hideAc(); return true;
}
let AC = null;
function hideAc() { if (AC) { AC.el.remove(); AC = null; } }
async function showAc(k, inp) {
  const v = inp.value.trim().toLowerCase(); if (v.length < 1) return hideAc();
  const list = (await people()).filter((p) => (p.email.includes(v) || (p.name || '').toLowerCase().split(/\s+/).some((w) => w.startsWith(v)) || (p.name || '').toLowerCase().startsWith(v)) && !CS.d[k].some((x) => x.email === p.email)).slice(0, 7);
  if (inp.value.trim().toLowerCase() !== v) return;
  if (!list.length) return hideAc();
  if (!AC) { AC = { el: document.createElement('div'), i: 0 }; AC.el.className = 'ac'; AC.el.setAttribute('role', 'listbox'); document.body.appendChild(AC.el); }
  AC.k = k; AC.inp = inp; AC.list = list; AC.i = 0;
  const draw = () => { AC.el.innerHTML = AC.list.map((p, i) => `<button type="button" role="option" class="${i === AC.i ? 'on' : ''}" data-i="${i}">${R.personAv(p.name, p.email, 's28')}<span class="ell"><b>${esc(R.nameFor(p.email, p.name) || p.email)}</b><span class="e">${esc(p.email)}</span></span></button>`).join(''); };
  AC.draw = draw; draw();
  const r = inp.getBoundingClientRect(); AC.el.style.left = Math.min(r.left, innerWidth - 330) + 'px'; AC.el.style.top = (r.bottom + 6) + 'px';
  if (r.bottom + 290 > innerHeight) { AC.el.style.top = 'auto'; AC.el.style.bottom = (innerHeight - r.top + 6) + 'px'; }
  AC.el.onmousedown = (e) => { const b = e.target.closest('[data-i]'); if (!b) return; e.preventDefault(); pickAc(+b.dataset.i); };
}
function pickAc(i) { const p = AC.list[i], k = AC.k, inp = AC.inp; CS.d[k].push({ name: p.name || '', email: p.email }); inp.value = ''; paintList(k); hideAc(); markDirty(); inp.focus(); }

// ---------- Wiring ----------
function wire() {
  const el = CS.el, d = CS.d, body = el.querySelector('.cs-body');
  el.querySelector('[data-from]').onclick = (e) => {
    const accts = S.accounts.filter((a) => a.status === 'active');
    openMenu(e.currentTarget, [{ head: 'Send from' }, ...accts.map((a) => ({ label: a.display_name || S.me.name, sub: a.email, acc: { color: a.color, initial: R.accInitial(a) }, check: a.id === CS.d.account_id, run: () => { CS.d.account_id = a.id; paintFrom(); markDirty(); } }))], { left: true });
  };
  ['to', 'cc', 'bcc'].forEach((n) => {
    const k = n + '_addrs', inp = el.querySelector('#cs-' + n);
    inp.oninput = () => { syncSend(); showAc(k, inp); };
    inp.onkeydown = (e) => {
      if (AC && AC.inp === inp) {
        if (e.key === 'ArrowDown') { e.preventDefault(); AC.i = (AC.i + 1) % AC.list.length; return AC.draw(); }
        if (e.key === 'ArrowUp') { e.preventDefault(); AC.i = (AC.i - 1 + AC.list.length) % AC.list.length; return AC.draw(); }
        if (e.key === 'Enter' || e.key === 'Tab') { e.preventDefault(); return pickAc(AC.i); }
        if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); return hideAc(); }
      }
      if (e.key === 'Enter' || e.key === ',' || e.key === ';' || (e.key === 'Tab' && inp.value.trim())) { if (inp.value.trim()) { e.preventDefault(); commitInput(k, inp); } }
      else if (e.key === 'Backspace' && !inp.value && CS.d[k].length) { CS.d[k].pop(); paintList(k); markDirty(); }
    };
    inp.onblur = () => setTimeout(() => { if (CS && document.activeElement !== inp) { commitInput(k, inp); if (AC && AC.inp === inp) hideAc(); } }, 120);
    inp.onpaste = () => setTimeout(() => commitInput(k, inp), 0);
    el.querySelector(`[data-list="${k}"]`).onclick = (e) => { const rm = e.target.closest('[data-rm]'); if (rm) { const [kk, i] = rm.dataset.rm.split(':'); CS.d[kk].splice(+i, 1); paintList(kk); markDirty(); } else inp.focus(); };
  });
  const ccb = el.querySelector('[data-ccb]'); if (ccb) ccb.onclick = () => { el.querySelectorAll('[data-row="cc"], [data-row="bcc"]').forEach((r) => r.hidden = false); ccb.remove(); el.querySelector('#cs-cc').focus(); };
  el.querySelector('#cs-subj').oninput = markDirty; body.oninput = markDirty;
  const q = el.querySelector('[data-quote]'); if (q) q.onclick = () => { body.insertAdjacentHTML('beforeend', '<br>' + d.quoted); d.quoted = ''; q.remove(); markDirty(); };
  const cmd = { bold: 'bold', italic: 'italic', ulist: 'insertUnorderedList' };
  el.querySelectorAll('[data-fmt]').forEach((b) => b.onmousedown = (e) => { e.preventDefault(); body.focus(); const k = b.dataset.fmt; if (cmd[k]) document.execCommand(cmd[k]); else if (k === 'link') linkDialog(); markDirty(); });
  el.querySelector('[data-attach]').onclick = (e) => openMenu(e.currentTarget, [{ label: 'From this device…', icon: 'upload', run: attachUpload }, { label: 'From Shelf…', icon: 'drive', run: () => R.X.shelfPicker((files) => { files.forEach((f) => { if (!CS.d.attachments.some((x) => x.kind === 'shelf' && x.id === f.id)) CS.d.attachments.push({ kind: 'shelf', id: f.id, name: f.name, mime: f.mime, size: f.size }); }); paintAtts(); markDirty(); }) }]);
  el.querySelector('.cs-atts').onclick = (e) => { const b = e.target.closest('[data-rmatt]'); if (b) { CS.d.attachments.splice(+b.dataset.rmatt, 1); paintAtts(); markDirty(); } };
  el.querySelector('[data-send]').onclick = () => send();
  syncSend();
  el.querySelector('[data-sched]').onclick = (e) => schedMenu(e.currentTarget);
  el.querySelector('[data-cs="min"]').onclick = (e) => { e.stopPropagation(); toggleMin(); };
  el.querySelector('[data-cs="big"]').onclick = (e) => { e.stopPropagation(); toggleBig(); };
  el.querySelector('[data-cs="close"]').onclick = (e) => { e.stopPropagation(); closeSheet(); };
  el.querySelector('[data-cs="discard"]').onclick = discard;
  el.querySelector('.cs-h').onclick = () => { if (el.classList.contains('min')) toggleMin(); };
  CS.scrim.onclick = toggleBig;
  el.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !AC && !R.menu.el) { e.preventDefault(); e.stopPropagation(); closeSheet(); }
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); send(); }
    if (e.key.toLowerCase() === 'k' && (e.metaKey || e.ctrlKey) && document.activeElement === body) { e.preventDefault(); linkDialog(); }
  });
  // Drop files to attach
  el.addEventListener('dragover', (e) => { if ([...(e.dataTransfer.types || [])].includes('Files')) e.preventDefault(); });
  el.addEventListener('drop', (e) => { if (e.dataTransfer.files.length) { e.preventDefault(); addFiles([...e.dataTransfer.files]); } });
}
function linkDialog() {
  const sel = getSelection(); const range = sel.rangeCount ? sel.getRangeAt(0).cloneRange() : null;
  openDialog({ title: 'Add a link', body: `<div class="field"><label for="ln-u">Address</label><input class="inp" id="ln-u" placeholder="https://" autocomplete="off"></div>`, foot: '<button class="btn ghost" data-cancel>Cancel</button><button class="btn primary" data-ok>Add link</button>',
    onMount: (dl, close) => { const inp = dl.querySelector('#ln-u'); const go = () => { let u = inp.value.trim(); if (!u) return; if (!/^(https?:|mailto:)/i.test(u)) u = 'https://' + u; close(); const body = CS.el.querySelector('.cs-body'); body.focus(); if (range) { sel.removeAllRanges(); sel.addRange(range); } if (range && !range.collapsed) document.execCommand('createLink', false, u); else document.execCommand('insertHTML', false, `<a href="${esc(u)}">${esc(u)}</a>`); markDirty(); }; dl.querySelector('[data-ok]').onclick = go; inp.onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); go(); } }; } });
}
async function attachUpload() { const files = await R.pickFile('', true); addFiles(files); }
function addFiles(files) {
  for (const f of files) {
    const total = (CS.d.attachments || []).reduce((n, x) => n + (x.size || 0), 0) + f.size;
    if (total > MAX_UPLOAD) { toast(`“${f.name}” would make this message too big to send. Attach it from Shelf instead, or send it separately.`, { err: true }); continue; }
    const rd = new FileReader();
    rd.onload = () => { if (!CS) return; CS.d.attachments.push({ kind: 'upload', name: f.name, mime: f.type || 'application/octet-stream', size: f.size, data: String(rd.result).split(',')[1] || '' }); paintAtts(); markDirty(); };
    rd.readAsDataURL(f);
  }
}
function toggleMin() { const el = CS.el; const on = el.classList.toggle('min'); if (on) { el.classList.remove('big'); CS.scrim.hidden = true; } else el.querySelector('.cs-body').focus(); }
function toggleBig() { const el = CS.el; const big = el.classList.toggle('big'); el.classList.remove('min'); CS.scrim.hidden = !big; const b = el.querySelector('[data-cs="big"]'); b.dataset.tip = big ? 'Shrink' : 'Expand'; b.innerHTML = ic(big ? 'minimize2' : 'maximize', 'sm'); }
function restore() { if (!CS) return; CS.el.classList.remove('min'); CS.el.querySelector('.cs-body').focus(); }
async function closeSheet(silent) {
  if (!CS) return true;
  hideAc();
  if (CS.dirty) await saveNow();
  const kept = !isEmpty();
  CS.el.remove(); CS.scrim.remove(); CS = null;
  if (kept && !silent) toast(R.P3 ? 'Saved to Drafts' : 'Draft kept on this device', R.P3 ? { undoLabel: 'Open', undo: () => R.showMail({ folder: 'drafts', account: null, label: null, q: '' }) } : {});
  if (R.MAIL && R.MAIL.folder === 'drafts') R.fetchList();
  return true;
}
R.closeCompose = closeSheet;
async function discard() {
  const d = CS.d; const snap = { ...collect() };
  CS.el.remove(); CS.scrim.remove(); CS = null; hideAc();
  try { localStorage.removeItem(LOCAL_KEY); } catch (e) {}
  let deleted = false;
  if (d.id && R.P3) { try { await R.D.deleteDraft(d.id); deleted = true; } catch (e) {} }
  R.loadCounts && R.loadCounts().then(R.renderSide);
  if (R.MAIL && R.MAIL.folder === 'drafts') R.fetchList();
  toast('Draft discarded', () => { delete snap.id; build({ ...snap }, {}); if (deleted || !R.P3) markDirty(); });
}

// ---------- Schedule ----------
function schedMenu(at) {
  const d = (days, h) => { const x = new Date(); x.setDate(x.getDate() + days); x.setHours(h, 0, 0, 0); return x; };
  const mon = (() => { const x = d(1, 8); while (x.getDay() !== 1) x.setDate(x.getDate() + 1); return x; })();
  const later = new Date(Date.now() + 3 * 3600e3); later.setMinutes(0, 0, 0);
  const fmt = (t) => t.toLocaleString([], { weekday: 'short', hour: 'numeric', minute: t.getMinutes() ? '2-digit' : undefined });
  const opt = (label, t) => ({ label, sub: fmt(t), icon: 'clock', run: () => schedule(t) });
  if (!R.P3) return openMenu(at, [{ head: 'Schedule send' }, { label: 'Needs the server update', icon: 'info', disabled: true }]);
  openMenu(at, [{ head: 'Schedule send' }, opt('Later today', later), opt('Tomorrow morning', d(1, 8)), opt('Tomorrow afternoon', d(1, 13)), opt('Monday morning', mon), { sep: 1 }, { label: 'Pick a date and time…', icon: 'cal', run: pickSched }]);
}
function pickSched() {
  const x = new Date(Date.now() + 864e5); x.setHours(8, 0, 0, 0);
  const v = new Date(x.getTime() - x.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
  openDialog({ title: 'Schedule send', body: `<div class="field"><label for="sc-at">Send at</label><input class="inp" type="datetime-local" id="sc-at" value="${v}"></div><p class="dlg-note">Letter’s server sends it within two minutes of this time, even if Letter is closed.</p>`, foot: '<button class="btn ghost" data-cancel>Cancel</button><button class="btn primary" data-ok>Schedule</button>',
    onMount: (dl, close) => { dl.querySelector('[data-ok]').onclick = () => { const t = new Date(dl.querySelector('#sc-at').value); if (isNaN(t) || t < new Date(Date.now() + 60e3)) return toast('Pick a time at least a minute from now', { err: true }); close(); schedule(t); }; } });
}
async function schedule(t) {
  if (!validate()) return;
  CS.d.status = 'scheduled'; CS.d.send_at = t.toISOString();
  const r = await saveNow();
  if (!r) { CS.d.status = 'draft'; return showErr('Letter couldn’t save the schedule. Check your connection and try again.'); }
  const id = r.id, when = t.toLocaleString([], { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
  CS.el.remove(); CS.scrim.remove(); CS = null;
  R.loadCounts && R.loadCounts().then(R.renderSide);
  toast(`Scheduled for ${when}`, { icon: 'clock', undo: async () => { try { await R.D.saveDraft({ id, status: 'draft', send_at: null }); toast('Schedule cancelled. It’s in Drafts.'); } catch (e) { fail(e, 'Couldn’t cancel the schedule'); } } });
}

// ---------- Send ----------
function validate() {
  collect();
  const d = CS.d, all = [...d.to_addrs, ...d.cc_addrs, ...d.bcc_addrs];
  const acct = S.accounts.find((a) => a.id === d.account_id);
  if (!acct) { showErr('Choose which account to send from.'); return false; }
  if (acct.status === 'reauth') { showErr(`${acct.email} needs you to sign in again before it can send.`); return false; }
  if (!all.length) { showErr('Add at least one recipient.'); CS.el.querySelector('#cs-to').focus(); return false; }
  const bad = all.filter((x) => !EMAIL_RE.test(x.email));
  if (bad.length) { showErr(`Check ${bad.map((x) => x.email).join(', ')}. ${bad.length > 1 ? 'They don’t look' : 'It doesn’t look'} like an email address.`); return false; }
  showErr(''); return true;
}
async function send() {
  if (!CS || CS.sending) return;
  if (!validate()) return;
  if (!R.P3) return showErr('Sending turns on with Letter’s server update. Your draft is saved on this device.');
  const d = CS.d;
  if (!String(d.subject || '').trim() && !(await new Promise((res) => openDialog({ title: 'Send without a subject?', body: '<p>This message has no subject.</p>', foot: '<button class="btn ghost" data-cancel>Add a subject</button><button class="btn primary" data-ok>Send anyway</button>', onClose: () => res(false), onMount: (dl, close) => { dl.querySelector('[data-ok]').onclick = () => { res(true); close(); }; dl.querySelector('[data-cancel]').onclick = () => { res(false); close(); setTimeout(() => CS && CS.el.querySelector('#cs-subj').focus(), 60); }; } })))) return;
  CS.sending = true;
  const sb = CS.el.querySelector('.cs-send'); sb.classList.add('busy');
  d.status = 'draft'; d.send_at = null;
  // Save with the quoted message included, so the server sends exactly what you wrote
  if (d.quoted) { d.html = CS.el.querySelector('.cs-body').innerHTML + '<br>' + d.quoted; d.quoted = ''; }
  let row;
  try { if (CS.saving) await CS.saving; row = await R.D.saveDraft(rowOf(collect(), false)); d.id = row.id; }
  catch (e) { CS.sending = false; sb.classList.remove('busy'); return showErr('Letter couldn’t save the message before sending: ' + errMsg(e)); }
  const snap = { ...d };
  CS.el.remove(); CS.scrim.remove(); CS = null; hideAc();
  try { localStorage.removeItem(LOCAL_KEY); } catch (e) {}
  // Undo send: a few seconds to change your mind, then it goes.
  const wait = Math.max(0, Math.min(30, Number(S.cfg.undoSend ?? 5)));
  let cancelled = false;
  if (wait) {
    await new Promise((res) => { const t = toast('Sending…', { icon: 'send', ms: wait * 1000, undo: () => { cancelled = true; res(); } }); setTimeout(res, wait * 1000); });
    if (cancelled) { build(snap, {}); toast('Sending cancelled. Your message is back.'); return; }
  }
  deliver(snap);
}
async function deliver(snap) {
  const pending = toast('Sending…', { icon: 'send', ms: 65000 });
  const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), 60000);
  try {
    await Promise.race([R.mailApi('send', { draft_id: snap.id }), new Promise((_, rej) => ctl.signal.addEventListener('abort', () => rej(Object.assign(new Error('timeout'), { code: 'timeout' }))))]);
    clearTimeout(t); pending.close();
    const acct = S.accounts.find((a) => a.id === snap.account_id);
    toast(`Sent${acct && S.accounts.length > 1 ? ' from ' + acct.email : ''}`, { icon: 'check', undoLabel: 'View', undo: () => R.showMail({ folder: 'sent', account: null, label: null, q: '' }) });
    R.loadCounts && R.loadCounts().then(R.renderSide);
    setTimeout(() => R.fetchList && R.route.name === 'mail' && R.fetchList(), 2500);
  } catch (e) {
    clearTimeout(t); pending.close();
    // A slow provider: look at the draft before calling it a failure, so a message is never sent twice or reported wrongly
    if (e.code === 'timeout' || e.code === 'already_sending') {
      for (let i = 0; i < 8; i++) {
        await R.sleep(4000);
        try { const r = await R.q(R.sb.from('mail_drafts').select('status,error').eq('id', snap.id).maybeSingle()); if (r && r.status === 'sent') { toast('Sent', { icon: 'check' }); R.loadCounts && R.loadCounts().then(R.renderSide); return; } if (r && r.status === 'failed') { e = Object.assign(new Error(r.error || 'Sending failed'), { code: 'failed' }); break; } if (!r) { toast('Sent', { icon: 'check' }); return; } } catch (x) {}
      }
    }
    const msg = e.code === 'timeout' ? 'Gmail or Outlook didn’t answer in time. Your message is safe in Drafts.' : errMsg(e);
    toast('Not sent. ' + msg, { err: true, ms: 9000, undoLabel: 'Open', undo: () => R.compose({ draft: { ...snap, status: 'draft' }, error: msg }) });
    R.compose({ draft: { ...snap, status: 'draft' }, error: msg });
  }
}
// Drafts folder: Letter's drafts open back in compose
R.openDraft = (d) => R.compose({ draft: d });
})();

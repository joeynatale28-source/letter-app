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
// Every address that is this account: its own, its aliases, and for iCloud the same name at icloud.com, me.com and mac.com.
// The server picks the sending address the same way (functions/mail/send.ts).
const APPLE = ['icloud.com', 'me.com', 'mac.com'];
R.ownAddresses = (a) => {
  if (!a) return [];
  const email = a.email.toLowerCase(), [name, dom] = email.split('@');
  return [...new Set([email, ...((a.server || {}).aliases || []), ...(APPLE.includes(dom) ? APPLE.map((d) => name + '@' + d) : [])])];
};
R.fromNotes = new Map();   // message id -> the line compose shows under From
R.noteFrom = (m, a) => {
  if (!a || R.provKey(a) !== 'icloud' || m.folder === 'sent') return;
  const to = [...(m.to_addrs || []), ...(m.cc_addrs || [])].map((x) => String(x.email || '').toLowerCase()), own = R.ownAddresses(a);
  if (to.includes(a.email.toLowerCase())) return;
  const alias = to.find((x) => own.includes(x));
  if (alias) R.fromNotes.set(m.id, `Sends from ${alias}, the address this was sent to.`);
  else if (to.length) R.fromNotes.set(m.id, `This wasn’t sent to ${a.email}. If it came through Hide My Email, a reply from Letter shows your real address. To keep it hidden, reply in Apple’s Mail.`);
};
R.composeRef = () => (CS && CS.d.ref_message_id) || null;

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
  const own = R.ownAddresses(acct), fromMe = own.includes(String(m.from_email).toLowerCase());
  R.noteFrom(m, acct);
  let to = [], cc = [];
  if (mode === 'reply' || mode === 'reply_all') {
    to = fromMe ? (m.to_addrs || []) : ((m.reply_to || []).length ? m.reply_to : [{ name: m.from_name, email: m.from_email }]);
    if (mode === 'reply_all') cc = [...(m.to_addrs || []), ...(m.cc_addrs || [])].filter((x) => x.email && !own.includes(x.email.toLowerCase()) && !to.some((t) => t.email.toLowerCase() === x.email.toLowerCase()));
  }
  const base = String(m.subject || '').replace(/^((re|fwd?|aw|sv):\s*)+/i, '');
  const subject = mode === 'forward' ? 'Fwd: ' + base : 'Re: ' + base;
  let orig = '', bAtts = null;
  try { const b = await (R.BODY.get(m.id) || R.mailApi('body', { id: m.id })); bAtts = b.attachments || null; orig = R.cleanBody(b) || `<pre style="white-space:pre-wrap;font:inherit">${esc(b.text || '')}</pre>`; } catch (e) { orig = `<p>${esc(m.snippet || '')}</p>`; }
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
  const accts = S.accounts.filter((a) => a.status === 'active' && R.canSend(a));
  let d;
  if (opts.draft) d = { ...opts.draft, quoted: '' };
  else if (opts.msg) d = await seedFrom(opts.mode || 'reply', opts.msg);
  else { let local = null; try { local = !R.P3 ? JSON.parse(localStorage.getItem(LOCAL_KEY) || 'null') : null; } catch (e) {} d = local || { account_id: (accts.find((a) => a.id === (R.MAIL && R.MAIL.account)) || accts[0] || {}).id || '', mode: 'new', to_addrs: [], cc_addrs: [], bcc_addrs: [], subject: '', html: '', attachments: [] }; }
  if (opts.to) d.to_addrs = [].concat(opts.to).map((x) => typeof x === 'string' ? parseAddr(x) : x);
  if (!accts.some((a) => a.id === d.account_id)) d.account_id = (accts[0] || {}).id || '';
  // The account's signature, once, on anything you start: new messages, replies and forwards.
  const acct0 = accts.find((a) => a.id === d.account_id);
  if (!opts.draft && !d.html && signatureOf(acct0)) d.html = `<p><br></p>${signatureOf(acct0)}`;
  build(d, opts);
  if (opts.msg && !opts.draft) CS.prefill = prefillOf();
};
function signatureOf(a) { // A signature is written in the message's own size: a heading-sized name in it is brought down.
  const s = a && a.signature_html ? R.rich.clean(a.signature_html).replace(/<(\/?)h[1-6]\b/gi, '<$1div').replace(/font-size\s*:[^;"']+;?/gi, '').replace(/(<font\b[^>]*?)\ssize\s*=\s*("[^"]*"|'[^']*'|\w+)/gi, '$1') : ''; return s ? `<div class="sig">${s}</div>` : ''; }
// Sending from another account swaps in that account's signature.
function swapSignature() {
  const body = CS.el.querySelector('.cs-body'), next = signatureOf(S.accounts.find((a) => a.id === CS.d.account_id));
  const old = body.querySelector(':scope > .sig');
  const quote = body.querySelector(':scope > .q-prev');
  if (old) old.outerHTML = next; else if (next) { const html = (body.textContent.trim() ? '' : '<p><br></p>') + next; if (quote) quote.insertAdjacentHTML('beforebegin', html); else body.insertAdjacentHTML('beforeend', html); }
}
const tool = (attrs, tip, inner, cls = '') => `<button type="button" class="icon-btn sm ${cls}" ${attrs} data-tip="${tip}" data-tip-up aria-label="${tip.split('  ')[0]}">${inner}</button>`;
const FMT_KEY = 'letter.compose.fmt';
const fmtOpen = () => { try { return localStorage.getItem(FMT_KEY) === '1'; } catch (e) { return false; } };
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
    <div class="cs-rt" ${fmtOpen() ? '' : 'hidden'}>${R.rich.composeBar()}</div>
    <div class="cs-foot">
      <div class="cs-send" data-tip-up><button type="button" data-send>${ic('send', 'sm')}<span>Send</span></button><button type="button" class="split" data-sched aria-label="Schedule send" data-tip="Schedule send" data-tip-up>${ic('chevD', 'xs')}</button></div>
      ${tool('data-rtt', `Formatting`, '<b>Aa</b>', `rt-toggle" aria-pressed="${fmtOpen()}`)}
      ${tool('data-attach aria-haspopup="menu"', 'Attach a file', ic('clip', 'sm'))}
      ${tool('data-link', `Insert link  ${R.rich.MOD}K`, ic('link', 'sm'), 'cs-x2')}
      ${tool('data-emoji', 'Emoji', ic('smile', 'sm'), 'cs-x2')}
      ${tool('data-img', 'Insert picture', ic('image', 'sm'), 'cs-x2')}
      ${tool('data-sig aria-haspopup="menu"', 'Signature', ic('pen', 'sm'), 'cs-x2')}
      ${R.aiCompose ? R.aiCompose() : ''}
      ${tool('data-more aria-haspopup="menu"', 'More options', ic('more', 'sm'))}
      <span class="sp"></span><span class="cs-saved" aria-live="polite"></span>
      ${tool('data-cs="discard"', 'Discard draft', ic('trash', 'sm'))}
    </div>`;
  document.body.append(scrim, el);
  CS = { el, scrim, d, dirty: false, saving: null, sending: false };
  const body = el.querySelector('.cs-body'); body.innerHTML = d.html || ''; R.rich.plain(body);
  paintFrom(); ['to_addrs', 'cc_addrs', 'bcc_addrs'].forEach(paintList); paintAtts(); paintSched();
  wire();
  setTimeout(() => { if (!CS) return; const t = d.to_addrs.length ? (d.subject ? body : el.querySelector('#cs-subj')) : el.querySelector('#cs-to'); t.focus(); if (t === body) placeCaretStart(body); }, 40);
  if (opts.big) toggleBig();
  if (opts.error) showErr(opts.error);
}
function placeCaretStart(elm) { try { const r = document.createRange(); r.setStart(elm, 0); r.collapse(true); const s = getSelection(); s.removeAllRanges(); s.addRange(r); } catch (e) {} }
function paintFrom() {
  const a = S.accounts.find((x) => x.id === CS.d.account_id);
  CS.el.querySelector('[data-from]').innerHTML = a ? `<span class="cs-prov" aria-hidden="true">${R.provLogo(a)}</span><span>${esc(R.accFull(a))}</span>${ic('chevD', 'xs')}` : '<span class="em">Connect an account to send</span>';
  // Say which address a reply leaves from when it isn't the account's own.
  const text = a && R.fromNotes.get(CS.d.ref_message_id), row = CS.el.querySelector('[data-from]').closest('.cs-f');
  let note = CS.el.querySelector('.cs-via');
  if (!text) return note && note.remove();
  if (!note) { note = document.createElement('div'); note.className = 'cs-sched cs-via'; row.after(note); }
  note.textContent = text;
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
  box.innerHTML = (CS.d.attachments || []).map((x, i) => `<span class="cs-att" title="${esc(x.name)}">${ic(x.kind === 'shelf' ? 'shelf' : /^image\//.test(x.mime || '') ? 'image' : 'file', 'sm')}<span>${esc(x.name)}</span><small>${esc(R.fmtSize(x.size))}</small><button type="button" data-rmatt="${i}" aria-label="Remove ${esc(x.name)}">${ic('x', 'xs')}</button></span>`).join('');
}
function paintSched() {
  const box = CS.el.querySelector('.cs-sched-box');
  box.innerHTML = CS.d.status === 'scheduled' && CS.d.send_at ? `<div class="cs-sched">${ic('clock', 'xs')}Scheduled for ${esc(R.dayTime(CS.d.send_at))} <button type="button" data-unsched class="link" style="font-weight:600">Cancel</button></div>` : '';
  const u = box.querySelector('[data-unsched]'); if (u) u.onclick = () => { CS.d.status = 'draft'; CS.d.send_at = null; paintSched(); saveNow(); toast('Schedule cancelled. It’s a draft again.'); };
  const lbl = CS.el.querySelector('[data-send] span'); if (lbl) lbl.textContent = CS.d.status === 'scheduled' ? 'Send now' : 'Send';
}
function showErr(msg) {
  const box = CS.el.querySelector('.cs-err-box');
  box.innerHTML = msg ? `<div class="cs-err" role="alert">${ic('warn', 'sm')}<span>${esc(msg)}</span><button type="button" data-retry>Try again</button></div>` : '';
  const r = box.querySelector('[data-retry]'); if (r) r.onclick = () => send();
}
const isEmpty = () => { const d = CS.d; const own = CS.el.querySelector('.cs-body').cloneNode(true); own.querySelectorAll('.sig').forEach((x) => x.remove()); const txt = (own.textContent || '').trim(); return !d.to_addrs.length && !d.cc_addrs.length && !d.bcc_addrs.length && !String(d.subject || '').trim() && !txt && !(d.attachments || []).length; };

// Nothing of yours in it yet: no words, and the addresses and files are as the reply or forward started.
const prefillOf = () => { const d = collect(); return JSON.stringify([d.to_addrs, d.cc_addrs, d.bcc_addrs, d.subject, (d.attachments || []).length]); };
const untouched = () => { if (isEmpty()) return true; if (!CS.prefill) return false; const own = CS.el.querySelector('.cs-body').cloneNode(true); own.querySelectorAll('.sig, blockquote[type], .q-prev, .quoted, .gmail_quote').forEach((x) => x.remove()); return !(own.textContent || '').trim() && prefillOf() === CS.prefill; };

// ---------- Autosave ----------
let saveT = 0;
function collect() {
  const d = CS.d, el = CS.el;
  d.subject = el.querySelector('#cs-subj').value;
  d.html = R.rich.plainHtml(el.querySelector('.cs-body').innerHTML);
  ['to', 'cc', 'bcc'].forEach((k) => commitInput(k + '_addrs', el.querySelector('#cs-' + k), true));
  return d;
}
// Send waits for someone to send to and something to say, and says which is missing.
function blocker() {
  const typed = ['to', 'cc', 'bcc'].map((n) => CS.el.querySelector('#cs-' + n).value.trim()).filter(Boolean);
  const all = [...['to_addrs', 'cc_addrs', 'bcc_addrs'].flatMap((k) => (CS.d[k] || []).map((x) => x.email)), ...typed];
  if (!all.length) return 'Add a recipient first';
  if (!all.every((e) => EMAIL_RE.test(e.replace(/^.*<|>.*$/g, '')))) return 'Check the recipient’s address';
  const own = CS.el.querySelector('.cs-body').cloneNode(true); own.querySelectorAll('.sig, .q-prev, blockquote[type]').forEach((x) => x.remove());
  const said = (own.textContent || '').trim() || own.querySelector('img') || (CS.d.attachments || []).length || CS.d.mode === 'forward' || ((!CS.d.mode || CS.d.mode === 'new') && CS.el.querySelector('#cs-subj').value.trim());
  return said ? '' : 'Write a message first';
}
function syncSend() {
  if (!CS) return;
  const why = blocker();
  CS.el.querySelector('[data-send]').disabled = !!why;
  CS.el.querySelector('.cs-send').dataset.tip = why || `${CS.d.status === 'scheduled' ? 'Send now' : 'Send'}  ${R.rich.MOD}Enter`;
}
function markDirty() { if (!CS) return; syncSend(); CS.dirty = true; setSaved('Saving…'); clearTimeout(saveT); saveT = setTimeout(saveNow, 900); const t = CS.el.querySelector('[data-title]'); t.textContent = titleOf({ ...CS.d, subject: CS.el.querySelector('#cs-subj').value }); }
function setSaved(t, err) { const s = CS && CS.el.querySelector('.cs-saved'); if (s) { s.textContent = t; s.classList.toggle('err', !!err); } }
// One save at a time, and the draft has its id before the first one leaves: two saves can never make two drafts.
function saveNow() {
  if (!CS) return Promise.resolve(null); clearTimeout(saveT);
  const cs = CS, d = collect();
  if (isEmpty() && !d.id) { setSaved(''); try { localStorage.removeItem(LOCAL_KEY); } catch (e) {} return Promise.resolve(null); }
  if (!R.P3) { try { localStorage.setItem(LOCAL_KEY, JSON.stringify(d)); } catch (e) {} cs.dirty = false; setSaved('Saved on this device'); return Promise.resolve(null); }
  if (!d.id) d.id = crypto.randomUUID();
  const row = rowOf(d, false);
  return (cs.saving = (cs.saving || Promise.resolve()).then(async () => {
    try { const r = await R.D.saveDraft(row); d.status = r.status; cs.dirty = false; if (CS === cs) setSaved('Saved'); if (!cs.counted && R.loadCounts) { cs.counted = true; R.loadCounts().then(R.renderSide); } return r; }
    catch (e) { if (CS === cs) setSaved('Not saved', true); return null; }
  }));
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
// Anything floating over the message or the page: a menu, the font, colour and emoji panels, address suggestions.
function dropPops() { hideAc(); R.menu.close(); if (R.rich) R.rich.closePop(); }
R.dropPops = dropPops;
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
    const accts = S.accounts.filter((a) => a.status === 'active' && R.canSend(a));
    openMenu(e.currentTarget, [{ head: 'Send from' }, ...accts.map((a) => ({ label: R.accFull(a), prov: a, check: a.id === CS.d.account_id, run: () => { CS.d.account_id = a.id; paintFrom(); swapSignature(); markDirty(); } }))], { left: true, cls: 'acct-names' });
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
  const rt = el.querySelector('.cs-rt'), rtt = el.querySelector('[data-rtt]');
  rtt.onmousedown = (e) => e.preventDefault();   // what you selected stays selected
  rtt.onclick = () => { rt.hidden = !rt.hidden; rtt.setAttribute('aria-pressed', !rt.hidden); try { localStorage.setItem(FMT_KEY, rt.hidden ? '0' : '1'); } catch (e) {} };
  R.rich.wire(rt, body, markDirty);
  // These keep your place in the message while they open.
  const keep = (sel, run) => { const b = el.querySelector(sel); b.onmousedown = (e) => e.preventDefault(); b.onclick = (e) => { e.stopPropagation(); run(b); }; };
  const insert = { link: () => R.rich.link(body, markDirty), emoji: (at) => R.rich.emoji(at, body, markDirty), img: () => R.rich.picture(body, markDirty), sig: (at) => sigMenu(at) };
  Object.keys(insert).forEach((k) => keep(`[data-${k}]`, insert[k]));
  keep('[data-more]', (at) => {
    // On a narrow screen the buttons that gave way are listed here.
    const gone = [['link', 'Insert link', 'link'], ['emoji', 'Emoji', 'smile'], ['img', 'Insert picture', 'image'], ['sig', 'Signature', 'pen']].filter(([k]) => !el.querySelector(`[data-${k}]`).offsetParent);
    openMenu(at, [...gone.map(([k, label, icon]) => ({ label, icon, run: () => setTimeout(() => insert[k](at), 0) })), gone.length ? { sep: 1 } : null,
      R.templateMenu ? { label: 'Templates…', icon: 'file', run: () => setTimeout(() => R.templateMenu(at), 0) } : null,
      { label: 'Check spelling', check: body.spellcheck, run: () => { body.spellcheck = !body.spellcheck; body.blur(); body.focus(); } }], { up: true });
  });
  el.querySelector('[data-attach]').onclick = (e) => openMenu(e.currentTarget, [{ label: 'From this device…', icon: 'upload', run: attachUpload }, { label: 'From Shelf…', icon: 'shelf', run: () => R.X.shelfPicker((files) => { files.forEach((f) => { if (!CS.d.attachments.some((x) => x.kind === 'shelf' && x.id === f.id)) CS.d.attachments.push({ kind: 'shelf', id: f.id, name: f.name, mime: f.mime, size: f.size }); }); paintAtts(); markDirty(); }) }], { up: true });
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
    if (e.key.toLowerCase() === 'k' && (e.metaKey || e.ctrlKey) && document.activeElement === body) { e.preventDefault(); R.rich.link(body, markDirty); }
    if ((e.metaKey || e.ctrlKey) && !e.altKey && document.activeElement === body) {
      const k = e.shiftKey ? { Digit7: 'insertOrderedList', Digit8: 'insertUnorderedList', Digit9: 'quote', KeyX: 'strikeThrough' }[e.code] : { BracketLeft: 'outdent', BracketRight: 'indent', Backslash: 'clear' }[e.code];
      if (k) { e.preventDefault(); e.stopPropagation(); R.rich.press(rt, body, k, markDirty); }
    }
  });
  // Drop files to attach
  el.addEventListener('dragover', (e) => { if ([...(e.dataTransfer.types || [])].includes('Files')) e.preventDefault(); });
  el.addEventListener('drop', (e) => { if (e.dataTransfer.files.length) { e.preventDefault(); addFiles([...e.dataTransfer.files]); } });
}
function sigMenu(at) {
  const body = CS.el.querySelector('.cs-body'), mine = body.querySelector(':scope > .sig');
  const list = S.accounts.filter((a) => a.status === 'active' && signatureOf(a));
  const holderOf = (html) => { const t = document.createElement('div'); t.innerHTML = html; return t.textContent.trim(); };
  const put = (a) => {
    const old = body.querySelector(':scope > .sig'), next = a ? signatureOf(a) : '', quote = body.querySelector(':scope > .q-prev');
    if (old) old.outerHTML = next; else if (next) { if (quote) quote.insertAdjacentHTML('beforebegin', next); else body.insertAdjacentHTML('beforeend', next); }
    R.rich.loadFaces(body); markDirty();
  };
  openMenu(at, [{ head: 'Signature' },
    ...list.map((a) => ({ label: R.accFull(a), prov: a, check: !!mine && mine.textContent.trim() === holderOf(signatureOf(a)), run: () => put(a) })),
    { label: 'No signature', check: !mine, run: () => put(null) }, { sep: 1 },
    { label: list.length ? 'Edit signatures' : 'Create a signature', icon: 'pen', run: () => { const min = CS && CS.el.querySelector('[data-cs="min"]'); if (min && !CS.el.classList.contains('min')) min.click(); R.openSettings('accounts'); } }], { up: true, cls: 'acct-names' });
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
function toggleMin() { dropPops(); const el = CS.el; const on = el.classList.toggle('min'); if (on) { el.classList.remove('big'); CS.scrim.hidden = true; } else el.querySelector('.cs-body').focus(); }
function toggleBig() { dropPops(); const el = CS.el; const big = el.classList.toggle('big'); el.classList.remove('min'); CS.scrim.hidden = !big; const b = el.querySelector('[data-cs="big"]'); b.dataset.tip = big ? 'Shrink' : 'Expand'; b.innerHTML = ic(big ? 'minimize2' : 'maximize', 'sm'); }
function restore() { if (!CS) return; CS.el.classList.remove('min'); CS.el.querySelector('.cs-body').focus(); }
async function closeSheet(silent) {
  if (!CS) return true;
  const cs = CS;
  hideAc();
  // A draft you emptied out is removed, not kept as a blank one.
  const empty = isEmpty();
  if (empty && cs.d.id && R.P3) { clearTimeout(saveT); await cs.saving; try { await R.D.deleteDraft(cs.d.id); } catch (e) {} R.loadCounts && R.loadCounts().then(R.renderSide); }
  else if (cs.dirty) await saveNow(); else await cs.saving;
  if (CS !== cs) return true;
  CS.el.remove(); CS.scrim.remove(); CS = null; dropPops();
  if (!empty && !silent) toast(R.P3 ? 'Saved to Drafts' : 'Draft kept on this device', R.P3 ? { undoLabel: 'Open', undo: () => R.showMail({ folder: 'drafts', account: null, label: null, q: '' }) } : {});
  if (R.MAIL && R.MAIL.folder === 'drafts') R.fetchList();
  return true;
}
R.closeCompose = closeSheet;
// The list moved this draft somewhere else: close it without saving it back.
R.dropCompose = (id) => { if (!CS || CS.d.id !== id) return; clearTimeout(saveT); CS.el.remove(); CS.scrim.remove(); CS = null; dropPops(); };
// No "are you sure": what you wrote goes to Trash, a draft with nothing of yours in it is simply deleted, and Undo brings either back.
function discard() { reallyDiscard(); }
async function reallyDiscard(quiet) {
  if (!CS) return;
  clearTimeout(saveT);
  const cs = CS, d = cs.d, snap = { ...collect() };
  const mine = quiet !== true && !untouched();
  cs.el.remove(); cs.scrim.remove(); CS = null; dropPops();
  try { localStorage.removeItem(LOCAL_KEY); } catch (e) {}
  if (R.P3) {
    await cs.saving;   // a save still on its way must not bring it back afterwards
    try {
      if (mine) { d.id = snap.id = d.id || crypto.randomUUID(); await R.D.saveDraft({ ...rowOf(snap, false), status: 'trashed', send_at: null }); }
      else if (d.id) await R.D.deleteDraft(d.id);
    } catch (e) { fail(e, 'Couldn’t delete the draft'); build({ ...snap }, {}); return; }
  }
  R.loadCounts && R.loadCounts().then(R.renderSide);
  if (R.MAIL && ['drafts', 'trash'].includes(R.MAIL.folder)) R.fetchList();
  if (quiet === true) return;
  toast(mine && R.P3 ? 'Draft moved to Trash' : 'Draft discarded', () => { build({ ...snap, status: 'draft', send_at: null }, {}); markDirty(); });
}

// ---------- Schedule ----------
function schedMenu(at) {
  if (!R.P3) return openMenu(at, [{ head: 'Schedule send' }, { label: 'Needs the server update', icon: 'info', disabled: true }]);
  const opt = ([label, t]) => ({ label, sub: R.dayTime(t), icon: 'clock', run: () => schedule(t) });
  openMenu(at, [{ head: 'Schedule send' }, ...R.laterTimes().map(opt), { sep: 1 }, { label: 'Pick a date and time…', icon: 'cal', run: pickSched }]);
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
  const id = r.id, when = R.dayTime(t);
  CS.el.remove(); CS.scrim.remove(); CS = null; dropPops();
  R.loadCounts && R.loadCounts().then(R.renderSide);
  toast(`Scheduled for ${when}`, { icon: 'clock', undo: async () => { try { await R.D.saveDraft({ id, status: 'draft', send_at: null }); toast('Schedule cancelled. It’s in Drafts.'); } catch (e) { fail(e, 'Couldn’t cancel the schedule'); } } });
}

// ---------- Send ----------
function validate() {
  collect();
  const d = CS.d, all = [...d.to_addrs, ...d.cc_addrs, ...d.bcc_addrs];
  const acct = S.accounts.find((a) => a.id === d.account_id);
  if (!acct) { showErr('Choose which account to send from.'); return false; }
  if (!R.canSend(acct)) { showErr((acct.server || {}).send_note || `${acct.email} can’t send from Letter. Choose another account.`); return false; }
  if (acct.status === 'reauth') { showErr(`${acct.email} needs you to sign in again before it can send.`); return false; }
  if (!all.length) { showErr('Add at least one recipient.'); CS.el.querySelector('#cs-to').focus(); return false; }
  const bad = all.filter((x) => !EMAIL_RE.test(x.email));
  if (bad.length) { showErr(`Check ${bad.map((x) => x.email).join(', ')}. ${bad.length > 1 ? 'They don’t look' : 'It doesn’t look'} like an email address.`); return false; }
  const why = blocker(); if (why) { showErr(why + '.'); return false; }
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
  if (d.quoted) { d.html = R.rich.plainHtml(CS.el.querySelector('.cs-body').innerHTML) + '<br>' + d.quoted; d.quoted = ''; }
  let row;
  try { if (CS.saving) await CS.saving; row = await R.D.saveDraft(rowOf(collect(), false)); d.id = row.id; }
  catch (e) { CS.sending = false; sb.classList.remove('busy'); return showErr('Letter couldn’t save the message before sending: ' + errMsg(e)); }
  const snap = { ...d };
  CS.el.remove(); CS.scrim.remove(); CS = null; dropPops();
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
    toast(`Sent${acct && S.accounts.length > 1 ? ' from ' + acct.email : ''}`, { icon: 'check', undoLabel: 'View', undo: () => R.showMail({ folder: 'sent', account: acct && R.MAIL.account === acct.id ? acct.id : null, label: null, q: '' }) });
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
    const msg = e.code === 'timeout' ? 'Your mail service didn’t answer in time. Your message is safe in Drafts.' : errMsg(e);
    toast('Not sent. ' + msg, { err: true, ms: 9000, undoLabel: 'Open', undo: () => R.compose({ draft: { ...snap, status: 'draft' }, error: msg }) });
    R.compose({ draft: { ...snap, status: 'draft' }, error: msg });
  }
}
// Drafts folder: Letter's drafts open back in compose
R.openDraft = (d) => R.compose({ draft: d });
})();

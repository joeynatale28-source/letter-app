/* Letter — the extras: printing, export, folders, templates, saved searches, new-mail notices, the away reply,
   and the AI buttons. Anything with a data-x attribute is handled here. */
(() => {
'use strict';
const R = window.R;
const { $, $$, esc, ic, S, toast, fail, sb, q, openMenu, openDialog, confirmDialog, errMsg } = R;
const uid = () => Math.random().toString(36).slice(2, 10);
const acct = (id) => S.accounts.find((a) => a.id === id) || null;
const day = (iso) => new Date(iso).toLocaleString([], { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' });
const toggle = (x, on, label, data = '') => `<button class="tog ${on ? 'on' : ''}" role="switch" aria-checked="${!!on}" aria-label="${esc(label)}" data-x="${x}" ${data}></button>`;
const redraw = () => { if (R.redrawSettings) R.redrawSettings(); if (R.MAIL && R.MAIL.label && R.route.name === 'mail' && R.paintMail) R.paintMail(); };
const save = (k, v) => R.setPref(k, v).catch((e) => fail(e, 'Couldn’t save that'));
function download(name, parts, type) {
  const url = URL.createObjectURL(new Blob(parts, { type })), a = document.createElement('a');
  a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 30_000);
}
const form = (title, body, ok, run) => openDialog({ title, body, foot: `<button class="btn ghost" data-cancel>Cancel</button><button class="btn primary" data-ok>${ok}</button>`,
  onMount: (d, close) => {
    const go = async () => { if ((await run(d)) !== false) close(); };
    d.querySelector('[data-ok]').onclick = go;
    d.querySelectorAll('input').forEach((i) => { i.onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); go(); } }; });
    setTimeout(() => { const f = d.querySelector('input, textarea'); if (f) f.focus(); }, 30);
  } });

// ---------- Print: the conversation alone, without the app around it ----------
R.printThread = async () => {
  const o = R.MAIL.open; if (!o || !o.msgs || !o.msgs.length) return;
  const msgs = o.msgs.filter((m) => m.folder !== 'drafts');
  let bodies;
  try { bodies = await Promise.all(msgs.map((m) => R.getBody(m))); }
  catch (e) { return fail(e, 'Couldn’t get the message to print'); }
  const people = (l) => (l || []).map((x) => esc(x.name ? `${x.name} <${x.email}>` : x.email)).join(', ');
  const pictures = !msgs.some((m) => R.blockImages(m));
  const subject = msgs[msgs.length - 1].subject || '(no subject)';
  const doc = `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src ${pictures ? 'https: ' : ''}data:; style-src 'unsafe-inline'"><title>${esc(subject)}</title><style>
    body{font:13px/1.55 -apple-system,"Segoe UI",Arial,sans-serif;color:#111;background:#fff;margin:0;padding:8px} h1{font-size:19px;margin:0 0 12px} .m{border-top:1px solid #bbb;padding:12px 0} .h{font-size:12px;color:#444;margin-bottom:10px} .h b{color:#111} .b{overflow-wrap:anywhere} .b img{max-width:100%;height:auto} .b table{max-width:100%} pre{white-space:pre-wrap;font:inherit;margin:0} .at{margin-top:10px;font-size:12px;color:#333}</style></head><body><h1>${esc(subject)}</h1>
    ${msgs.map((m, i) => { const b = bodies[i] || {}, atts = b.attachments || m.attachments || [];
      return `<div class="m"><div class="h"><div><b>From:</b> ${people([{ name: m.from_name, email: m.from_email }])}</div><div><b>Date:</b> ${esc(day(m.received_at))}</div><div><b>To:</b> ${people(m.to_addrs)}</div>${(m.cc_addrs || []).length ? `<div><b>Cc:</b> ${people(m.cc_addrs)}</div>` : ''}<div><b>Subject:</b> ${esc(m.subject || '(no subject)')}</div></div><div class="b">${b.html ? R.cleanBody(b) : `<pre>${esc(b.text || '')}</pre>`}</div>${atts.length ? `<div class="at"><b>Attachments:</b> ${atts.map((a) => `${esc(a.name)}${a.size ? ` (${esc(R.fmtSize(a.size))})` : ''}`).join(', ')}</div>` : ''}</div>`; }).join('')}</body></html>`;
  $$('iframe.print-frame').forEach((x) => x.remove());
  const f = document.createElement('iframe');
  f.className = 'print-frame'; f.setAttribute('aria-hidden', 'true'); f.setAttribute('sandbox', 'allow-same-origin allow-modals'); f.setAttribute('referrerpolicy', 'no-referrer');
  f.style.cssText = 'position:fixed;left:-10000px;top:0;width:760px;height:900px;border:0';
  f.onload = async () => {
    const d = f.contentDocument; if (!d || !d.querySelector('h1')) return;
    await Promise.race([Promise.all([...d.images].map((im) => (im.complete ? 1 : new Promise((r) => { im.onload = im.onerror = r; })))), R.sleep(4000)]);
    const was = document.activeElement;
    f.contentWindow.focus(); f.contentWindow.print();
    // Give the keyboard back to the app.
    window.focus(); if (was && was.focus) was.focus(); else f.blur();
  };
  f.srcdoc = doc; document.body.appendChild(f);
};
document.addEventListener('keydown', (e) => {
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'p' && R.route.name === 'mail' && R.MAIL.open && R.MAIL.open.msgs && !R.layers.length) { e.preventDefault(); R.printThread(); }
});

// ---------- Export: your mail as mbox, and your settings as JSON ----------
const mboxEntry = (m, raw) => {
  const a = acct(m.account_id) || {};
  const head = `X-Letter-Account: ${a.email || ''}\nX-Letter-Folder: ${m.folder}\n${(m.labels || []).length ? `X-Letter-Labels: ${m.labels.map((id) => (S.labels.find((l) => l.account_id === m.account_id && l.provider_id === id) || {}).name || id).join(', ').replace(/[^\x20-\x7e]/g, '?')}\n` : ''}`;
  const body = atob(raw).replace(/\r\n/g, '\n').replace(/^(>*From )/gm, '>$1');
  const s = `From ${m.from_email || 'MAILER-DAEMON'} ${new Date(m.received_at).toUTCString().replace(',', '')}\n` + head.replace(/[^\x09\x0a\x20-\x7e]/g, '?') + body + (body.endsWith('\n') ? '\n' : '\n\n');
  // The message is bytes, one per character: keep it exactly as it was.
  const out = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i) & 255;
  return out;
};
async function exportMail(accountId) {
  let stop = false, dlg;
  openDialog({ title: 'Exporting your mail', body: '<p id="ex-n" role="status">Making the list…</p><p class="dlg-note">Each message is fetched from your provider as it was sent, with its attachments. Keep this tab open.</p>', foot: '<button class="btn ghost" data-cancel>Cancel</button>', onClose: () => { stop = true; }, onMount: (d, close) => { dlg = { el: d, close }; } });
  try {
    const rows = await R.D.exportList(accountId), parts = []; let done = 0, failed = 0, next = 0;
    const say = () => { const n = dlg.el.querySelector('#ex-n'); if (n) n.textContent = `${done} of ${rows.length} messages${failed ? ` · ${failed} couldn’t be fetched` : ''}`; };
    say();
    await Promise.all([0, 1, 2].map(async () => {
      while (!stop && next < rows.length) {
        const i = next++;
        try { const r = await R.mailApi('raw', { id: rows[i].id }); parts[i] = mboxEntry(rows[i], r.raw); }
        catch (e) { failed++; if (e.code === 'network' || failed > 25) { stop = true; throw e; } }
        done++; say();
      }
    }));
    if (stop) return;
    const who = accountId ? (acct(accountId) || {}).email : 'all-accounts';
    download(`letter-${who}-${new Date().toISOString().slice(0, 10)}.mbox`, parts.filter(Boolean), 'application/mbox');
    dlg.close();
    toast(failed ? `Saved ${done - failed} messages. ${failed} couldn’t be fetched.` : `Saved ${done} messages`, { icon: 'download' });
  } catch (e) { if (dlg) dlg.close(); fail(e, 'The export stopped'); }
}
async function exportSettings() {
  try {
    const [rules, senders, set] = await Promise.all([R.D.rules().catch(() => []), R.D.senders().catch(() => []), R.D.settings().catch(() => null)]);
    const clean = (rows) => rows.map(({ user_id, ...x }) => x);
    const data = { exported_at: new Date().toISOString(), settings: { ...S.cfg, ...((set && set.prefs) || {}) },
      accounts: S.accounts.map((a) => ({ email: a.email, provider: a.provider, color: a.color, signature_html: a.signature_html || '' })),
      labels: S.labels.filter((l) => l.kind === 'user').map((l) => ({ account: (acct(l.account_id) || {}).email, name: l.name, color: l.color || null })),
      rules: clean(rules), senders: clean(senders) };
    download(`letter-settings-${new Date().toISOString().slice(0, 10)}.json`, [JSON.stringify(data, null, 2)], 'application/json');
    toast('Settings saved to your downloads', { icon: 'download' });
  } catch (e) { fail(e, 'Couldn’t export the settings'); }
}
let STORE = null, storeAsked = false;
function aboutExtra() {
  if (!storeAsked) { storeAsked = true; R.D.storage().then((x) => { STORE = x; redraw(); setTimeout(() => { storeAsked = false; }, 60_000); }).catch(() => { STORE = false; redraw(); }); }
  const total = (STORE || []).reduce((n, r) => n + Number(r.bytes || 0), 0), count = (STORE || []).reduce((n, r) => n + Number(r.messages || 0), 0);
  return `<div class="set-group"><div class="set-group-title">Storage</div>${STORE ? `<div class="set-row"><div class="k"><b>${esc(R.fmtSize(total))}</b><span>${count} messages kept by Letter. Attachments stay with your provider.</span></div></div>${STORE.map((r) => `<div class="set-row"><div class="k"><b>${esc((acct(r.account_id) || {}).email || 'Account')}</b><span>${Number(r.messages)} messages</span></div><span>${esc(R.fmtSize(Number(r.bytes)))}</span></div>`).join('')}` : `<div class="set-row"><div class="k"><span>${STORE === false ? 'Couldn’t measure storage just now.' : 'Measuring…'}</span></div></div>`}</div>
    <div class="set-group"><div class="set-group-title">Export</div>
      <div class="set-row"><div class="k"><b>Your mail</b><span>One .mbox file, which Apple Mail, Thunderbird and others can open. It holds the mail Letter has, not your whole provider mailbox.</span></div><select class="inp inline" id="ex-acct" aria-label="Which account"><option value="">All accounts</option>${S.accounts.map((a) => `<option value="${a.id}">${esc(a.email)}</option>`).join('')}</select><button class="btn sm outline" data-x="export-mail">${ic('download', 'sm')}Download</button></div>
      <div class="set-row"><div class="k"><b>Settings, folders, rules and signatures</b><span>A .json file, with your templates and saved searches.</span></div><button class="btn sm outline" data-x="export-settings">${ic('download', 'sm')}Download</button></div></div>`;
}

// ---------- Folders: new, rename, color, nest ("Parent/Child"), delete ----------
// Underneath, a folder is a Gmail label or an Outlook category (mail_labels). The names in the code still say label.
const COLORS = [['', 'No color'], ['#e5534b', 'Red'], ['#e0823d', 'Orange'], ['#d9a93a', 'Yellow'], ['#3fa35b', 'Green'], ['#2f9e9a', 'Teal'], ['#4c8dff', 'Blue'], ['#8b6ce0', 'Purple'], ['#d6649a', 'Pink'], ['#8a8a8a', 'Grey']];
const lkey = (n) => String(n || '').toLowerCase();
R.tintLabels = () => { const c = S.cfg.labelColors || {}; (S.labels || []).forEach((l) => { const k = lkey(l.name); if (k in c) l.color = c[k] || null; }); };
const userNames = () => R.folderNames();
const openFolder = (n) => { const l = S.labels.find((y) => y.kind === 'user' && lkey(y.name) === lkey(n)); if (l) R.showMail({ folder: 'all', account: null, label: l.id, q: '' }); };
R.labelsSec = () => {
  R.tintLabels();
  const names = userNames();
  return `<h2>Folders</h2><p class="lede">One set of folders for every account, kept in step with your mail accounts.</p>
    <div class="set-group">${names.length ? `<div class="list-ed">${names.map((n) => {
      const ls = S.labels.filter((l) => l.kind === 'user' && lkey(l.name) === lkey(n)), c = S.counts['f:' + lkey(n)] || 0;
      const parts = n.split('/'), nested = parts.length > 1 && names.some((x) => lkey(x) === lkey(parts.slice(0, -1).join('/')));
      return `<div class="li"${nested ? ` style="padding-left:${(parts.length - 1) * 22}px"` : ''}><button class="tag-ic lab-color" data-x="label-color" data-n="${esc(n)}" aria-label="Color of ${esc(n)}" title="Change color"${ls[0].color ? ` style="color:${esc(ls[0].color)}"` : ''}>${ic('folder', 'sm')}</button><div class="t"><b>${esc(nested ? parts[parts.length - 1] : parts.join(' / '))}</b><span>${ls.map((l) => esc((acct(l.account_id) || {}).email || '')).join(' · ')}${c ? ` · ${c} unread` : ''}</span></div>
        <button class="btn sm ghost" data-x="label-show" data-n="${esc(n)}">Open</button><button class="icon-btn" data-x="folder-menu" data-n="${esc(n)}" data-from="settings" aria-haspopup="menu" aria-label="Options for ${esc(n)}">${ic('more', 'sm')}</button></div>`;
    }).join('')}</div><div class="add-line"><button class="btn sm primary" data-x="label-new">${ic('plus', 'sm')}New folder</button></div>` : `<div class="set-row"><div class="k"><b>No folders yet</b><span>Make one to file mail out of your Inbox.</span></div><button class="btn sm primary" data-x="label-new">${ic('plus', 'sm')}New folder</button></div>`}</div>`;
};
const labelFields = (name, skip) => {
  const parts = String(name || '').split('/'), leaf = parts.pop(), parent = parts.join('/');
  const inside = userNames().filter((n) => !skip || (lkey(n) !== lkey(skip) && !lkey(n).startsWith(lkey(skip) + '/')));
  return `<div class="field"><label for="lb-n">Name</label><input class="inp" id="lb-n" data-require maxlength="90" value="${esc(leaf)}" autocomplete="off"></div>${inside.length ? `<div class="field"><label for="lb-p">Inside</label><select class="inp" id="lb-p"><option value="">Nothing (top level)</option>${inside.map((n) => `<option value="${esc(n)}" ${n === parent ? 'selected' : ''}>${esc(n.split('/').join(' / '))}</option>`).join('')}</select></div>` : ''}`;
};
const fullName = (d) => { const leaf = d.querySelector('#lb-n').value.trim().replace(/\//g, '-'), p = d.querySelector('#lb-p'), parent = p ? p.value : ''; return leaf ? (parent ? parent + '/' : '') + leaf : ''; };
// Names Letter's own mailboxes already use would be two things called the same.
const TAKEN = new Set(['inbox', 'needs reply', 'set aside', 'reply', 'aside', 'starred', 'snoozed', 'sent', 'drafts', 'archive', 'spam', 'trash']);
function nameProblem(name, was) {
  if (TAKEN.has(lkey(name))) return `${name} is already a mailbox. Try another name.`;
  if (lkey(name) !== lkey(was) && userNames().some((y) => lkey(y) === lkey(name))) return 'You already have a folder with that name.';
  return '';
}
R.newFolder = (then) => form('New folder', labelFields(''), then ? 'Create and move' : 'Create', async (d) => {
  const name = fullName(d); if (!name) return false;
  const bad = nameProblem(name); if (bad) { toast(bad); return false; }
  const ok = d.querySelector('[data-ok]'); ok.disabled = true;
  let made = 0, err = null;
  for (const a of S.accounts.filter((y) => y.status !== 'reauth')) {
    if (S.labels.some((l) => l.account_id === a.id && l.kind === 'user' && lkey(l.name) === lkey(name))) { made++; continue; }
    try { S.labels.push(await R.mailApi('create_label', { account_id: a.id, name })); made++; } catch (e) { err = e; }
  }
  ok.disabled = false;
  if (!made) { fail(err || new Error('No account is connected'), 'Couldn’t make that folder'); return false; }
  R.renderSide(); redraw();
  if (then) then(name); else toast(`Folder “${name.split('/').pop()}” created`, () => openFolder(name), { undoLabel: 'Open', icon: 'folder' });
  R.reloadAccounts().then(redraw).catch(() => {});
});
const renameFolder = (n) => form('Rename folder', labelFields(n, n), 'Save', (d) => { const to = fullName(d); if (!to) return false; if (to === n) return; const bad = nameProblem(to, n); if (bad) { toast(bad); return false; } renameLabel(n, to); });
const deleteFolder = (n) => {
  const inside = userNames().filter((x) => lkey(x).startsWith(lkey(n) + '/')).length;
  confirmDialog({ title: `Delete “${n.split('/').pop()}”?`, ok: 'Delete folder', text: `The folder goes from your mail accounts too. Its mail is kept: look in Archive or search for it.${inside ? ` The ${inside === 1 ? 'folder' : `${inside} folders`} inside it stay${inside === 1 ? 's' : ''}.` : ''}`, run: async () => {
    const here = R.MAIL.label && lkey(R.folderName()) === lkey(n);
    try { for (const l of S.labels.filter((y) => y.kind === 'user' && lkey(y.name) === lkey(n))) await R.mailApi('edit_label', { label_id: l.id, delete: true }); toast('Folder deleted. Its mail is kept.'); }
    catch (err) { fail(err, 'Couldn’t delete that folder'); }
    await R.reloadAccounts(); if (here && R.route.name === 'mail') R.showMail({ folder: 'inbox', label: null, q: '' }); else if (R.refreshList) R.refreshList(); redraw(); } });
};
const colorMenu = (b, n) => openMenu(b, COLORS.map(([c, l]) => ({ label: l, ...(c ? { dot: c } : { icon: 'folder' }), check: lkey((S.cfg.labelColors || {})[lkey(n)] ?? ((S.labels.find((y) => lkey(y.name) === lkey(n)) || {}).color || '')) === c, run: async () => { save('labelColors', { ...(S.cfg.labelColors || {}), [lkey(n)]: c }); R.tintLabels(); R.renderSide(); redraw(); } })), { left: true });
const folderMenu = (b, n) => openMenu(b, [b.dataset.from !== 'settings' && !(R.MAIL.label && lkey(R.folderName()) === lkey(n)) && { label: 'Open', icon: 'folder', run: () => openFolder(n) }, { label: 'Rename…', icon: 'pen', run: () => renameFolder(n) }, { label: 'Color', icon: 'sun', run: () => setTimeout(() => colorMenu(b.isConnected ? b : document.querySelector(`[data-x="folder-menu"][data-n="${CSS.escape(n)}"]`), n), 0) }, { sep: 1 }, { label: 'Delete folder…', icon: 'trash', danger: true, run: () => deleteFolder(n) }].filter(Boolean));
async function renameLabel(from, to) {
  const moving = S.labels.filter((l) => l.kind === 'user' && (lkey(l.name) === lkey(from) || lkey(l.name).startsWith(lkey(from) + '/')));
  const colors = { ...(S.cfg.labelColors || {}) };
  try {
    for (const l of moving) {
      const next = to + l.name.slice(from.length);
      await R.mailApi('edit_label', { label_id: l.id, name: next });
      if (colors[lkey(l.name)]) { colors[lkey(next)] = colors[lkey(l.name)]; delete colors[lkey(l.name)]; }
    }
    // Rules that file under the old name follow it.
    for (const r of await R.D.rules().catch(() => [])) if (r.actions && r.actions.label && lkey(r.actions.label) === lkey(from)) await R.D.saveRule({ id: r.id, name: r.name, match: r.match, enabled: r.enabled, actions: { ...r.actions, label: to } });
    await save('labelColors', colors);
    toast('Folder renamed');
  } catch (e) { fail(e, 'Couldn’t rename that folder'); }
  await R.reloadAccounts(); redraw();
}

// ---------- Templates (canned replies) ----------
const templates = () => S.cfg.templates || [];
const sheet = () => $('.cs');
function insertTemplate(t) {
  const el = sheet(); if (!el) return;
  const body = el.querySelector('.cs-body'), subj = el.querySelector('#cs-subj'), before = body.innerHTML;
  const add = R.rich.clean(t.html), sig = body.querySelector(':scope > .sig');
  const empty = !body.textContent.replace(sig ? sig.textContent : '', '').trim();
  if (empty) { $$(':scope > :not(.sig)', body).forEach((x) => x.remove()); [...body.childNodes].forEach((x) => { if (x.nodeType === 3) x.remove(); }); body.insertAdjacentHTML('afterbegin', add + (sig ? '<p><br></p>' : '')); }
  else if (sig) sig.insertAdjacentHTML('beforebegin', add); else body.insertAdjacentHTML('beforeend', add);
  if (t.subject && !subj.value.trim()) { subj.value = t.subject; subj.dispatchEvent(new Event('input', { bubbles: true })); }
  body.dispatchEvent(new Event('input', { bubbles: true }));
  toast('Template added', () => { body.innerHTML = before; body.dispatchEvent(new Event('input', { bubbles: true })); });
}
function editTemplate(t, done) {
  const tmp = document.createElement('div'); tmp.innerHTML = R.rich.clean(t.html || ''); const text = t.plain != null ? t.plain : [...tmp.childNodes].map((n) => n.textContent).join('\n');
  form(t.id ? 'Edit template' : 'New template', `<div class="field"><label for="tp-n">Name</label><input class="inp" id="tp-n" data-require maxlength="60" value="${esc(t.name || '')}" autocomplete="off"></div><div class="field"><label for="tp-s">Subject (optional)</label><input class="inp" id="tp-s" maxlength="200" value="${esc(t.subject || '')}" autocomplete="off"></div><div class="field"><label for="tp-b">Message</label><textarea class="inp" id="tp-b" data-require rows="8">${esc(text)}</textarea></div>`, 'Save template', async (d) => {
    const name = d.querySelector('#tp-n').value.trim(), body = d.querySelector('#tp-b').value;
    if (!name || !body.trim()) { toast('Give it a name and a message'); return false; }
    // An unchanged message keeps its formatting.
    const html = body === text && t.html ? t.html : body.split('\n').map((l) => `<div>${esc(l) || '<br>'}</div>`).join('');
    const next = { id: t.id || uid(), name, subject: d.querySelector('#tp-s').value.trim(), html };
    await save('templates', t.id ? templates().map((x) => (x.id === t.id ? next : x)) : [...templates(), next]); redraw(); if (done) done(); toast('Template saved');
  });
}
function templateMenu(at) {
  const el = sheet(); if (!el) return;
  openMenu(at, [{ head: 'Insert a template' }, ...(templates().length ? templates().map((t) => ({ label: t.name, icon: 'file', run: () => insertTemplate(t) })) : [{ label: 'No templates yet', disabled: true }]), { sep: 1 },
    { label: 'Save this message as a template…', icon: 'plus', run: () => { const c = el.querySelector('.cs-body').cloneNode(true); c.querySelectorAll('.sig').forEach((x) => x.remove()); const html = R.rich.clean(c.innerHTML); if (!html) return toast('Write something first'); editTemplate({ html, subject: el.querySelector('#cs-subj').value, name: '' }); } },
    { label: 'Manage templates', icon: 'sliders', run: () => { const min = el.querySelector('[data-cs="min"]'); if (min && !el.classList.contains('min')) min.click(); R.openSettings('writing'); } }], { keepFocus: true, up: true });
}

// ---------- AI: only when you switch it on, and only when you press the button ----------
const aiOn = (k) => !!(S.cfg.ai && S.cfg.ai[k]);
const aiOff = (name) => toast(`Turn on “${name}” in Settings → AI access first.`, () => R.openSettings('ai'), { undoLabel: 'Open Settings', ms: 8000 });
const SUMS = new Map();
const noKey = () => !!(S.config && S.config.ai === false);
const WHY = 'Letter’s AI isn’t set up yet: the server secret ANTHROPIC_API_KEY is missing.';
// The AI buttons exist only while their switch is on (Settings → AI access → AI inside Letter).
R.aiButton = () => (aiOn('summarize') ? `<button class="chip ai-btn" data-x="ai-sum" ${noKey() ? `disabled title="${WHY}"` : ''}>${ic('sparkle', 'xs')}Summarize${noKey() ? ' (not set up)' : ''}</button>` : '');
R.templateMenu = templateMenu;
R.aiCompose = () => (aiOn('write') ? `<button type="button" class="icon-btn sm" data-x="ai-compose" aria-haspopup="menu" aria-label="Write with AI" ${noKey() ? `disabled title="${WHY}"` : 'data-tip="Write with AI"'}>${ic('sparkle', 'sm')}</button>` : '');
R.aiSummary = (key) => { const s = SUMS.get(key); return s ? `<div class="ai-sum" role="status"><div class="ai-sum-h">${ic('sparkle', 'sm')}<b>Summary</b><span class="sp"></span><button class="icon-btn sm" data-x="ai-sum-x" data-k="${esc(key)}" aria-label="Hide summary">${ic('x', 'xs')}</button></div><div class="ai-sum-b">${s.busy ? '<span class="spin sm"></span> Reading the conversation…' : esc(s.text)}</div></div>` : ''; };
const paintSum = (key) => { const box = $('#content .rd-ai'); if (box && R.MAIL.open && R.MAIL.open.key === key) box.innerHTML = R.aiSummary(key); };
async function summarize() {
  const o = R.MAIL.open; if (!o || !o.msgs) return;
  if (!aiOn('summarize')) return aiOff('Summarize conversations');
  const key = o.key; SUMS.set(key, { busy: true }); paintSum(key);
  try { const r = await R.mailApi('ai', { kind: 'summarize', message_id: o.msgs[o.msgs.length - 1].id }); SUMS.set(key, { text: r.text }); }
  catch (e) { SUMS.delete(key); fail(e, 'Couldn’t summarize'); }
  paintSum(key);
}
async function aiWrite(kind, instruction) {
  const el = sheet(); if (!el) return;
  const body = el.querySelector('.cs-body'), before = body.innerHTML;
  const own = body.cloneNode(true); own.querySelectorAll('.sig, blockquote').forEach((x) => x.remove());
  const text = own.innerText !== undefined && own.innerText.trim() ? own.innerText.trim() : own.textContent.trim();
  if (kind === 'rewrite' && !text) return toast('Write something first');
  const t = toast('Writing…', null, { icon: 'sparkle', ms: 20000 });
  try {
    const r = await R.mailApi('ai', { kind, text, instruction, message_id: R.composeRef() || undefined });
    if (!sheet() || sheet() !== el) return;
    const sig = body.querySelector(':scope > .sig'), quote = [...body.querySelectorAll(':scope > blockquote, :scope > .gmail_quote')];
    const html = r.text.split('\n').map((l) => `<div>${esc(l) || '<br>'}</div>`).join('');
    body.innerHTML = html + (sig ? '<p><br></p>' + sig.outerHTML : '') + quote.map((x) => x.outerHTML).join('');
    body.dispatchEvent(new Event('input', { bubbles: true }));
    toast(kind === 'rewrite' ? 'Rewritten' : 'Draft added. Read it before you send.', () => { body.innerHTML = before; body.dispatchEvent(new Event('input', { bubbles: true })); });
  } catch (e) { fail(e, 'The AI couldn’t write that'); }
  if (t) t.close();
}
function aiMenu(at) {
  if (!aiOn('write')) return aiOff('Draft and rewrite');
  openMenu(at, [{ label: 'Draft with AI…', icon: 'sparkle', run: () => form('Draft with AI', '<div class="field"><label for="ai-i">What should it say?</label><input class="inp" id="ai-i" maxlength="500" placeholder="Say yes, and suggest Thursday" autocomplete="off"></div>', 'Draft', (d) => { aiWrite('draft', d.querySelector('#ai-i').value.trim()); }) },
    { label: 'Rewrite my text', icon: 'pen', run: () => aiWrite('rewrite') }, { label: 'Make it shorter', icon: 'minus', run: () => aiWrite('rewrite', 'Make it noticeably shorter.') }, { label: 'Make it more formal', icon: 'file', run: () => aiWrite('rewrite', 'Make it more formal.') }], { keepFocus: true });
}
function aiExtra() {
  const row = (k, b, s) => `<div class="set-row"><div class="k"><b>${b}</b><span>${s}</span></div>${toggle('ai-pref', aiOn(k), b, `data-k="${k}"`)}</div>`;
  return `<div class="set-group"><div class="set-group-title">AI inside Letter</div>${row('summarize', 'Summarize conversations', 'Adds a summary at the top of a conversation when you press Summarize.')}${row('write', 'Draft and rewrite', 'The sparkle button in a new message or reply.')}
    <div class="set-row"><div class="k"><span>This is separate from the assistants you connect above, such as Claude or Muse: those work in their own apps. Both buttons stay hidden until you turn them on. When you press a button, that conversation or your text goes to Anthropic (Claude). It needs the server secret <code>ANTHROPIC_API_KEY</code>.</span></div></div></div>`;
}

// ---------- Writing & alerts: notifications, templates, saved searches, away reply ----------
const notifyOn = (id) => !!(S.cfg.notify && S.cfg.notify[id]);
const searches = () => S.cfg.savedSearches || [];
R.savedSearches = searches;
R.saveSearch = (text) => form('Save this search', `<div class="field"><label for="ss-n">Name</label><input class="inp" id="ss-n" data-require maxlength="40" value="${esc(text)}" autocomplete="off"></div>`, 'Save', async (d) => {
  const name = d.querySelector('#ss-n').value.trim() || text;
  await save('savedSearches', [...searches().filter((x) => x.q !== text), { name, q: text }]); toast('Search saved. It’s in the search box menu.');
});
function writingExtra() {
  const v = S.cfg.vacation || {};
  const perm = typeof Notification === 'undefined' ? 'This browser doesn’t support notifications.' : Notification.permission === 'denied' ? 'This browser is blocking notifications for Letter. Allow them in the site settings.' : 'For new Primary mail, while Letter is open in a tab. People you’ve marked VIP notify from any account.';
  return `<div class="set-group"><div class="set-group-title">Notifications</div><div class="set-row"><div class="k"><span>${perm}</span></div></div>${S.accounts.map((a) => `<div class="set-row"><div class="k"><b>${esc(a.email)}</b></div>${toggle('notify', notifyOn(a.id), 'Notifications for ' + a.email, `data-id="${a.id}"`)}</div>`).join('')}</div>
    <div class="set-group"><div class="set-group-title">Templates</div><div class="list-ed">${templates().length ? templates().map((t) => `<div class="li"><span class="tag-ic">${ic('file', 'sm')}</span><div class="t"><b>${esc(t.name)}</b><span>${esc(t.subject || 'No subject')}</span></div><button class="btn sm ghost" data-x="tpl-edit" data-id="${t.id}">Edit</button><button class="btn sm ghost" data-x="tpl-del" data-id="${t.id}">Delete</button></div>`).join('') : '<div class="empty">No templates yet. They’re inserted from the page button in a new message.</div>'}</div><div class="add-line"><button class="btn sm primary" data-x="tpl-new">${ic('plus', 'sm')}New template</button></div></div>
    <div class="set-group"><div class="set-group-title">Saved searches</div><div class="list-ed">${searches().length ? searches().map((x, i) => `<div class="li"><span class="tag-ic">${ic('search', 'sm')}</span><div class="t"><b>${esc(x.name)}</b><span>${esc(x.q)}</span></div><button class="btn sm ghost" data-x="ss-del" data-i="${i}">Delete</button></div>`).join('') : '<div class="empty">Search for something, then choose “Save this search” under the box.</div>'}</div></div>
    <div class="set-group"><div class="set-group-title">Away reply</div>
      <div class="set-row"><div class="k"><b>${v.on ? 'On' : 'Off'}</b><span>Letter replies as you to people who write to you directly: once per person every four days, never to lists, newsletters, no-reply addresses or suspicious mail. Only mail that arrives after you turn it on.</span></div></div>
      <div class="set-row vac"><label>From<input class="inp inline" type="date" id="vac-from" value="${esc(v.from || '')}"></label><label>Until<input class="inp inline" type="date" id="vac-until" value="${esc(v.until || '')}"></label></div>
      <div class="set-row sig-row"><input class="inp" id="vac-subj" maxlength="200" placeholder="Subject" aria-label="Away reply subject" value="${esc(v.subject || 'Out of office')}"><textarea class="inp" id="vac-msg" rows="5" aria-label="Away reply message" placeholder="I’m away and will reply when I’m back.">${esc(v.message || '')}</textarea></div>
      <div class="set-row vac">${S.accounts.map((a) => `<label class="check-line"><input type="checkbox" data-vac="${a.id}" ${!v.accounts || v.accounts.includes(a.id) ? 'checked' : ''}> ${esc(a.email)}</label>`).join('')}</div>
      <div class="add-line">${v.on ? '<button class="btn sm primary" data-x="vac-save">Save changes</button><button class="btn sm outline" data-x="vac-off">Turn off</button>' : '<button class="btn sm primary" data-x="vac-on">Turn on…</button>'}</div></div>`;
}
function readVacation() {
  const g = (id) => $(id).value;
  return { from: g('#vac-from'), until: g('#vac-until'), subject: g('#vac-subj').trim(), message: g('#vac-msg').trim(), accounts: $$('[data-vac]').filter((x) => x.checked).map((x) => x.dataset.vac) };
}
R.setExtra = { about: aboutExtra, ai: aiExtra, writing: writingExtra };

// New-mail notices: a light check of what arrived since the last look.
let since = new Date().toISOString();
const told = new Set();
function checkNew() {
  if (R.demo || !S.loaded || typeof Notification === 'undefined' || Notification.permission !== 'granted' || !S.accounts.some((a) => notifyOn(a.id))) return;
  try {
    const vips = new Set((S.contacts || []).filter((c) => c.vip).map((c) => String(c.email).toLowerCase()));
    // Read from the rows kept here, oldest first.
    const rows = R.store.all().filter((m) => m.folder === 'inbox' && !m.is_read && !m.older && m.received_at > since).slice(0, 20).reverse();
    for (const m of rows) {
      if (R.sorting(m)) break;   // told once it has been sorted
      since = m.received_at;
      const vip = vips.has(String(m.from_email || '').toLowerCase());
      if (told.has(m.id) || !(vip || (notifyOn(m.account_id) && (!m.category || m.category === 'primary')))) continue;
      told.add(m.id);
      const n = new Notification(R.nameFor(m.from_email, m.from_name) || m.from_email, { body: [m.subject || '(no subject)', m.snippet].filter(Boolean).join('\n'), tag: m.id, icon: R.noticeIcon(m) });
      n.onclick = () => { window.focus(); R.showMail({ folder: 'inbox', account: null, label: null, q: '' }); n.close(); };
    }
  } catch (e) {}
}
R.checkNew = checkNew;
setInterval(checkNew, 30_000);

// ---------- Buttons ----------
document.addEventListener('click', async (e) => {
  const b = e.target.closest && e.target.closest('[data-x]'); if (!b || b.dataset.x === '') return;
  const x = b.dataset.x, n = b.dataset.n;
  const handlers = {
    print: () => R.printThread(),
    'ai-sum': summarize,
    'ai-sum-x': () => { SUMS.delete(b.dataset.k); paintSum(b.dataset.k); },
    'ai-compose': () => aiMenu(b),
    tpl: () => templateMenu(b),
    'tpl-new': () => editTemplate({}),
    'tpl-edit': () => editTemplate(templates().find((t) => t.id === b.dataset.id) || {}),
    'tpl-del': () => { const before = templates(); save('templates', before.filter((t) => t.id !== b.dataset.id)); redraw(); toast('Template deleted', () => { save('templates', before); redraw(); }); },
    'ss-del': () => { save('savedSearches', searches().filter((_, i) => i !== Number(b.dataset.i))); redraw(); },
    'ai-pref': () => { const k = b.dataset.k; save('ai', { ...(S.cfg.ai || {}), [k]: !aiOn(k) }); redraw(); if (R.paintMail && R.route.name === 'mail') R.paintMail(); },
    notify: async () => {
      const id = b.dataset.id, on = !notifyOn(id);
      if (on) { if (typeof Notification === 'undefined') return toast('This browser doesn’t support notifications.'); if (Notification.permission !== 'granted' && (await Notification.requestPermission()) !== 'granted') return toast('Notifications are blocked for Letter in this browser.'); since = new Date().toISOString(); }
      save('notify', { ...(S.cfg.notify || {}), [id]: on }); redraw();
    },
    'export-mail': () => exportMail($('#ex-acct').value || null),
    'export-settings': exportSettings,
    'label-show': () => { R.closeSettings && R.closeSettings(); openFolder(n); },
    'label-color': () => colorMenu(b, n),
    'label-new': () => R.newFolder(),
    'folder-menu': () => folderMenu(b, n),
    'vac-on': () => {
      const v = readVacation();
      if (!v.message) return toast('Write the message first');
      if (!v.accounts.length) return toast('Choose at least one account');
      confirmDialog({ title: 'Turn on the away reply?', ok: 'Turn on', danger: false, text: `Letter will send this message as you, without asking each time, from ${v.accounts.map((id) => (acct(id) || {}).email).join(' and ')} to people who write to you directly${v.until ? ` until ${v.until}` : ' until you turn it off'}. Sent mail can’t be taken back.`, run: async () => { await save('vacation', { ...v, on: true, since: new Date().toISOString() }); redraw(); toast('Away reply is on'); } });
    },
    'vac-save': async () => { const v = readVacation(); if (!v.message || !v.accounts.length) return toast('It needs a message and an account'); await save('vacation', { ...(S.cfg.vacation || {}), ...v }); redraw(); toast('Saved'); },
    'vac-off': async () => { await save('vacation', { ...(S.cfg.vacation || {}), on: false }); redraw(); toast('Away reply is off'); },
  };
  const h = handlers[x]; if (!h) return;
  e.preventDefault(); e.stopPropagation();
  h();
}, true);
})();

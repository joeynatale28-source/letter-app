/* Letter — spam and triage, smart banners, unsubscribe cleanup, Daylight events, Shelf, contacts.
   Everything here is reversible: nothing is ever deleted automatically, and each action offers Undo. */
(() => {
'use strict';
const R = window.R;
const { $, $$, esc, ic, S, sb, q, toast, fail, openMenu, openDialog, errMsg } = R;
const X = (R.X = {});
const DAYLIGHT = 'https://calendar.joeynatale.com/';
const SHELF = 'https://drive.joeynatale.com/';
const plural = (n, a, b) => `${n} ${n === 1 ? a : (b || a + 's')}`;

// ---------- Spam, block, allow ----------
X.notSpam = async (ids) => {
  if (!ids.length) return;
  const msgs = R.msgsOf(ids);
  if (!R.P3) return R.modify(ids, { move: 'inbox' });
  try {
    await R.mailApi('not_spam', { ids });
    const senders = [...new Set(msgs.map((m) => String(m.from_email).toLowerCase()))];
    toast(`Moved to Inbox. Letter will trust ${senders.length === 1 ? senders[0] : 'these senders'} from now on.`, { icon: 'shieldOk' });
    if (R.MAIL.open && R.MAIL.open.msgs && R.MAIL.open.msgs.every((m) => ids.includes(m.id))) R.MAIL.open = null;
    S.senders = await R.D.senders().catch(() => S.senders);
    R.fetchList(); R.loadCounts().then(R.renderSide);
  } catch (e) { fail(e, 'Couldn’t move it out of Spam', () => X.notSpam(ids)); }
};
X.block = async (address, opts = {}) => {
  const addr = String(address || '').toLowerCase().trim(); if (!addr) return;
  try {
    const r = await R.mailApi('block_sender', { address: addr });
    S.senders = await R.D.senders().catch(() => S.senders);
    if (R.MAIL.open && R.MAIL.open.msgs && R.MAIL.open.msgs.some((m) => String(m.from_email).toLowerCase() === addr)) R.MAIL.open = null;
    R.fetchList(); R.loadCounts().then(R.renderSide); R.redrawSettings && R.redrawSettings();
    if (!opts.quiet) toast(`Blocked ${addr}${r.moved ? `. ${plural(r.moved, 'message')} moved to Spam` : ''}. Future mail goes to Spam.`, { icon: 'ban', undo: () => X.unblock(addr) });
  } catch (e) { fail(e, 'Couldn’t block that sender', () => X.block(addr, opts)); }
};
X.unblock = async (address) => {
  try { const r = await R.mailApi('unblock_sender', { address }); S.senders = await R.D.senders().catch(() => S.senders); toast(`Unblocked ${address}${r.restored ? `. ${plural(r.restored, 'message')} back in your Inbox` : ''}`); R.fetchList(); R.loadCounts().then(R.renderSide); R.redrawSettings && R.redrawSettings(); }
  catch (e) { fail(e, 'Couldn’t unblock that sender'); }
};
X.allow = async (address, ids) => {
  const addr = String(address || '').toLowerCase().trim();
  try {
    await q(sb.from('mail_senders').upsert({ user_id: S.me.id, address: addr, kind: 'allow' }, { onConflict: 'user_id,address,kind' }));
    if (ids && ids.length) await q(sb.from('mail_messages').update({ risk: null }).in('id', ids));
    S.senders = await R.D.senders().catch(() => S.senders);
    (R.MAIL.open && R.MAIL.open.msgs || []).forEach((m) => { if (ids.includes(m.id)) m.risk = null; });
    R.MAIL.list.forEach((m) => { if (ids.includes(m.id)) m.risk = null; });
    toast(`Marked safe. Letter won’t flag ${addr} again.`, { icon: 'shieldOk', undo: async () => { await q(sb.from('mail_senders').delete().eq('address', addr).eq('kind', 'allow')); S.senders = await R.D.senders(); } });
    R.paintReader(); R.fetchList();
  } catch (e) { fail(e, 'Couldn’t save that'); }
};

// ---------- Contacts ----------
async function loadContacts() {
  if (!R.P3) {
    // Before the server update: build the list from mail, using exactly the names providers send
    const rows = await R.D.recentPeople().catch(() => []);
    const map = new Map();
    for (const m of rows) {
      const list = m.folder === 'sent' ? (m.to_addrs || []).map((t) => [t.email, t.name]) : [[m.from_email, m.from_name]];
      for (const [e0, n] of list) { const e = String(e0 || '').toLowerCase(); if (!e || S.accounts.some((a) => a.email.toLowerCase() === e)) continue; const c = map.get(e) || { email: e, name: '', messages: 0, last_at: m.received_at }; if (n && !c.name) c.name = n; c.messages++; map.set(e, c); }
    }
    S.contacts = [...map.values()];
  } else S.contacts = await R.D.contacts().catch(() => S.contacts || []);
  S.contactMap = Object.fromEntries((S.contacts || []).map((c) => [c.email, c]));
  return S.contacts;
}
R.loadContacts = loadContacts;
X.addContact = async (email, name) => {
  const e = String(email || '').toLowerCase();
  openDialog({ title: 'Add to contacts', body: `<div class="field"><label for="ct-n">Name</label><input class="inp" id="ct-n" value="${esc(R.nameFor(e, name) || '')}" placeholder="Name"></div><div class="field"><label for="ct-e">Email</label><input class="inp" id="ct-e" type="email" data-require value="${esc(e)}" placeholder="name@example.com"></div>`,
    foot: '<button class="btn ghost" data-cancel>Cancel</button><button class="btn primary" data-ok>Save contact</button>',
    onMount: (dl, close) => { dl.querySelector('[data-ok]').onclick = async () => { const n = dl.querySelector('#ct-n').value.trim(), em = dl.querySelector('#ct-e').value.trim().toLowerCase(); if (!/@/.test(em)) return toast('Enter an email address', { err: true });
      try { if (R.P3) await R.D.saveContact({ email: em, custom_name: n || null, ...(name ? { name } : {}) }); close(); await loadContacts(); toast(`${n || em} is in your contacts`, { icon: 'contact' }); R.rerender(); } catch (x) { fail(x, 'Couldn’t save the contact'); } }; } });
};

// ---------- Shelf: save an attachment, pick files to attach ----------
X.saveToShelf = async (msgId, attId, btn) => {
  if (btn) btn.disabled = true;
  const t = toast('Saving to Shelf…', { icon: 'drive', ms: 60000 });
  let row = null;
  try {
    const a = await R.mailApi('attachment', { id: msgId, att: attId });
    const bin = atob(a.data); const u8 = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
    const mime = a.mime || 'application/octet-stream';
    if (R.demo) { await R.sleep(500); t.close(); toast(`Saved “${a.name}” to Shelf`, { icon: 'check', undoLabel: 'Open Shelf', undo: () => window.open(SHELF, '_blank', 'noopener') }); return; }
    row = await q(sb.from('shelf_files').insert({ id: R.uuid(), folder_id: null, library: /^image\/|^video\//.test(mime) ? 'photos' : 'drive', name: String(a.name || 'attachment').slice(0, 255), size: u8.length, mime }).select().single());
    const h = await R.authHeaders();
    const up = await fetch(`${R.SB_URL}/storage/v1/object/shelf-files/${row.storage_path}`, { method: 'POST', headers: { ...h, 'x-upsert': 'false', 'content-type': mime }, body: u8 });
    if (!up.ok) throw new Error('Shelf didn’t accept the file (' + up.status + ')');
    await q(sb.from('shelf_files').update({ ready: true }).eq('id', row.id));
    t.close(); toast(`Saved “${a.name}” to Shelf`, { icon: 'check', undoLabel: 'Open Shelf', undo: () => window.open(SHELF, '_blank', 'noopener') });
  } catch (e) {
    t.close();
    if (row) { try { await sb.storage.from('shelf-files').remove([row.storage_path]); } catch (x) {} try { await sb.from('shelf_files').delete().eq('id', row.id); } catch (x) {} }
    fail(e, 'Couldn’t save to Shelf', () => X.saveToShelf(msgId, attId));
  } finally { if (btn) btn.disabled = false; }
};
X.shelfPicker = (done) => {
  const picked = new Map(); let files = [], qs = '', lib = 'all';
  openDialog({ title: 'Attach from Shelf', cls: 'shelf-pick',
    body: `<div class="sp-bar"><label class="tb-search" style="display:flex;align-items:center;gap:8px;height:36px;flex:1;padding:0 12px;border-radius:999px;background:var(--field);color:var(--ink3)">${ic('search', 'sm')}<input id="sp-q" type="search" placeholder="Search Shelf" style="flex:1;border:0;background:transparent;outline:0;font-size:13.5px;color:var(--ink)"></label><div class="seg" role="group"><button class="on" data-lib="all">All</button><button data-lib="drive">Drive</button><button data-lib="photos">Photos</button></div></div><div class="sp-grid" id="sp-grid">${Array.from({ length: 8 }, () => '<div class="sp-item"><span class="th sk"></span><span class="sk sk-line" style="width:70%"></span></div>').join('')}</div>`,
    foot: '<span class="note" id="sp-n" style="background:none;box-shadow:none;padding:0;flex:1"></span><button class="btn ghost" data-cancel>Cancel</button><button class="btn primary" data-ok disabled>Attach</button>',
    onMount: async (dl, close) => {
      const grid = dl.querySelector('#sp-grid'), ok = dl.querySelector('[data-ok]'), n = dl.querySelector('#sp-n');
      const thumbs = new Map();
      const draw = () => {
        const list = files.filter((f) => lib === 'all' || f.library === lib);
        grid.innerHTML = list.length ? list.map((f) => { const k = /^image\//.test(f.mime) ? 'image' : /pdf/.test(f.mime) ? 'pdf' : /^video\//.test(f.mime) ? 'play' : 'file'; const th = thumbs.get(f.id); return `<button class="sp-item ${picked.has(f.id) ? 'on' : ''}" data-id="${f.id}" title="${esc(f.name)}"><span class="chk ${picked.has(f.id) ? 'on' : ''}">${picked.has(f.id) ? ic('check', 'xs') : ''}</span><span class="th">${th ? `<img src="${esc(th)}" alt="" loading="lazy">` : ic(k, 'lg')}</span><b>${esc(f.name)}</b><small>${esc(R.fmtSize(f.size))} · ${esc(R.fmtDate(f.updated_at))}</small></button>`; }).join('') : `<div style="grid-column:1/-1">${R.emptyHtml('drive', qs ? 'No matches in Shelf' : 'Shelf is empty', qs ? 'Try another name.' : 'Files you add to Shelf show up here.')}</div>`;
        const size = [...picked.values()].reduce((a, f) => a + (f.size || 0), 0);
        n.textContent = picked.size ? `${plural(picked.size, 'file')} · ${R.fmtSize(size)}${size > 25 * 1024 * 1024 ? ' · over the 25 MB limit' : ''}` : '';
        ok.disabled = !picked.size || size > 25 * 1024 * 1024;
      };
      const load = async () => {
        try { files = await (R.demo ? R.demoShelf(qs) : R.D.shelfFiles(qs)); } catch (e) { grid.innerHTML = `<div style="grid-column:1/-1">${R.emptyHtml('warn', 'Couldn’t open Shelf', esc(errMsg(e)))}</div>`; return; }
        draw();
        const imgs = files.filter((f) => /^image\/|^video\/|pdf/.test(f.mime) && !thumbs.has(f.id)).slice(0, 60);
        if (R.demo) files.forEach((f) => { if (f.thumb) thumbs.set(f.id, f.thumb); });
        if (imgs.length && !R.demo) { try { const { data } = await sb.storage.from('shelf-thumbs').createSignedUrls(imgs.map((f) => `${f.owner}/${f.id}.webp`), 3600); (data || []).forEach((d, i) => { if (d && d.signedUrl && !d.error) thumbs.set(imgs[i].id, d.signedUrl); }); draw(); } catch (e) {} }
      };
      let t = 0; dl.querySelector('#sp-q').oninput = (e) => { clearTimeout(t); t = setTimeout(() => { qs = e.target.value.trim(); load(); }, 250); };
      dl.querySelector('.seg').onclick = (e) => { const b = e.target.closest('[data-lib]'); if (!b) return; lib = b.dataset.lib; dl.querySelectorAll('[data-lib]').forEach((x) => x.classList.toggle('on', x === b)); draw(); };
      grid.onclick = (e) => { const b = e.target.closest('[data-id]'); if (!b) return; const f = files.find((x) => x.id === b.dataset.id); picked.has(f.id) ? picked.delete(f.id) : picked.set(f.id, f); draw(); };
      grid.ondblclick = (e) => { const b = e.target.closest('[data-id]'); if (b) { const f = files.find((x) => x.id === b.dataset.id); picked.set(f.id, f); close(); done([...picked.values()]); } };
      ok.onclick = () => { close(); done([...picked.values()]); };
      load();
    } });
};

// ---------- Unsubscribe that cleans up ----------
const bodyHtmlOf = (msgs) => msgs.map((m) => (R.BRES.get(m.id) || {}).html || '').join('\n');
function unsubLink(msgs) {
  try { const doc = new DOMParser().parseFromString(bodyHtmlOf(msgs), 'text/html'); const a = [...doc.querySelectorAll('a[href]')].find((x) => /unsubscribe|opt.?out|email preferences|manage (your )?subscription/i.test(x.textContent + ' ' + x.getAttribute('href'))); const h = a && a.getAttribute('href'); return h && /^https:\/\//i.test(h) ? h : null; } catch (e) { return null; }
}
R.looksLikeNewsletter = (msgs) => !!R.P3 && !!unsubLink(msgs);
// Bulk mail only: something with a list behind it that isn't a receipt, tracking or account notice.
X.isBulk = (m) => !!m && m.folder !== 'spam' && m.folder !== 'sent' && m.folder !== 'drafts' && (m.category === 'promotions' || (!!m.list_unsub && m.category !== 'updates'));
// Several at once: only one-click requests are sent from here. Ones that need an email or a web page are listed for you.
X.unsubscribeMany = (msgs, done) => {
  const by = new Map(); msgs.filter((m) => m.list_unsub).forEach((m) => by.set(String(m.from_email).toLowerCase(), m));
  const list = [...by.entries()].map(([sender, m]) => ({ sender, m, one: !!m.list_unsub_post && /<https:/i.test(m.list_unsub) }));
  const can = list.filter((x) => x.one), rest = list.filter((x) => !x.one);
  openDialog({ title: `Unsubscribe from ${plural(list.length, 'sender')}`, cls: 'wide',
    body: `${can.length ? `<p>Letter sends a one-click unsubscribe request for:</p><ul class="miss">${can.map((x) => `<li>${esc(x.sender)} → ${esc((/<https:\/\/([^/>]+)/i.exec(x.m.list_unsub) || [])[1] || '')}</li>`).join('')}</ul>` : ''}${rest.length ? `<p class="dlg-note">These need a web page or an email. Open one of their messages and press Unsubscribe there: ${rest.map((x) => esc(x.sender)).join(', ')}</p>` : ''}<p class="dlg-note">Their mail already here stays where it is.</p>`,
    foot: `<button class="btn ghost" data-cancel>Cancel</button>${can.length ? '<button class="btn primary" data-ok>Unsubscribe</button>' : ''}`,
    onMount: (d, close) => { const ok = d.querySelector('[data-ok]'); if (ok) ok.onclick = async () => {
      ok.disabled = true; ok.textContent = 'Unsubscribing…'; let n = 0;
      for (const x of can) { try { await R.mailApi('unsubscribe', { message_id: x.m.id, cleanup: 'keep', scope: 'sender', future_spam: false }); n++; } catch (e) {} }
      close(); if (done) done(); toast(n === can.length ? `Unsubscribed from ${plural(n, 'sender')}` : `Unsubscribed from ${n} of ${can.length}. Try the others one at a time.`, { icon: 'mailX' });
      S.senders = await R.D.senders().catch(() => S.senders);
    }; } });
};
X.unsubscribe = async (o) => {
  if (!R.P3) return toast('Unsubscribe turns on with Letter’s server update.', { err: true });
  const msgs = o.msgs || [], m = [...msgs].reverse().find((x) => x.from_email && !S.accounts.some((a) => a.email.toLowerCase() === x.from_email.toLowerCase())) || msgs[msgs.length - 1];
  const sender = String(m.from_email).toLowerCase(), domain = sender.split('@')[1] || '';
  const name = R.nameFor(sender, m.from_name) || sender;
  const link = unsubLink(msgs);
  // Where the request will go, shown before anything happens.
  let info = null;
  if (!R.demo) info = await R.mailApi('unsubscribe_info', { message_id: m.id }).catch(() => null);
  if (!info || info.method === 'none') {
    const web = /<(https?:[^>]+)>/i.exec(m.list_unsub || ''), mail = /<mailto:([^>?]+)/i.exec(m.list_unsub || '');
    info = web ? { method: m.list_unsub_post ? 'one_click' : 'link', url: web[1] } : mail ? { method: 'mailto', url: mail[1] } : link ? { method: 'link', url: link } : { method: 'none', url: null };
  }
  if (info.method === 'none') return toast('This message has no unsubscribe address. You can block the sender instead.', { err: true });
  const how = { one_click: 'Letter sends the sender’s one-click unsubscribe request to this address:', link: 'This sender unsubscribes on a web page. Letter opens this address so you can finish there:', mailto: 'This sender unsubscribes by email. Letter will ask again before sending anything to:' }[info.method];
  let destHost = info.url; try { destHost = new URL(info.url).hostname; } catch (e) {}
  const count = async (scope) => { const x = sb.from('mail_messages').select('id', { count: 'exact', head: true }).in('folder', ['inbox', 'archive', 'spam']); const r = await (scope === 'domain' ? x.ilike('from_email', '%@' + domain) : x.ilike('from_email', sender)); return r.count || 0; };
  const st = { cleanup: 'keep', scope: 'sender', spam: false, n: R.demo ? R.MAIL.list.filter((x) => x.from_email.toLowerCase() === sender).length : await count('sender').catch(() => 0) };
  openDialog({ title: `Unsubscribe from ${name}`, cls: 'wide',
    body: `<p>${esc(how)}</p>
      <div class="un-dest"><b>${esc(destHost)}</b><span>${esc(info.url)}</span></div>
      <div class="field"><span class="lab">What about the mail already here?</span><div class="radio-list" data-group="cleanup">
        ${[['keep', 'Keep it where it is', ''], ['archive', 'Archive it', 'Out of your Inbox, still searchable.'], ['trash', 'Move it to Trash', 'You can restore it from Trash, or undo right after.']].map(([v, l, s]) => `<button class="radio-opt ${st.cleanup === v ? 'on' : ''}" data-v="${v}"><span class="rdot"></span><span><b>${l}<span data-n="${v}">${v !== 'keep' ? '' : ''}</span></b>${s ? `<span class="s">${s}</span>` : ''}</span></button>`).join('')}
      </div></div>
      <button class="check-line" data-spam><span class="chk"></span><span>Send future mail from ${esc(sender)} to Spam<small>A rule you can remove in Settings → Spam & senders.</small></span></button>
      ${domain ? `<div class="field"><span class="lab">Apply these choices to</span><div class="radio-list" data-group="scope"><button class="radio-opt on" data-scope="sender"><span class="rdot"></span><span><b>Just this address</b><span class="s">${esc(sender)}</span></span></button><button class="radio-opt" data-scope="domain"><span class="rdot"></span><span><b>Everyone at this domain</b><span class="s">@${esc(domain)}</span></span></button></div></div>` : ''}
      <p class="dlg-note" id="un-n"></p>`,
    foot: '<button class="btn ghost" data-cancel>Cancel</button><button class="btn primary" data-ok>Unsubscribe</button>',
    onMount: (dl, close) => {
      const paint = () => {
        dl.querySelectorAll('[data-group="cleanup"] .radio-opt').forEach((b) => b.classList.toggle('on', b.dataset.v === st.cleanup));
        const c = dl.querySelector('[data-spam] .chk'); c.classList.toggle('on', st.spam); c.innerHTML = st.spam ? ic('check', 'xs') : '';
        dl.querySelectorAll('[data-scope]').forEach((b) => b.classList.toggle('on', b.dataset.scope === st.scope));
        dl.querySelector('#un-n').textContent = st.cleanup === 'keep' ? `${plural(st.n, 'message')} from ${st.scope === 'domain' ? '@' + domain : sender} stay where they are.` : `${plural(st.n, 'message')} from ${st.scope === 'domain' ? '@' + domain : sender} will ${st.cleanup === 'trash' ? 'move to Trash' : 'be archived'}. Nothing is deleted forever.`;
      };
      dl.querySelector('[data-group="cleanup"]').onclick = (e) => { const b = e.target.closest('[data-v]'); if (b) { st.cleanup = b.dataset.v; paint(); } };
      dl.querySelector('[data-spam]').onclick = () => { st.spam = !st.spam; paint(); };
      dl.querySelectorAll('[data-scope]').forEach((b) => b.onclick = async () => { st.scope = b.dataset.scope; st.n = R.demo ? st.n : await count(st.scope).catch(() => st.n); paint(); });
      paint();
      const ok = dl.querySelector('[data-ok]');
      ok.onclick = async () => {
        ok.classList.add('busy'); ok.innerHTML = '<span class="spin sm"></span>Unsubscribing';
        try {
          let r = await R.mailApi('unsubscribe', { message_id: m.id, cleanup: st.cleanup, scope: st.scope, future_spam: st.spam, link });
          if (r.needs_mailto) {
            close();
            const go = await new Promise((res) => openDialog({ title: 'Send the unsubscribe email?', body: `<p>To unsubscribe, ${esc(name)} asks for an email. Letter will send one short message from <b>${esc(r.from)}</b> to <b>${esc(r.mailto)}</b> with the subject “unsubscribe”. Nothing else is sent.</p>`, foot: '<button class="btn ghost" data-cancel>Don’t send</button><button class="btn primary" data-ok>Send it</button>', onClose: () => res(false), onMount: (d2, c2) => { d2.querySelector('[data-ok]').onclick = () => { res(true); c2(); }; } }));
            if (!go) return toast('Nothing was sent. You’re still subscribed.');
            r = await R.mailApi('unsubscribe', { message_id: m.id, cleanup: st.cleanup, scope: st.scope, future_spam: st.spam, link, send_mailto: true });
          } else close();
          if (r.open_url) window.open(r.open_url, '_blank', 'noopener');
          const parts = [r.method === 'link' ? 'Finish on their page' : 'Unsubscribed'];
          if (r.moved) parts.push(`${plural(r.moved, 'email')} ${r.cleanup === 'trash' ? 'moved to Trash' : 'archived'}`);
          if (r.future_spam) parts.push('future mail → Spam');
          R.MAIL.open = null; R.fetchList(); R.loadCounts().then(R.renderSide);
          S.senders = await R.D.senders().catch(() => S.senders);
          toast(parts.join(' · '), { icon: 'mailX', ms: 9000, undo: async () => { try { const u = await R.mailApi('undo_unsubscribe', { address: r.sender }); toast(`Undone. ${plural(u.restored || 0, 'email')} put back, and the Spam rule is gone.`); R.fetchList(); R.loadCounts().then(R.renderSide); S.senders = await R.D.senders().catch(() => S.senders); } catch (e) { fail(e, 'Couldn’t undo'); } } });
        } catch (e) { ok.classList.remove('busy'); ok.textContent = 'Try again'; fail(e, 'Couldn’t unsubscribe'); }
      };
    } });
};

// ---------- Rules ----------
X.ruleDialog = (pre = {}, existing) => {
  const r = existing || { name: '', match: { from: pre.from || '', subject: pre.subject || '' }, actions: {} };
  const acts = { ...r.actions };
  const labelNames = [...new Set((S.labels || []).filter((l) => l.kind === 'user').map((l) => l.name))].sort();
  openDialog({ title: existing ? 'Edit rule' : 'New rule', cls: 'wide',
    body: `<p>Applies to new mail as it arrives in any account.</p>
      <div class="field-row"><div class="field"><label for="ru-from">From contains</label><input class="inp" id="ru-from" value="${esc(r.match.from || '')}" placeholder="name@example.com or @example.com"></div><div class="field"><label for="ru-subj">Subject contains</label><input class="inp" id="ru-subj" value="${esc(r.match.subject || '')}" placeholder="Invoice"></div></div>
      <div class="field"><span class="lab">Then</span>
        ${[['archive', 'Skip the Inbox (archive)'], ['read', 'Mark as read'], ['star', 'Star it'], ['spam', 'Send to Spam']].map(([k, l]) => `<button class="check-line" data-act="${k}"><span class="chk ${acts[k] ? 'on' : ''}">${acts[k] ? ic('check', 'xs') : ''}</span><span>${l}</span></button>`).join('')}
        <button class="check-line" data-labelpick><span class="chk ${acts.label ? 'on' : ''}">${acts.label ? ic('check', 'xs') : ''}</span><span>Apply label <b data-lname>${esc(acts.label || 'Choose…')}</b></span></button>
      </div>`,
    foot: `${existing ? '<button class="btn danger" data-del style="margin-right:auto">Delete</button>' : ''}<button class="btn ghost" data-cancel>Cancel</button><button class="btn primary" data-ok>${existing ? 'Save' : 'Create rule'}</button>`,
    onMount: (dl, close) => {
      const check = () => { dl.querySelector('[data-ok]').disabled = !((dl.querySelector('#ru-from').value.trim() || dl.querySelector('#ru-subj').value.trim()) && ['archive', 'read', 'star', 'spam', 'label'].some((k) => acts[k])); };
      dl.querySelectorAll('#ru-from, #ru-subj').forEach((i) => i.addEventListener('input', check)); setTimeout(check, 0);
      dl.querySelectorAll('[data-act]').forEach((b) => b.onclick = () => { const k = b.dataset.act; acts[k] = !acts[k]; const c = b.querySelector('.chk'); c.classList.toggle('on', acts[k]); c.innerHTML = acts[k] ? ic('check', 'xs') : ''; check(); });
      const lp = dl.querySelector('[data-labelpick]');
      lp.onclick = () => openMenu(lp, [{ label: 'No label', check: !acts.label, run: () => { delete acts.label; sync(); } }, { sep: 1 }, ...labelNames.map((n) => ({ label: n, icon: 'label', check: acts.label === n, run: () => { acts.label = n; sync(); } }))], { filter: labelNames.length > 6 ? 'Find a label…' : false, left: true });
      const sync = () => { const c = lp.querySelector('.chk'); c.classList.toggle('on', !!acts.label); c.innerHTML = acts.label ? ic('check', 'xs') : ''; lp.querySelector('[data-lname]').textContent = acts.label || 'Choose…'; check(); };
      const del = dl.querySelector('[data-del]'); if (del) del.onclick = async () => { try { await R.D.deleteRule(existing.id); close(); toast('Rule deleted', async () => { await R.D.saveRule(existing); R.redrawSettings && R.redrawSettings(); }); R.redrawSettings && R.redrawSettings(); } catch (e) { fail(e, 'Couldn’t delete the rule'); } };
      dl.querySelector('[data-ok]').onclick = async () => {
        const match = {}; const f = dl.querySelector('#ru-from').value.trim(), s = dl.querySelector('#ru-subj').value.trim(); if (f) match.from = f; if (s) match.subject = s;
        if (!Object.keys(match).length) return toast('Add a sender or subject to match', { err: true });
        const a = {}; for (const k of ['archive', 'read', 'star', 'spam', 'label']) if (acts[k]) a[k] = acts[k];
        if (!Object.keys(a).length) return toast('Choose at least one action', { err: true });
        try { await R.D.saveRule({ ...(existing ? { id: existing.id } : {}), name: [match.from, match.subject].filter(Boolean).join(' · '), match, actions: a, enabled: true, created_by: existing ? existing.created_by : 'you' }); close(); toast(existing ? 'Rule saved' : 'Rule created. It applies to new mail.', { icon: 'filter' }); R.redrawSettings && R.redrawSettings(); }
        catch (e) { fail(e, 'Couldn’t save the rule'); }
      };
    } });
};

// ---------- Smart banners: events, packages, trips, payments, codes, invitations ----------
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const DAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
const textOf = (m) => { const b = R.BRES.get(m.id); const h = b ? (b.html || '') : ''; const t = b && b.text ? b.text : h ? h.replace(/<style[\s\S]*?<\/style>|<script[\s\S]*?<\/script>/gi, ' ').replace(/<br\s*\/?>|<\/(p|div|tr|li|h\d)>/gi, '\n').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&#39;|&rsquo;/g, '’') : ''; return (m.subject || '') + '\n' + (t || m.snippet || ''); };
function parseTime(s) { const m = /(\d{1,2})(?::(\d{2}))?\s*(am|pm|a\.m\.|p\.m\.)?/i.exec(s || ''); if (!m) return null; let h = +m[1], mi = +(m[2] || 0); const ap = (m[3] || '').toLowerCase(); if (ap.startsWith('p') && h < 12) h += 12; if (ap.startsWith('a') && h === 12) h = 0; if (!ap && !m[2]) return null; if (h > 23 || mi > 59) return null; return [h, mi]; }
// Finds the first date (and time) in text: "Tue Dec 23, 10am", "December 23 · 10:00 – 10:30am", "on Sunday at 6pm", "tomorrow at 3"
function findWhen(text, ref) {
  const t = text.replace(/\s+/g, ' ');
  const now = new Date(ref || Date.now());
  let d = null, idx = -1;
  // Every "Dec 23" in the text; the one followed by a time range (10:00 – 10:30am) wins over a bare "Dec 23, 10am"
  const all = [...t.matchAll(/\b(?:(mon|tue|wed|thu|fri|sat|sun)[a-z]*,?\s+)?(jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\.?\s+(\d{1,2})(?:st|nd|rd|th)?(?:,?\s+(\d{4}))?/gi)];
  const RANGE = /(\d{1,2}(?::\d{2})?\s*(?:am|pm)?)\s*(?:–|-|to)\s*(\d{1,2}(?::\d{2})?\s*(?:am|pm))/i;
  const md = all.find((x) => RANGE.test(t.slice(x.index + x[0].length, x.index + x[0].length + 60))) || all[0];
  if (md) { const mo = MONTHS.indexOf(md[2].slice(0, 3).toLowerCase()); d = new Date(md[4] ? +md[4] : now.getFullYear(), mo, +md[3]); if (!md[4] && d < new Date(now.getFullYear(), now.getMonth(), now.getDate() - 30)) d.setFullYear(d.getFullYear() + 1); idx = md.index + md[0].length; }
  if (!d) { const wd = /\b(?:on|this|next)?\s*(monday|tuesday|wednesday|thursday|friday|saturday|sunday)\b/i.exec(t); if (wd) { const k = DAYS.indexOf(wd[1].slice(0, 3).toLowerCase()); d = new Date(now); d.setHours(0, 0, 0, 0); let add = (k - d.getDay() + 7) % 7; if (add === 0) add = 7; d.setDate(d.getDate() + add); idx = wd.index + wd[0].length; } }
  if (!d) { const tm = /\btomorrow\b/i.exec(t); if (tm) { d = new Date(now); d.setHours(0, 0, 0, 0); d.setDate(d.getDate() + 1); idx = tm.index + tm[0].length; } }
  if (!d) return null;
  const after = t.slice(idx, idx + 60);
  const range = /(?:at|@|·|,|from)?\s*(\d{1,2}(?::\d{2})?\s*(?:am|pm)?)\s*(?:–|-|to)\s*(\d{1,2}(?::\d{2})?\s*(?:am|pm))/i.exec(after);
  const one = /(?:at|@|·|,)\s*(\d{1,2}(?::\d{2})?\s*(?:am|pm|a\.m\.|p\.m\.)?)/i.exec(after);
  let start = null, end = null;
  if (range) { const ap = (range[2].match(/am|pm/i) || [''])[0]; start = parseTime(/am|pm/i.test(range[1]) ? range[1] : range[1] + ap); end = parseTime(range[2]); }
  else if (one) { start = parseTime(one[1]); if (!start && /^\d{1,2}$/.test(one[1].trim()) && /at\s*$/i.test(after.slice(0, one.index + 4))) { const h = +one[1]; start = [h < 8 ? h + 12 : h, 0]; } }
  if (!start && one) { const h = +(/(\d{1,2})/.exec(one[1]) || [])[1]; if (h && /\bat\s+\d/i.test(after)) start = [h < 8 ? h + 12 : h, 0]; }
  const s = new Date(d); let e = null, allDay = true;
  if (start) { s.setHours(start[0], start[1], 0, 0); allDay = false; e = new Date(s); if (end) { e.setHours(end[0], end[1], 0, 0); if (e <= s) e = new Date(s.getTime() + 3600e3); } else e = new Date(s.getTime() + 3600e3); }
  return { start: s, end: e, allDay };
}
function locationOf(text) { const m = /\b(?:location|where|place|venue)\s*[:·]\s*([^\n]{3,90})/i.exec(text); return m ? m[1].trim() : ''; }
// ---------- Package tracking ----------
const CARRIERS = {
  ups: { name: 'UPS', host: /(^|\.)ups\.com$/, number: /\b(1Z[0-9A-Z]{16})\b/, url: (n) => `https://www.ups.com/track?tracknum=${n}` },
  usps: { name: 'USPS', host: /(^|\.)usps\.(com|gov)$/, number: /\b(9[1-5]\d{18,24})\b/, url: (n) => `https://tools.usps.com/go/TrackConfirmAction?tLabels=${n}` },
  fedex: { name: 'FedEx', host: /(^|\.)fedex\.com$/, number: /\b(?:tracking|trknbr|fedex)\D{0,30}?(\d{12}|\d{15}|\d{20})\b/i, url: (n) => `https://www.fedex.com/fedextrack/?trknbr=${n}` },
  dhl: { name: 'DHL', host: /(^|\.)dhl\.(com|de)$/, number: /\b(?:tracking|waybill|awb|dhl)\D{0,30}?(\d{10,11}|JJD\d{16,20})\b/i, url: (n) => `https://www.dhl.com/en/express/tracking.html?AWB=${n}` },
  amazon: { name: 'Amazon', host: /(^|\.)amazon\.(com|co\.uk|ca|de)$/, path: /progress-tracker|ship-?track|track-?package/i, number: /\b(TBA\d{9,12})\b/, url: () => 'https://www.amazon.com/progress-tracker/package' },
};
const carrierOfHost = (host, path) => Object.keys(CARRIERS).find((k) => CARRIERS[k].host.test(host) && (!CARRIERS[k].path || CARRIERS[k].path.test(path)));
// Tracking links in the message itself say who is carrying it, and often the number.
function trackLinks(msgs) {
  const out = [];
  for (const m of msgs.slice(-3)) {
    const html = (R.BRES.get(m.id) || {}).html || '';
    for (const found of html.matchAll(/href\s*=\s*["'](https?:\/\/[^"']+)["']/gi)) {
      let u; try { u = new URL(found[1].replace(/&amp;/g, '&')); } catch (e) { continue; }
      const k = carrierOfHost(u.hostname.toLowerCase(), u.pathname);
      if (!k || !(CARRIERS[k].path || /track|trk|tlabels/i.test(u.pathname + u.search))) continue;
      const n = ['tracknum', 'trknbr', 'tracknumbers', 'tLabels', 'qtc_tLabels1', 'AWB', 'tracking-id', 'trackingNumber', 'InquiryNumber1'].map((p) => u.searchParams.get(p)).find((v) => v && /^[A-Z0-9]{8,34}$/i.test(v.trim()));
      out.push({ k, number: n ? n.trim() : '', url: u.href });
    }
  }
  return out;
}
// Where the package is, only in the words the message itself uses. Offers like "delivered by Christmas" say nothing.
const STATUS = [
  [/\b(?:was|has been|is) delivered\b|^delivered\b|\bdelivered[:,] /im, 'Delivered'],
  [/\b(?:is )?out for delivery\b/i, 'Out for delivery'],
  [/\b(?:delivery (?:is )?delayed|(?:package|shipment|item) (?:is |has been )?delayed)\b/i, 'Delayed'],
  [/\b(?:in transit|is on (?:the|its) way|on the way)\b/i, 'On the way'],
  [/\b(?:has shipped|was shipped|have shipped|order shipped|shipped on|\bshipped\b)/i, 'Shipped'],
  [/\b(?:label (?:has been )?created|awaiting (?:the )?(?:item|package))\b/i, 'Label created'],
];
const DAY = '(?:(?:mon|tues|wednes|thurs|fri|satur|sun)day|(?:mon|tue|wed|thu|fri|sat|sun)\\b\\.?)';
const DATE = `(?:${DAY},?\\s*)?(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\\.?\\s+\\d{1,2}(?:,?\\s+\\d{4})?`;
const ETA = new RegExp(`(?:(?:estimated|expected|scheduled)\\s+(?:delivery(?:\\s+date)?|arrival)|expects? to deliver your (?:package|item)|arriving|arrives)(?:\\s+is)?(?:\\s+(?:on|by))?\\s*[:\\-–]?\\s*(${DATE}|today|tomorrow|${DAY})((?:\\s+arriving)?\\s+(?:by\\s+\\d{1,2}(?::\\d\\d)?\\s*(?:a\\.m\\.|p\\.m\\.|am|pm)|between\\s+\\d{1,2}(?::\\d\\d)?\\s*[ap]m\\s+and\\s+\\d{1,2}(?::\\d\\d)?\\s*[ap]m))?`, 'i');
function etaOf(text, sent) {
  const m = ETA.exec(text); if (!m) return '';
  const word = m[1].toLowerCase(), ref = new Date(sent);
  let day = null;
  if (word === 'today' || word === 'tomorrow') { day = new Date(ref); if (word === 'tomorrow') day.setDate(day.getDate() + 1); }
  else { const md = /(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s+(\d{1,2})(?:,?\s+(\d{4}))?/i.exec(m[1]);
    if (md) { day = new Date(+(md[3] || ref.getFullYear()), 'janfebmaraprmayjunjulaugsepoctnovdec'.indexOf(md[1].toLowerCase()) / 3, +md[2]); if (!md[3] && day - ref < -90 * 864e5) day.setFullYear(day.getFullYear() + 1); }
    else { const want = 'sunmontuewedthufrisat'.indexOf(word.slice(0, 3)) / 3; day = new Date(ref); day.setDate(day.getDate() + ((want - day.getDay() + 7) % 7)); } }
  const time = (m[2] || '').replace(/\s*arriving/i, '').replace(/\s+/g, ' ').trim();
  return day.toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' }) + (time ? ', ' + time : '');
}
function tracking(msgs, text) {
  const head = msgs[msgs.length - 1];
  const links = trackLinks(msgs), from = String(head.from_email || '').split('@')[1] || '';
  const link = links.find((l) => l.number) || links[0];
  let k = link && link.k, number = (link && link.number) || '';
  const flat = text.replace(/\b(9[1-5]\d\d)((?: \d{4}){4,5}(?: \d\d)?)\b/g, (m) => m.replace(/ /g, ''));
  if (!number) for (const [key, c] of Object.entries(CARRIERS)) { if (k && key !== k) continue; const m = c.number.exec(flat); if (m) { k = key; number = m[1]; break; } }
  if (!number) { const m = /tracking (?:number|#|no\.?)\s*[:#]?\s*([A-Z0-9]{8,34})\b/i.exec(flat); if (m && /\d{4}/.test(m[1])) number = m[1]; }
  if (!k) k = carrierOfHost(from, '/track-package') || (/\bfedex\b/i.test(text) ? 'fedex' : /\bDHL\b/.test(text) ? 'dhl' : /\bUSPS\b/.test(text) ? 'usps' : /\bUPS\b/.test(text) ? 'ups' : '');
  const status = (STATUS.find(([re]) => re.test(text)) || [])[1] || '';
  // A number, or a tracking link with news about the package: a carrier's name in passing is not a package.
  if (!number && !(link && status)) return null;
  const c = CARRIERS[k];
  return { kind: 'track', key: c ? k : '', carrier: c ? c.name : 'Carrier', number, status, eta: status === 'Delivered' ? '' : etaOf(text, head.received_at), url: link ? link.url : c ? c.url(number) : `https://www.google.com/search?q=${encodeURIComponent('track ' + number)}` };
}
function detect(msgs) {
  const out = [];
  const head = msgs[msgs.length - 1]; const text = msgs.slice(-3).map(textOf).join('\n');
  const subj = head.subject || '';
  // verification code
  if (/\b(code|passcode|verification|verify|one[- ]time|otp|security code|sign[- ]in)\b/i.test(text) && Date.now() - new Date(head.received_at) < 3 * 864e5) {
    const m = /(?:code|passcode|otp|pin)\D{0,40}?\b([A-Z0-9]{0,3}-?\d{4,8})\b/i.exec(text) || /\b(\d{6})\b/.exec(text);
    if (m && !/^(19|20)\d\d$/.test(m[1])) out.push({ kind: 'code', code: m[1] });
  }
  // package tracking
  const parcel = tracking(msgs, text);
  if (parcel) out.push(parcel);
  // trip / booking
  const air = /\(([A-Z]{3})\)\s*(?:to|→|–|-)\s*[^()\n]{0,40}\(([A-Z]{3})\)/.exec(text);
  const conf = /\b(?:confirmation|booking|record locator|reservation)(?:\s*(?:code|number|no\.?|#))?\s*[:#]?\s*([A-Z0-9]{5,8})\b/.exec(text);
  if (air || (conf && /\b(flight|hotel|reservation|check-?in|boarding|trip|itinerary|stay)\b/i.test(text))) {
    const w = findWhen(text, head.received_at);
    out.push({ kind: 'trip', from: air && air[1], to: air && air[2], conf: conf && conf[1], when: w, title: air ? `Flight ${air[1]} → ${air[2]}` : subj.replace(/^(re|fwd?):\s*/i, '') });
  }
  // payment due
  const amt = /(?:amount due|balance due|payment due|total due|minimum payment|amount)\D{0,20}(\$\s?[\d,]+(?:\.\d{2})?)/i.exec(text);
  const due = /\bdue\b[^.\n]{0,24}?((?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s+\d{1,2}(?:,?\s+\d{4})?)/i.exec(text);
  if (amt && due) { const w = findWhen(due[1], head.received_at); if (w) out.push({ kind: 'pay', amount: amt[1].replace(/\s/g, ''), when: w }); }
  // events and invitations (skip if it's a trip, which has its own)
  const invite = msgs.some((m) => m.is_invite || (m.attachments || []).some((a) => /calendar|\.ics$/i.test((a.mime || '') + ' ' + (a.name || ''))));
  if (!out.some((x) => x.kind === 'trip')) {
    const w = findWhen(text, head.received_at);
    const eventy = invite || /\b(invitation|invite|meeting|dinner|lunch|call|sync|appointment|party|event|reservation|webinar|interview|coffee|class|game)\b/i.test(subj + ' ' + text.slice(0, 400));
    if (w && eventy && w.start > new Date(Date.now() - 864e5)) {
      const title = subj.replace(/^((re|fwd?|invitation|updated invitation|accepted|declined):\s*)+/i, '').replace(/\s*@\s.*$/, '').trim() || 'Event';
      out.push({ kind: 'event', title, when: w, location: locationOf(text), invite });
    }
  }
  return out;
}
const dismissed = (id, kind) => (S.dismissed || []).some((x) => x.message_id === id && x.kind === kind) || localDis().includes(id + ':' + kind);
const localDis = () => { try { return JSON.parse(localStorage.getItem('letter.dismissed') || '[]'); } catch (e) { return []; } };
async function dismiss(id, kind, answer = 'no') {
  try { const l = localDis(); l.push(id + ':' + kind); localStorage.setItem('letter.dismissed', JSON.stringify(l.slice(-500))); } catch (e) {}
  (S.dismissed = S.dismissed || []).push({ message_id: id, kind, answer });
  if (R.P3 && !R.demo) R.D.dismiss(id, kind, answer).catch(() => {});
  R.paintBanners();
}
const fmtWhen = (w) => !w ? '' : w.allDay ? w.start.toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' }) : `${w.start.toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' })}, ${w.start.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}${w.end ? ' – ' + w.end.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : ''}`;
const ymd = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const hm = (d) => `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
const EXPANDED = new Set();
R.paintBanners = () => {
  const box = $('#rd-banners'); const o = R.MAIL.open; if (!box || !o || !o.msgs) return;
  const msgs = o.msgs, head = msgs[msgs.length - 1], id = head.id;
  const from = String(head.from_email || '').toLowerCase();
  const html = [];
  const b = (kind, icon, title, sub, acts, extra = '', art = '') => `<div class="bn ${kind}" data-bn="${kind}">${art || `<span class="b-ic">${ic(icon, 'sm')}</span>`}<span class="b-t"><b>${title}</b>${sub ? `<span>${sub}</span>` : ''}</span><span class="b-acts">${acts}${extra.startsWith('<button class="icon-btn b-x"') ? extra : ''}</span>${extra.startsWith('<button class="icon-btn b-x"') ? '' : extra}</div>`;
  const x = (kind) => `<button class="icon-btn b-x" data-bx="${kind}" aria-label="Dismiss" data-tip="Dismiss">${ic('x', 'xs')}</button>`;
  const risk = msgs.map((m) => m.risk).filter(Boolean).pop();
  if (head.folder === 'spam') html.push(b('spam', 'spam', 'This conversation is in Spam', head.auth && head.auth.dmarc === 'pass' ? 'Your mail provider filed it here, though it passed the sender’s check. “Not spam” moves it back and teaches Letter.' : 'Letter never deletes spam. “Not spam” moves it back and teaches Letter.', `<button class="btn sm" data-bact="notspam">${ic('shieldOk', 'sm')}Not spam</button>`));
  else if (risk) html.push(b('risk', 'shieldX', 'This message looks suspicious', `<ul>${(risk.why || []).slice(0, 3).map((w) => `<li>${esc(w)}</li>`).join('')}</ul>`, `<button class="btn sm" data-bact="report">Report spam</button><button class="btn sm ghost" data-bact="block">Block sender</button><button class="btn sm ghost" data-bact="safe">It’s safe</button>`));
  const mine = S.accounts.some((a) => a.email.toLowerCase() === from);
  const unfamiliar = !risk && head.folder === 'inbox' && !mine && !msgs.some((m) => m.folder === 'sent') && !dismissed(id, 'unfamiliar') && R.unfamiliar(head);
  if (unfamiliar) html.push(b('unfamiliar', 'info', from ? 'You haven’t written to this sender before' : 'This message has no sender address', from ? `Check ${esc(from)} is who you expect before opening links or replying.` : 'Treat its links and attachments with care.', `<button class="btn sm" data-bact="safe">I know them</button><button class="btn sm ghost" data-bact="report">Report spam</button>`, x('unfamiliar')));
  const hidden = msgs.filter((m) => R.imagesHidden(m));
  if (hidden.length) html.push(b('images', 'image', 'Pictures are hidden', 'Loading them can tell the sender you opened this.', `<button class="btn sm" data-bact="images">Show pictures</button>`));
  if (head.folder !== 'spam' && !risk && X.isBulk(head) && !dismissed(id, 'unsub') && (head.list_unsub || unsubLink(msgs))) html.push(b('unsub', 'mailX', 'This is bulk mail', 'Unsubscribe to stop getting it. You’ll see where the request goes first.', `<button class="btn sm" data-bact="unsub">Unsubscribe</button>`, x('unsub')));
  const orders = head.folder !== 'spam' && !risk ? R.orderCards(msgs) : [];
  html.push(...orders);
  if (head.folder !== 'spam' && !risk) {
    for (const d of detect(msgs)) {
      if (d.kind === 'track' && R.ordersFor(msgs).length) continue;
      if (dismissed(id, d.kind)) continue;
      if (d.kind === 'code') html.push(b('code', 'key', `<span class="b-code">${esc(d.code)}</span>`, 'Verification code', `<button class="btn sm primary" data-bact="copy" data-v="${esc(d.code)}">${ic('copy', 'sm')}Copy</button>`, x('code')));
      if (d.kind === 'track') html.push(b('track', 'package', `${esc(d.carrier)}${d.status ? ' · ' + esc(d.status) : ''}`,
        [d.eta ? 'Estimated delivery ' + esc(d.eta) : '', d.number ? `Tracking <span class="b-num">${esc(d.number)}</span>` : ''].filter(Boolean).join('<br>'),
        `<a class="btn sm" href="${esc(d.url)}" target="_blank" rel="noopener">${ic('ext', 'sm')}Track</a>`, x('track'),
        d.key ? `<img class="b-carrier" src="assets/carriers/${d.key}.svg" alt="${esc(d.carrier)}">` : ''));
      if (d.kind === 'pay') html.push(b('pay', 'money', `Payment due ${esc(d.amount)}`, `Due ${esc(fmtWhen(d.when))}`, `<button class="btn sm" data-bact="ev" data-k="pay">${ic('calPlus', 'sm')}Remind me in Daylight</button>`, x('pay')));
      if (d.kind === 'trip') html.push(b('trip', 'plane', esc(d.title), [d.conf ? 'Confirmation ' + esc(d.conf) : '', d.when ? esc(fmtWhen(d.when)) : ''].filter(Boolean).join(' · '), `<button class="btn sm" data-bact="ev" data-k="trip">${ic('calPlus', 'sm')}Add to Daylight</button>`, x('trip')));
      if (d.kind === 'event') {
        const open = EXPANDED.has(id);
        html.push(b('event', 'calPlus', 'Add to Daylight?', `${esc(d.title)} · ${esc(fmtWhen(d.when))}<br>Daylight is your calendar. Yes lets you check the details before it’s added.`, open ? '' : `${d.invite ? `<button class="btn sm ghost" data-bact="rsvp">RSVP</button>` : ''}<button class="btn sm ghost" data-bx="event">No</button><button class="btn sm primary" data-bact="ev-open">Yes</button>`, open ? evPreview(d) : ''));
      }
    }
  }
  box.innerHTML = html.join('');
  R.wireOrders(box);
  box.onclick = async (e) => {
    const bx = e.target.closest('[data-bx]'); if (bx) { EXPANDED.delete(id); return dismiss(id, bx.dataset.bx); }
    const a = e.target.closest('[data-bact]'); if (!a) return;
    const k = a.dataset.bact, ids = msgs.map((m) => m.id);
    if (k === 'notspam') return X.notSpam(ids);
    if (k === 'unsub') return X.unsubscribe(o);
    if (k === 'images') return R.showImages(ids);
    if (k === 'report') return R.modify(ids, { move: 'spam' });
    if (k === 'block') return X.block(from);
    if (k === 'safe') return X.allow(from, ids);
    if (k === 'copy') { try { await navigator.clipboard.writeText(a.dataset.v); toast('Code copied', { icon: 'check' }); } catch (x2) { toast('Couldn’t copy. Select the code instead.', { err: true }); } return; }
    if (k === 'ev-open') { EXPANDED.add(id); return R.paintBanners(); }
    if (k === 'rsvp') return openMenu(a, [{ label: 'Accept', icon: 'check', run: () => rsvp(head, 'Accepted') }, { label: 'Maybe', icon: 'info', run: () => rsvp(head, 'Tentative') }, { label: 'Decline', icon: 'x', run: () => rsvp(head, 'Declined') }]);
    if (k === 'ev') { const d = detect(msgs).find((y) => y.kind === a.dataset.k); return X.eventDialog(o, head, d && evFrom(d)); }
    if (k === 'ev-save') return saveInline(box, head);
  };
  const cal = box.querySelector('[data-evcal]'); if (cal) cal.onclick = () => pickCal(cal);
};
function evFrom(d) {
  if (d.kind === 'pay') return { title: `Payment due ${d.amount}`, start: d.when.start, end: null, allDay: true, location: '', description: '' };
  if (d.kind === 'trip') return { title: d.title, start: d.when ? d.when.start : new Date(), end: d.when && d.when.end, allDay: !d.when || d.when.allDay, location: d.from && d.to ? `${d.from} → ${d.to}` : '', description: d.conf ? 'Confirmation ' + d.conf : '' };
  return { title: d.title, start: d.when.start, end: d.when.end, allDay: d.when.allDay, location: d.location || '', description: '' };
}
let CALS = null, CAL_PICK = null;
async function calendars() { if (CALS) return CALS; try { CALS = R.demo ? R.demoCalendars() : await R.D.calendars(); } catch (e) { CALS = []; } return CALS; }
function calLabel() { const c = (CALS || []).find((x) => String(x.id) === String(CAL_PICK)) || (CALS || []).find((x) => x.default) || (CALS || [])[0]; return c ? c.name : 'Default calendar'; }
async function pickCal(btn) { const cs = await calendars(); openMenu(btn, [{ head: 'Daylight calendar' }, ...cs.map((c) => ({ label: c.name, dot: c.color || '#888', check: String(c.id) === String(CAL_PICK || (cs.find((x) => x.default) || cs[0] || {}).id), run: () => { CAL_PICK = c.id; btn.querySelector('span').textContent = c.name; } }))], { left: true }); }
function evPreview(d) {
  const e = evFrom(d); calendars().then(() => { const s = $('[data-evcal] span'); if (s) s.textContent = calLabel(); });
  return `<div class="ev-prev" data-evform>
    <label class="ev-f"><span>Title</span><input data-f="title" value="${esc(e.title)}"></label>
    <div class="ev-f"><span>When</span><div class="ev-two"><input data-f="date" type="date" value="${ymd(e.start)}"><div class="ev-two"><input data-f="start" type="time" value="${e.allDay ? '' : hm(e.start)}" aria-label="Start time"><input data-f="end" type="time" value="${e.allDay || !e.end ? '' : hm(e.end)}" aria-label="End time"></div></div></div>
    <label class="ev-f"><span>Where</span><input data-f="location" value="${esc(e.location)}" placeholder="Add a place"></label>
    <div class="ev-f"><span>Calendar</span><button type="button" class="scope" data-evcal style="justify-self:start;height:32px;box-shadow:inset 0 0 0 1px var(--line2);border-radius:999px;padding:0 10px;display:inline-flex;align-items:center;gap:6px;font-size:13px">${ic('cal', 'xs')}<span>${esc(calLabel())}</span>${ic('chevD', 'xs')}</button></div>
    <div class="ev-btns"><button class="btn sm ghost" data-bx="event">Not now</button><button class="btn sm primary" data-bact="ev-save">Add to Daylight</button></div></div>`;
}
async function addEvent(a) {
  if (R.demo) { await R.sleep(300); return { id: 101, title: a.title, calendar_name: calLabel() }; }
  return R.D.addEvent(a);
}
function argsOf(f, head) {
  const date = f.date, st = f.start, en = f.end;
  const desc = [f.description, `From an email in Letter: “${head.subject || ''}” from ${head.from_name || head.from_email}.`].filter(Boolean).join('\n\n');
  const a = { title: f.title || 'Event', location: f.location || '', description: desc, ...(CAL_PICK ? { calendar_id: CAL_PICK } : {}) };
  if (!st) return { ...a, all_day: true, starts_at: date, ends_at: date };
  const s = new Date(`${date}T${st}`); let e = en ? new Date(`${date}T${en}`) : new Date(s.getTime() + 3600e3); if (e <= s) e = new Date(s.getTime() + 3600e3);
  return { ...a, all_day: false, starts_at: s.toISOString(), ends_at: e.toISOString() };
}
async function saveInline(box, head) {
  const form = box.querySelector('[data-evform]'); const f = {}; form.querySelectorAll('[data-f]').forEach((i) => { f[i.dataset.f] = i.value.trim(); });
  if (!f.date) return toast('Pick a date', { err: true });
  const btn = form.querySelector('[data-bact="ev-save"]'); btn.classList.add('busy'); btn.innerHTML = '<span class="spin sm"></span>Adding';
  try { const r = await addEvent(argsOf(f, head)); EXPANDED.delete(head.id); dismiss(head.id, 'event', 'yes'); toast(`Added “${r.title}” to ${r.calendar_name || 'Daylight'}`, { icon: 'check', undoLabel: 'Open Daylight', undo: () => window.open(DAYLIGHT, '_blank', 'noopener') }); }
  catch (e) { btn.classList.remove('busy'); btn.textContent = 'Try again'; fail(e, 'Couldn’t add it to Daylight'); }
}
X.eventDialog = (o, head, pre) => {
  const d = pre || (() => { const det = detect(o.msgs).find((y) => y.kind === 'event' || y.kind === 'trip' || y.kind === 'pay'); if (det) return evFrom(det); const s = new Date(); s.setDate(s.getDate() + 1); s.setHours(9, 0, 0, 0); return { title: String(head.subject || '').replace(/^((re|fwd?):\s*)+/i, ''), start: s, end: new Date(s.getTime() + 3600e3), allDay: false, location: '' }; })();
  openDialog({ title: 'Add to Daylight', cls: 'wide', body: `<div class="field"><label>Title</label><input class="inp" data-f="title" value="${esc(d.title)}"></div>
    <div class="field-row"><div class="field"><label>Date</label><input class="inp" type="date" data-f="date" value="${ymd(d.start)}"></div><div class="field-row"><div class="field"><label>Starts</label><input class="inp" type="time" data-f="start" value="${d.allDay ? '' : hm(d.start)}"></div><div class="field"><label>Ends</label><input class="inp" type="time" data-f="end" value="${d.allDay || !d.end ? '' : hm(d.end)}"></div></div></div>
    <div class="field"><label>Where</label><input class="inp" data-f="location" value="${esc(d.location || '')}" placeholder="Add a place"></div>
    <div class="field"><label>Notes</label><textarea class="inp" rows="2" data-f="description">${esc(d.description || '')}</textarea></div>
    <div class="field"><span class="lab">Calendar</span><button type="button" class="btn outline sm" data-evcal style="justify-self:start">${ic('cal', 'xs')}<span>${esc(calLabel())}</span>${ic('chevD', 'xs')}</button></div>
    <p class="dlg-note">Leave the times empty for an all-day event.</p>`,
    foot: '<button class="btn ghost" data-cancel>Cancel</button><button class="btn primary" data-ok>Add to Daylight</button>',
    onMount: (dl, close) => {
      calendars().then(() => { const s = dl.querySelector('[data-evcal] span'); if (s) s.textContent = calLabel(); });
      dl.querySelector('[data-evcal]').onclick = (e) => pickCal(e.currentTarget);
      const ok = dl.querySelector('[data-ok]');
      ok.onclick = async () => { const f = {}; dl.querySelectorAll('[data-f]').forEach((i) => { f[i.dataset.f] = i.value.trim(); }); if (!f.date) return toast('Pick a date', { err: true });
        ok.classList.add('busy'); try { const r = await addEvent(argsOf(f, head)); close(); dismiss(head.id, 'event', 'yes'); toast(`Added “${r.title}” to ${r.calendar_name || 'Daylight'}`, { icon: 'check', undoLabel: 'Open Daylight', undo: () => window.open(DAYLIGHT, '_blank', 'noopener') }); } catch (e) { ok.classList.remove('busy'); fail(e, 'Couldn’t add it to Daylight'); } };
    } });
};
function rsvp(m, word) { R.compose({ mode: 'reply', msg: m }).then(() => { setTimeout(() => { const s = $('.cs #cs-subj'); if (s) { s.value = `${word}: ${String(m.subject || '').replace(/^((re|invitation):\s*)+/i, '')}`; s.dispatchEvent(new Event('input')); } const b = $('.cs .cs-body'); if (b) { b.innerHTML = `<p>${word === 'Accepted' ? 'I’ll be there.' : word === 'Tentative' ? 'I might be able to make it. I’ll confirm soon.' : 'Sorry, I can’t make it.'}</p>`; b.dispatchEvent(new Event('input')); } }, 80); }); }

// ---------- Notes above the list ----------
R.listNotes = () => {
  const M = R.MAIL;
  if (M.folder === 'spam' && !M.q && M.threads.length) return `<div class="note"><span class="n-ic">${ic('shieldOk', 'sm')}</span><span class="t">Letter never deletes spam on its own. Open a message and choose <b>Not spam</b> to move it back and trust the sender.</span></div>`;
  return '';
};

// ---------- Contacts view ----------
const CX = { q: '', sel: null, auto: false, tab: 'all', limit: 60 };
// Automated senders are hidden until asked for; companies are listed apart from people.
const AUTO_RE = /^(auto-?reply|store\+\d|ord-?status|receipts?|no-?reply|do-?not-?reply|donotreply|notifications?|notify|alerts?|mailer(-daemon)?|bounce|auto(mated)?|updates?|news(letter)?)([+._-]|@)|no-?reply|[._-]noreply@/i;
const BIZ_RE = /^(info|hello|hi|team|support|help|billing|sales|marketing|contact|service|accounts?|orders?|receipts?|security|feedback|store|shop|careers|jobs|admin|trips|track|mail|email|news)([+._-]|@)/i;
const FREE_RE = /@(gmail|googlemail|outlook|hotmail|live|msn|yahoo|ymail|icloud|me|mac|aol|proton|protonmail|gmx|mail|zoho)\.(com|net|[a-z]{2}|co\.[a-z]{2}|com\.[a-z]{2})$/i;
const nameOf = (x) => x.custom_name || x.name || x.email;
const isAuto = (x) => !x.custom_name && !x.favorite && !x.vip && AUTO_RE.test(x.email);
// Companies that send under several domains are one company.
const SAME = { azure: 'microsoft', office: 'microsoft', microsoftonline: 'microsoft', microsoftadvertising: 'microsoft', azurecomm: 'microsoft', chatgpt: 'openai', facebookmail: 'facebook', metamail: 'meta', youtube: 'google', googlemail: 'google', claude: 'anthropic', redditmail: 'reddit', mlbemail: 'mlb', 'umusic-online': 'universalmusic', 'dental-monitoring': 'dentalmonitoring' };
const BRAND_NAME = { microsoft: 'Microsoft', openai: 'OpenAI', paypal: 'PayPal', github: 'GitHub', youtube: 'YouTube', doordash: 'DoorDash', linkedin: 'LinkedIn', tiktok: 'TikTok', playstation: 'PlayStation', usps: 'USPS', fedex: 'FedEx', posthog: 'PostHog', revenuecat: 'RevenueCat', anthropic: 'Anthropic', google: 'Google', facebook: 'Facebook', meta: 'Meta', reddit: 'Reddit', mlb: 'MLB' };
const orgKey = (email) => { const p = String(email).split('@')[1].split('.'); const n = p.length > 2 && /^(co|com|org|net|gov|ac|edu)$/.test(p[p.length - 2]) ? p[p.length - 3] : p[p.length - 2] || p[0]; return SAME[n] || n; };
// A person: a free address, someone you have written to, or a first-and-last name that matches the address.
function isCompany(x) {
  const email = x.email, local = email.split('@')[0];
  if (AUTO_RE.test(email) || BIZ_RE.test(email)) return true;
  if (FREE_RE.test(email)) return false;
  if (S.wroteTo && S.wroteTo.has(email)) return false;
  const words = nameOf(x).split(/\s+/);
  if (words.length >= 2 && words.length <= 3 && words.every((w) => /^\p{Lu}[\p{L}'’.-]*$/u.test(w))) {
    const first = words[0].toLowerCase(), last = words[words.length - 1].toLowerCase().replace(/[^a-z]/g, '');
    if (!orgKey(email).includes(first) && (local.includes(first) || (last.length > 2 && local.includes(last)))) return false;
  }
  return true;
}
// One row per person, and one per company: every address a company writes from is gathered under it.
function entries(list) {
  const map = new Map();
  for (const x of [...list].sort((a, b) => (b.messages || 0) - (a.messages || 0))) {
    const company = isCompany(x), key = company && !FREE_RE.test(x.email) ? 'co:' + orgKey(x.email) : x.email.toLowerCase();
    const e = map.get(key);
    if (e) { e.more.push(x.email); e.messages += x.messages || 0; e.favorite = e.favorite || x.favorite; e.vip = e.vip || x.vip; continue; }
    const o = company ? orgKey(x.email) : '';
    map.set(key, { x, more: [], messages: x.messages || 0, company, favorite: !!x.favorite, vip: !!x.vip, name: company && !x.custom_name && !FREE_RE.test(x.email) ? BRAND_NAME[o] || o.charAt(0).toUpperCase() + o.slice(1) : nameOf(x) });
  }
  return [...map.values()].sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
}
// People listed twice under the same name, to merge with one click.
const duplicates = (list) => { const by = new Map(); for (const e of list) if (!e.company && /\s/.test(e.name)) by.set(e.name.toLowerCase(), [...(by.get(e.name.toLowerCase()) || []), e]); return [...by.values()].filter((g) => g.length > 1); };
const tick = (email, name) => { const b = R.brandOf(email, null, name); return b && b.verified ? `<span class="vtick" title="Verified sender: ${esc(b.domain)}">${ic('check', 'xs')}</span>` : ''; };

// ----- Import and export (CSV or vCard) -----
const download = (name, type, text) => { const url = URL.createObjectURL(new Blob([text], { type })); const a = document.createElement('a'); a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 30000); };
// A leading =, +, - or @ would run as a formula in a spreadsheet.
const cell = (v) => '"' + String(v || '').replace(/^[=+\-@\t\r]/, "'$&").replace(/"/g, '""') + '"';
function exportContacts(kind) {
  const list = (S.contacts || []).filter((x) => !x.hidden);
  if (kind === 'csv') return download('letter-contacts.csv', 'text/csv', ['Name,Email,Groups,Favorite,VIP', ...list.map((x) => [cell(nameOf(x) === x.email ? '' : nameOf(x)), cell(x.email), cell((x.groups || []).join('; ')), x.favorite ? 'yes' : '', x.vip ? 'yes' : ''].join(','))].join('\r\n'));
  const v = (s) => String(s || '').replace(/([\\,;])/g, '\\$1').replace(/\r?\n/g, ' ');
  download('letter-contacts.vcf', 'text/vcard', list.map((x) => `BEGIN:VCARD\r\nVERSION:3.0\r\nFN:${v(nameOf(x))}\r\nEMAIL:${x.email}\r\n${(x.groups || []).length ? 'CATEGORIES:' + x.groups.map(v).join(',') + '\r\n' : ''}END:VCARD`).join('\r\n'));
}
R.exportContacts = exportContacts;
function parseContacts(text) {
  const out = [], ok = /^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]{2,}$/;
  if (/BEGIN:VCARD/i.test(text)) {
    for (const card of text.replace(/\r\n[ \t]/g, '').split(/END:VCARD/i)) { const n = (/^FN[^:]*:(.*)$/mi.exec(card) || [])[1]; for (const m of card.matchAll(/^(?:item\d+\.)?EMAIL[^:]*:(.*)$/gmi)) out.push({ name: (n || '').replace(/\\([\\,;])/g, '$1').trim(), email: m[1].trim().toLowerCase() }); }
  } else {
    const rows = []; let row = [''], quoted = false;
    for (let i = 0; i < text.length; i++) { const c = text[i];
      if (quoted) { if (c === '"' && text[i + 1] === '"') { row[row.length - 1] += '"'; i++; } else if (c === '"') quoted = false; else row[row.length - 1] += c; }
      else if (c === '"') quoted = true; else if (c === ',') row.push(''); else if (c === '\n') { rows.push(row); row = ['']; } else if (c !== '\r') row[row.length - 1] += c; }
    rows.push(row);
    const head = (rows[0] || []).map((h) => h.toLowerCase()), at = head.findIndex((h) => /e-?mail/.test(h)), first = head.findIndex((h) => /^(first|given)/.test(h)), last = head.findIndex((h) => /^(last|family)/.test(h)), nm = head.findIndex((h) => /^(name|display name|full name)$/.test(h));
    for (const r of rows.slice(at >= 0 ? 1 : 0)) { const email = String(at >= 0 ? r[at] : r.find((c) => ok.test(c.trim())) || '').trim().toLowerCase(); const name = nm >= 0 ? r[nm] : first >= 0 ? `${r[first]} ${r[last] || ''}` : ''; out.push({ name: String(name || '').trim(), email }); }
  }
  return [...new Map(out.filter((x) => ok.test(x.email)).map((x) => [x.email, x])).values()].slice(0, 2000);
}
function importContacts() {
  const inp = document.createElement('input'); inp.type = 'file'; inp.accept = '.csv,.vcf,text/csv,text/vcard';
  inp.onchange = async () => {
    const f = inp.files[0]; if (!f) return;
    if (f.size > 5e6) return toast('That file is over 5 MB', { err: true });
    const list = parseContacts(await f.text());
    if (!list.length) return toast('No email addresses found in that file', { err: true });
    try { for (const c of list) await R.D.saveContact({ email: c.email, ...(c.name ? { custom_name: c.name } : {}), hidden: false }); await loadContacts(); toast(`Imported ${list.length} contact${list.length === 1 ? '' : 's'}`, { icon: 'contact' }); R.rerender(); }
    catch (e) { fail(e, 'Couldn’t import those'); }
  };
  inp.click();
}

async function contactsView(c) {
  R.title = 'Contacts';
  const acct = S.accounts.find((a) => a.id === (R.MAIL && R.MAIL.account));
  R.renderToolbar('Contacts', `<button class="btn sm ghost" data-cx="io" aria-haspopup="menu">${ic('download', 'sm')}<span>Import / export</span></button><button class="btn sm outline" data-cx="new">${ic('plus', 'sm')}<span>New contact</span></button>`, { q: CX.q, ph: 'Search', onSearch: (v) => { CX.q = v.trim().toLowerCase(); CX.limit = 150; draw(); }, sub: acct ? acct.email : S.accounts.length > 1 ? 'All accounts' : '' });
  const skel = () => Array.from({ length: 8 }, () => `<div class="cx-row"><span class="av s36 sk"></span><span class="t"><span class="sk sk-line" style="width:50%"></span></span></div>`).join('');
  // Placeholders only the first time: after that the list is there at once and refreshes behind.
  const have = !!S.contacts;
  c.innerHTML = `<div class="cx"><div class="cx-list"><div class="cx-head"></div><div class="cx-scroll" aria-label="Contacts">${have ? '' : skel()}</div></div><div class="cx-detail"></div></div>`;
  let only = null;
  const draw = () => {
    if (R.route.name !== 'contacts') return;
    const all = (S.contacts || []).filter((x) => !x.hidden && (!only || only.has(x.email)));
    const match = all.filter((x) => !CX.q || (x.email + ' ' + (x.custom_name || '') + ' ' + (x.name || '') + ' ' + (x.groups || []).join(' ')).toLowerCase().includes(CX.q));
    const autos = match.filter(isAuto);
    const every = entries(CX.auto || CX.q ? match : match.filter((x) => !isAuto(x)));
    const groups = [...new Set(all.flatMap((x) => x.groups || []))].sort();
    if (CX.tab.startsWith('g:') && !groups.includes(CX.tab.slice(2))) CX.tab = 'all';
    const inTab = (e) => CX.tab === 'all' || (CX.tab === 'fav' ? e.favorite : CX.tab === 'vip' ? e.vip : [e.x.email, ...e.more].some((m) => ((S.contactMap[m] || {}).groups || []).includes(CX.tab.slice(2))));
    const list = every.filter(inTab), people = list.filter((e) => !e.company), companies = list.filter((e) => e.company);
    const head = c.querySelector('.cx-head'), box = c.querySelector('.cx-scroll'); if (!box) return;
    const chip = (k, l) => `<button class="ai-chip ${CX.tab === k ? 'on' : ''}" data-cx="tab" data-v="${esc(k)}" aria-pressed="${CX.tab === k}">${esc(l)}</button>`;
    head.innerHTML = `<div class="ai-chips">${chip('all', 'All') + chip('fav', 'Favorites') + chip('vip', 'VIP') + groups.map((g) => chip('g:' + g, g)).join('')}</div>
      <p class="cx-count">${every.filter((e) => !e.company).length} people and ${every.filter((e) => e.company).length} companies. A company’s addresses are combined.${autos.length && !CX.q ? ` ${autos.length} automated addresses (no-reply, alerts) are ${CX.auto ? 'included' : 'left out'} · <button class="link" data-cx="auto">${CX.auto ? 'Hide' : 'Show'} them</button>` : ''}</p>`;
    const rowOf = (e) => `<button class="cx-row ${CX.sel === e.x.email ? 'sel' : ''}" data-cx-open="${esc(e.x.email)}">${R.personAv(e.name, e.x.email, 's36')}<span class="t"><span class="nm"><b>${esc(e.name)}</b>${tick(e.x.email, e.name)}${e.vip ? '<i class="cx-vip">VIP</i>' : ''}${e.favorite ? `<i class="on-star">${ic('star', 'xs filled')}</i>` : ''}</span><span class="em">${esc(e.x.email)}${e.more.length ? ` · ${e.more.length} more` : ''}</span></span></button>`;
    const group = (title, xs, n) => xs.length ? `<div class="grp">${title} <span>${n}</span></div>${xs.map(rowOf).join('')}` : '';
    const dups = CX.tab === 'all' && !CX.q ? duplicates(people) : [];
    const shown = people.slice(0, CX.limit), rest = companies.slice(0, Math.max(0, CX.limit - shown.length));
    box.innerHTML = (dups.length ? `<div class="grp">Possible duplicates <span>${dups.length}</span></div>${dups.slice(0, 5).map((g) => `<div class="cx-dup"><span class="t"><b>${esc(g[0].name)}</b><span>${esc(g.map((e) => e.x.email).join(', '))}</span></span><button class="btn sm outline" data-cx="dedupe" data-v="${esc(g.map((e) => e.x.email).join(' '))}">Merge</button></div>`).join('')}` : '')
      + (list.length ? group('People', shown, people.length) + group('Companies', rest, companies.length) + (list.length > CX.limit ? `<div class="mx-more"><button class="link" data-cx="more">Show more (${list.length - CX.limit} more)</button></div>` : '')
        : `<div class="mx-empty">${R.emptyHtml('contact', CX.q ? 'No matches' : CX.tab === 'fav' ? 'No favorites yet' : CX.tab === 'vip' ? 'No VIPs yet' : CX.tab !== 'all' ? 'Nobody in this group yet' : 'No contacts yet', CX.q ? 'Try another name or address.' : CX.tab === 'fav' ? 'Open a contact and press the star.' : CX.tab === 'vip' ? 'Open a contact and press VIP.' : CX.tab !== 'all' ? 'Open a contact to add it here.' : 'People you email with appear here, with the names their providers send.')}</div>`);
    c.querySelector('.cx').classList.toggle('open', !!CX.sel);
    detail(every);
  };
  const detail = async (every) => {
    const box = c.querySelector('.cx-detail'); const x = (S.contacts || []).find((y) => y.email === CX.sel);
    if (!x) { box._k = ''; box.innerHTML = `<div class="rd-empty" style="height:100%">${R.emptyHtml('contact', 'Choose a contact', 'See their recent conversations, rename them, or write to them.')}</div>`; return; }
    const e = every.find((y) => y.x.email === x.email) || { name: nameOf(x), more: [] };
    const nm = e.name, emails = [x.email, ...e.more];
    const key = JSON.stringify([x, nm, emails]); if (box._k === key) return; box._k = key;
    const blocked = (S.senders || []).some((s) => s.kind === 'block' && s.address === x.email);
    const btn = (k, icon, label, cls = 'outline') => `<button class="btn ${cls} sm" data-cx="${k}">${ic(icon, 'sm')}${label}</button>`;
    box.innerHTML = `<div class="cx-card"><button class="icon-btn rd-back" data-cx="back" aria-label="Back" style="display:none">${ic('chevL')}</button><div class="cx-top">${R.personAv(nm, x.email, 's56')}<div><h2>${esc(nm)}${tick(x.email, nm)}</h2><div class="em">${emails.slice(0, 8).map(esc).join('<br>')}${emails.length > 8 ? `<br>and ${emails.length - 8} more` : ''}${x.custom_name && x.name && x.name !== x.custom_name ? `<br>their name: ${esc(x.name)}` : ''}</div></div></div>
      <div class="cx-acts">${btn('write', 'pen', 'Write', 'primary')}${btn('fav', 'star', x.favorite ? 'Unfavorite' : 'Favorite')}${btn('vip', 'bell', x.vip ? 'Remove VIP' : 'VIP')}${btn('group', 'people', 'Groups')}${btn('rename', 'pencil', 'Rename')}${R.P3 ? btn('merge', 'people', 'Merge with…') : ''}${btn('block', 'ban', blocked ? 'Unblock' : 'Block')}${btn('delete', 'trash', 'Delete', 'ghost')}${btn('search', 'search', 'All mail', 'ghost')}</div>
      ${(x.groups || []).length ? `<p class="muted" style="font-size:12.5px;margin:-14px 0 8px">In ${esc(x.groups.join(', '))}</p>` : ''}
      <div class="cx-sec">Recent conversations</div><div data-cx-threads>${Array.from({ length: 4 }, () => '<div class="cx-th"><span class="sk sk-line" style="width:70%"></span></div>').join('')}</div></div>`;
    try {
      const inAcct = (qy) => (acct ? qy.eq('account_id', acct.id) : qy);
      const rows = R.demo ? R.MAIL.list.filter((m) => emails.includes(m.from_email) || (m.to_addrs || []).some((t) => emails.includes(t.email))).slice(0, 12) : await q(inAcct(sb.from('mail_messages').select('id,subject,received_at,folder,from_email')).or(emails.slice(0, 20).flatMap((a) => [`from_email.eq.${JSON.stringify(a)}`, `to_addrs.cs.${JSON.stringify(JSON.stringify([{ email: a }]))}`]).join(',')).neq('folder', 'trash').order('received_at', { ascending: false }).limit(12));
      const tb = box.querySelector('[data-cx-threads]'); if (!tb || box._k !== key) return;
      tb.innerHTML = rows.length ? rows.map((m) => `<button class="cx-th" data-cx-msg="${m.id}" data-folder="${m.folder}">${ic(m.folder === 'sent' ? 'send' : 'mail', 'sm')}<span class="s">${esc(m.subject || '(no subject)')}</span><time>${esc(R.when(m.received_at))}</time></button>`).join('') : '<p class="muted" style="font-size:13px">No conversations in the last 60 days.</p>';
    } catch (er) { const tb = box.querySelector('[data-cx-threads]'); if (tb) tb.innerHTML = `<p class="muted">${esc(errMsg(er))}</p>`; }
  };
  const save = async (x, patch, said) => {
    const was = Object.fromEntries(Object.keys(patch).map((k) => [k, x[k]]));
    Object.assign(x, patch); draw();
    try { await R.D.saveContact({ email: x.email, ...patch }); if (said) toast(said, { undo: async () => { Object.assign(x, was); draw(); try { await R.D.saveContact({ email: x.email, ...was }); } catch (er) { fail(er, 'Couldn’t undo'); } } }); }
    catch (er) { Object.assign(x, was); draw(); fail(er, 'Couldn’t save that'); }
  };
  // Folding one address into another keeps it findable and can be undone.
  const merge = async (into, others) => {
    try {
      for (const y of others) await R.D.mergeContact(y.id, into.id);
      await R.D.saveContact({ email: into.email, messages: (into.messages || 0) + others.reduce((n, y) => n + (y.messages || 0), 0) });
      await loadContacts(); draw();
      toast(`Merged into ${nameOf(into)}`, async () => { for (const y of others) await R.D.mergeContact(y.id, null); await loadContacts(); draw(); });
    } catch (er) { fail(er, 'Couldn’t merge'); }
  };
  c.onclick = async (e) => {
    const o = e.target.closest('[data-cx-open]'); if (o) { CX.sel = o.dataset.cxOpen; return draw(); }
    const mm = e.target.closest('[data-cx-msg]'); if (mm) return R.go(`${mm.dataset.folder === 'inbox' ? 'inbox' : mm.dataset.folder}/${mm.dataset.cxMsg}`);
    const b = e.target.closest('[data-cx]'); if (!b) return;
    const x = (S.contacts || []).find((y) => y.email === CX.sel);
    const k = b.dataset.cx;
    if (k === 'auto') { CX.auto = !CX.auto; return draw(); }
    if (k === 'more') { CX.limit += 100; return draw(); }
    if (k === 'tab') { CX.tab = b.dataset.v; return draw(); }
    if (k === 'dedupe') { const list = b.dataset.v.split(' ').map((a) => S.contactMap[a]).filter(Boolean).sort((p, q2) => (q2.messages || 0) - (p.messages || 0)); return merge(list[0], list.slice(1)); }
    if (k === 'back') { CX.sel = null; return draw(); }
    if (k === 'write') return R.compose({ to: [{ name: x.custom_name || x.name || '', email: x.email }] });
    if (k === 'search') return R.showMail({ folder: 'inbox', account: (R.MAIL || {}).account || null, label: null, q: 'from:' + x.email });
    if (k === 'fav') return save(x, { favorite: !x.favorite }, x.favorite ? 'Removed from favorites' : 'Added to favorites');
    if (k === 'vip') return save(x, { vip: !x.vip }, x.vip ? 'No longer VIP' : 'VIP: marked in your list, and always notifies');
    if (k === 'delete') { CX.sel = null; return save(x, { hidden: true }, `${nameOf(x)} removed from Contacts. Their mail stays.`); }
    if (k === 'block') { const blocked = (S.senders || []).some((s) => s.kind === 'block' && s.address === x.email); if (blocked) { await X.unblock(x.email); box_reset(); return draw(); } return R.confirmDialog({ title: `Block ${x.email}?`, ok: 'Block', text: 'Their Inbox mail moves to Spam and future mail goes there too. You can unblock them any time.', run: async () => { await X.block(x.email); box_reset(); draw(); } }); }
    if (k === 'group') {
      const names = [...new Set((S.contacts || []).flatMap((y) => y.groups || []))].sort(), mine = x.groups || [];
      return openMenu(b, [{ head: 'Groups' }, ...names.map((g) => ({ label: g, check: mine.includes(g), run: () => save(x, { groups: mine.includes(g) ? mine.filter((n) => n !== g) : [...mine, g] }) })), { sep: 1 }, { label: 'New group…', icon: 'plus', run: () => openDialog({ title: 'New group', body: '<input class="inp" id="gp" maxlength="40" placeholder="Group name" aria-label="Group name">', foot: '<button class="btn ghost" data-cancel>Cancel</button><button class="btn primary" data-ok>Add</button>', onMount: (dl, close) => { setTimeout(() => dl.querySelector('#gp').focus(), 30); dl.querySelector('[data-ok]').onclick = () => { const v = dl.querySelector('#gp').value.trim(); if (!v) return; close(); save(x, { groups: [...new Set([...mine, v])] }, `Added to ${v}`); }; } }) }]);
    }
    if (k === 'rename') return openDialog({ title: 'Rename contact', body: `<div class="field"><label for="rn">Name in Letter</label><input class="inp" id="rn" value="${esc(x.custom_name || x.name || '')}"></div><p class="dlg-note">${x.name ? `Their provider calls them “${esc(x.name)}”. ` : ''}Leave empty to use the provider’s name.</p>`, foot: '<button class="btn ghost" data-cancel>Cancel</button><button class="btn primary" data-ok>Save</button>',
      onMount: (dl, close) => { dl.querySelector('[data-ok]').onclick = () => { const v = dl.querySelector('#rn').value.trim(); close(); save(x, { custom_name: v || null }, 'Contact renamed'); }; } });
    if (k === 'merge') return openMenu(b, (S.contacts || []).filter((y) => y.email !== x.email && !y.hidden).slice(0, 300).map((y) => ({ label: nameOf(y), sub: y.email, run: () => merge(x, [y]) })), { filter: 'Find a contact…' });
  };
  const box_reset = () => { const d = c.querySelector('.cx-detail'); if (d) d._k = ''; };
  $('#toolbar').onclick = (e) => {
    const b = e.target.closest('[data-cx]'); if (!b || R.route.name !== 'contacts') return;
    if (b.dataset.cx === 'new') return X.addContact('', '');
    if (b.dataset.cx === 'io') return openMenu(b, [{ label: 'Import CSV or vCard…', icon: 'plus', run: importContacts }, { sep: 1 }, { label: 'Export as CSV', icon: 'download', run: () => exportContacts('csv') }, { label: 'Export as vCard', icon: 'download', run: () => exportContacts('vcf') }]);
  };
  if (have) draw();
  const [, emails] = await Promise.all([loadContacts(), acct && R.D.accountEmails && R.P4 ? R.D.accountEmails(acct.id).catch(() => null) : null]);
  if (emails) only = new Set(emails);
  draw();
}
R.addRoute(/^contacts$/, 'contacts', (c) => { contactsView(c); });
})();

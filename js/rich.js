/* Letter — formatting for what you write: the signature editor in Settings and the message itself.
   One toolbar (font, size, bold, italic, underline, strike, colour, lists, alignment, link, picture, clear), and one
   cleaner so only plain formatting is ever saved or sent. */
(() => {
'use strict';
const R = window.R;
const { esc, ic, openMenu, openDialog } = R;
const SIZES = [['2', 'Small'], ['3', 'Normal'], ['5', 'Large'], ['6', 'Huge']];
const FONTS = [['Arial, sans-serif', 'Sans serif'], ['Georgia, serif', 'Serif'], ['Courier New, monospace', 'Fixed width']];
const COLORS = [['#222222', 'Default (black)'], ['#6b6b6b', 'Grey'], ['#1d6fd8', 'Blue'], ['#1f8a4c', 'Green'], ['#c2362b', 'Red'], ['#d9730d', 'Orange'], ['#7b4bd6', 'Purple']];
const HIGHLIGHTS = [['#fff1a8', 'Yellow'], ['#c9f2c7', 'Green'], ['#c4e4ff', 'Blue'], ['#ffd3e2', 'Pink'], ['#ffdcb3', 'Orange'], ['#e4d6ff', 'Purple']];
const INKS = [['#222222', 'Default'], ['#6b6b6b', 'Grey'], ['#c2362b', 'Red'], ['#d9730d', 'Orange'], ['#b08900', 'Gold'], ['#1f8a4c', 'Green'], ['#0d8a8a', 'Teal'], ['#1d6fd8', 'Blue'], ['#7b4bd6', 'Purple'], ['#c43d86', 'Pink']];
const ALIGN = [['justifyLeft', 'Align left', 'alignLeft'], ['justifyCenter', 'Center', 'alignCenter'], ['justifyRight', 'Align right', 'alignRight'], ['justifyFull', 'Justify', 'alignJustify']];
const btn = (k, label, inner, cls = '') => `<button type="button" class="rt-b ${cls}" data-rt="${k}" data-tip="${label}" data-tip-up aria-label="${label}">${inner}</button>`;
const toolbar = () => `<div class="rt-bar" role="toolbar" aria-label="Formatting">
  <div class="rt-g">${btn('font', 'Font', `<span class="rt-v" data-rtv="font">Sans serif</span>${ic('chevD', 'xs')}`, 'rt-pick rt-font')}${btn('size', 'Text size', `<span class="rt-v" data-rtv="size">Normal</span>${ic('chevD', 'xs')}`, 'rt-pick')}</div>
  <div class="rt-g">${btn('bold', 'Bold', ic('bold', 'sm'))}${btn('italic', 'Italic', ic('italic', 'sm'))}${btn('underline', 'Underline', '<span class="rt-t" style="text-decoration:underline">U</span>')}${btn('strikeThrough', 'Strikethrough', '<span class="rt-t" style="text-decoration:line-through">S</span>')}</div>
  <div class="rt-g">${btn('color', 'Text color', '<span class="rt-t rt-color">A</span>')}${btn('highlight', 'Highlight', `<span class="rt-mark">${ic('marker', 'sm')}</span>`)}</div>
  <div class="rt-g">${btn('align', 'Alignment', ic('alignLeft', 'sm'))}${btn('insertUnorderedList', 'Bulleted list', ic('ulist', 'sm'))}${btn('insertOrderedList', 'Numbered list', ic('olist', 'sm'))}</div>
  <div class="rt-g">${btn('link', 'Link', ic('link', 'sm'))}${btn('image', 'Insert picture', ic('image', 'sm'))}${btn('clear', 'Clear formatting', ic('eraser', 'sm'))}</div>
</div>`;

const MOD = /Mac|iP(hone|ad)/.test(navigator.platform) ? '⌘' : 'Ctrl+';
// The message's own bar: one row. What doesn't fit moves into the chevron at the end.
const cbtn = (k, tip, inner, cls = '') => `<button type="button" class="rt-b ${cls}" data-rt="${k}" data-tip="${tip}" data-tip-up aria-label="${tip.split('  ')[0]}">${inner}</button>`;
const composeBar = () => `<div class="rt-bar one" role="toolbar" aria-label="Formatting">
  <div class="rt-g">${cbtn('font', 'Font', `<span class="rt-v" data-rtv="font">Sans serif</span>${ic('chevD', 'xs')}`, 'rt-pick rt-font')}${cbtn('size', 'Text size', `<span class="rt-t rt-size">T<small>T</small></span>${ic('chevD', 'xs')}`, 'rt-pick')}</div>
  <div class="rt-g">${cbtn('bold', `Bold  ${MOD}B`, ic('bold', 'sm'))}${cbtn('italic', `Italic  ${MOD}I`, ic('italic', 'sm'))}${cbtn('underline', `Underline  ${MOD}U`, '<span class="rt-t" style="text-decoration:underline">U</span>')}${cbtn('strikeThrough', `Strikethrough  ${MOD}Shift+X`, '<span class="rt-t" style="text-decoration:line-through">S</span>')}</div>
  <div class="rt-g">${cbtn('color', 'Text color', '<span class="rt-t rt-color">A</span>')}${cbtn('highlight', 'Highlight', `<span class="rt-mark">${ic('marker', 'sm')}</span>`)}</div>
  <div class="rt-g">${cbtn('align', 'Alignment', ic('alignLeft', 'sm'))}${cbtn('insertOrderedList', `Numbered list  ${MOD}Shift+7`, ic('olist', 'sm'))}${cbtn('insertUnorderedList', `Bulleted list  ${MOD}Shift+8`, ic('ulist', 'sm'))}</div>
  <div class="rt-g">${cbtn('outdent', `Indent less  ${MOD}[`, ic('outdent', 'sm'))}${cbtn('indent', `Indent more  ${MOD}]`, ic('indent', 'sm'))}${cbtn('quote', `Quote  ${MOD}Shift+9`, ic('quote', 'sm'))}${cbtn('clear', `Remove formatting  ${MOD}\\`, ic('eraser', 'sm'))}</div>
  <div class="rt-g">${cbtn('more', 'More formatting', ic('chevD', 'xs'), 'rt-over')}</div>
</div>`;
// What gives way first when the sheet is narrow.
const GIVE = ['quote', 'outdent', 'indent', 'highlight', 'strikeThrough', 'clear', 'insertOrderedList', 'insertUnorderedList', 'align', 'size', 'color'];
function fit(bar) {
  if (!bar.clientWidth) return;
  const all = [...bar.querySelectorAll('[data-rt]')];
  all.forEach((b) => { b.hidden = false; });
  bar.querySelectorAll('.rt-g').forEach((g) => { g.hidden = false; });
  const over = bar.querySelector('.rt-over'); over.parentElement.hidden = true;
  if (bar.scrollWidth <= bar.clientWidth) return;
  over.parentElement.hidden = false;
  for (const k of GIVE) {
    if (bar.scrollWidth <= bar.clientWidth) break;
    const b = bar.querySelector(`[data-rt="${k}"]`); if (!b) continue;
    b.hidden = true; if ([...b.parentElement.children].every((x) => x.hidden)) b.parentElement.hidden = true;
  }
}
const MORE = [['strikeThrough', 'Strikethrough', ''], ['highlight', 'Highlight…', 'marker'], ['size', 'Text size…', 'text'], ['color', 'Text color…', 'text'], ['align', 'Alignment…', 'alignLeft'], ['insertOrderedList', 'Numbered list', 'olist'], ['insertUnorderedList', 'Bulleted list', 'ulist'], ['outdent', 'Indent less', 'outdent'], ['indent', 'Indent more', 'indent'], ['quote', 'Quote', 'quote'], ['clear', 'Remove formatting', 'eraser']];
// The blockquote around the cursor: one of yours (a quote or an indent), never the quoted original.
function blockAt(editor) {
  const n = getSelection().anchorNode, el = n && (n.nodeType === 1 ? n : n.parentElement), q = el && el.closest('blockquote');
  return q && editor.contains(q) && q !== editor && !q.getAttribute('type') ? q : null;
}
const isIndent = (q) => !!q && /none/.test(q.style.border || q.style.borderStyle);
const QUOTE_CSS = 'margin: 0 0 0 4px; border-left: 2px solid #c8c5bd; padding-left: 12px';

// ---------- Emoji ----------
const EMOJI = '😀 grin happy|😃 smile|😄 laugh|😁 beam|😂 joy tears|🙂 slight smile|😉 wink|😊 blush|😍 love eyes|😘 kiss|😎 cool|🤔 thinking|😅 sweat relief|😬 grimace|🙃 upside down|😴 sleep tired|😢 cry sad|😭 sob|😮 wow surprised|😡 angry|🥳 party celebrate|🤗 hug|🤝 handshake deal|👍 thumbs up yes|👎 thumbs down no|👌 ok|🙌 hooray raise|👏 clap|🙏 thanks please|👋 wave hello bye|💪 strong|🤞 fingers crossed luck|✌️ peace|👀 eyes look|❤️ heart love|🧡 orange heart|💛 yellow heart|💚 green heart|💙 blue heart|💜 purple heart|💔 broken heart|✨ sparkles|🔥 fire|🎉 tada party|🎊 confetti|🎂 cake birthday|🎁 gift present|🌟 star|⭐ star|✅ check done|✔️ tick|❌ cross no|❗ exclamation important|❓ question|⚠️ warning|💯 hundred|💡 idea|📌 pin|📎 clip attach|📅 calendar date|⏰ alarm time|📞 phone call|✉️ mail letter|📦 package delivery|🚚 truck shipping|✈️ plane flight travel|🚗 car|🏠 home|🏢 office|💻 laptop computer|📱 mobile phone|💰 money|📈 chart up growth|🚀 rocket launch|🎯 target goal|🏊 swim|🏃 run|☕ coffee|🍕 pizza|🍽️ dinner meal|🥂 cheers toast|🌞 sun|🌧️ rain|❄️ snow cold|🎄 christmas tree|🎃 halloween pumpkin|🌸 flower blossom|🌍 world earth|🐶 dog|🐱 cat|🎵 music|📷 camera photo|🔒 lock|🔗 link|➡️ right arrow|👇 down point|👉 right point'.split('|').map((x) => [x.slice(0, x.indexOf(' ')), x.slice(x.indexOf(' ') + 1)]);
function emoji(at, editor, changed) {
  const back = holder(editor);
  const p = openPop(at, 'rt-emoji', '<input type="search" class="rt-find" placeholder="Search emoji" aria-label="Search emoji" autocomplete="off" spellcheck="false"><div class="rt-egrid"></div>');
  if (!p) return;
  const find = p.el.querySelector('.rt-find'), grid = p.el.querySelector('.rt-egrid');
  const paint = () => { const q = find.value.trim().toLowerCase(); grid.innerHTML = EMOJI.filter(([, n]) => !q || n.includes(q)).map(([e, n]) => `<button type="button" title="${n}" aria-label="${n}">${e}</button>`).join('') || '<div class="rt-note">No emoji match.</div>'; p.place(); };
  grid.onclick = (e) => { const b = e.target.closest('button'); if (!b) return; closePop(); back(); document.execCommand('insertText', false, b.textContent); changed(); };
  find.oninput = paint; p.el.addEventListener('keydown', (e) => e.stopPropagation());
  find.onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); const b = grid.querySelector('button'); if (b) b.click(); } };
  paint(); find.focus({ preventScroll: true });
}

// ---------- Fonts: three that every mail app has, plus Google Fonts ----------
const CAT = ['Arial, sans-serif', 'Georgia, serif', 'Arial, sans-serif', 'cursive', 'Courier New, monospace'];
const FONT_KEY = 'letter.fonts.v1';
let fontList = null, fontAsk = null;   // [name, category, flags, first weight]
try { const c = JSON.parse(localStorage.getItem(FONT_KEY) || 'null'); if (c && Date.now() - c.at < 7 * 86400000) fontList = c.fonts; } catch (e) {}
function loadList() {
  if (fontList) return Promise.resolve({ fonts: fontList });
  return fontAsk || (fontAsk = R.fontsApi().then((r) => {
    if (r.fonts) { fontList = r.fonts; if (!R.demo) try { localStorage.setItem(FONT_KEY, JSON.stringify({ at: Date.now(), fonts: fontList })); } catch (e) {} }
    return r;
  }).finally(() => { fontAsk = null; }));
}
const firstFamily = (v) => String(v || '').split(',')[0].replace(/["']/g, '').trim();
const SYSTEM = /^(arial|helvetica|georgia|courier new|times new roman|times|verdana|tahoma|trebuchet ms|sans-serif|serif|monospace|cursive|inherit|system-ui|-apple-system|segoe ui|)$/i;
const loaded = new Map();
// Fetches one Google font through the CSS2 API (no key), in the weights it really has.
function useFont(name) {
  if (SYSTEM.test(name) || !/^[\w ]+$/.test(name)) return;
  const f = fontList && fontList.find((x) => x[0] === name);
  if (fontList && !f) return;
  const flags = f ? f[2] : 1;
  const tuples = [[1, '0,400'], [2, '0,700'], [4, '1,400'], [8, '1,700']].filter(([bit]) => flags & bit).map(([, t]) => t);
  const axis = !f ? '' : !(flags & 1) ? `:wght@${f[3]}` : tuples.length > 1 ? `:ital,wght@${tuples.join(';')}` : '';
  if (loaded.has(name) && (loaded.get(name) || !f)) return;
  loaded.set(name, !!f);
  const l = document.createElement('link'); l.rel = 'stylesheet';
  l.href = `https://fonts.googleapis.com/css2?family=${encodeURIComponent(name).replace(/%20/g, '+')}${axis}&display=swap`;
  document.head.appendChild(l);
}
// Text already written in a Google font (a draft, a signature) is shown in it.
function loadFaces(root) {
  const names = new Set();
  root.querySelectorAll('font[face], [style*="font-family"]').forEach((el) => names.add(firstFamily(el.getAttribute('face') || el.style.fontFamily)));
  names.forEach((n) => { if (!SYSTEM.test(n)) loadList().catch(() => {}).then(() => useFont(n)); });
}

// ---------- The small panels under the toolbar (fonts, colors) ----------
let pop = null;
function closePop() { if (!pop) return; const p = pop; pop = null; p.el.remove(); p.at.removeAttribute('aria-expanded'); removeEventListener('pointerdown', p.out, true); removeEventListener('keydown', p.esc, true); removeEventListener('resize', closePop); }
function openPop(at, cls, html) {
  const same = pop && pop.at === at; closePop(); if (same) return null;
  R.menu.close();
  const el = document.createElement('div'); el.className = 'rt-pop ' + cls; el.innerHTML = html; document.body.appendChild(el);
  at.setAttribute('aria-expanded', 'true');
  const out = (e) => { if (!el.contains(e.target) && !at.contains(e.target)) closePop(); };
  const escKey = (e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closePop(); } };
  pop = { el, at, out, esc: escKey };
  addEventListener('pointerdown', out, true); addEventListener('keydown', escKey, true); addEventListener('resize', closePop);
  // Above the toolbar when there is room, otherwise below, never off the screen.
  const place = () => { const r = at.getBoundingClientRect(), h = el.offsetHeight, w = el.offsetWidth; el.style.left = Math.round(Math.max(8, Math.min(innerWidth - w - 8, r.left))) + 'px'; el.style.top = Math.round(r.top - h - 6 >= 8 ? r.top - h - 6 : Math.max(8, Math.min(r.bottom + 6, innerHeight - h - 8))) + 'px'; };
  place();
  return { el, place };
}
function swatches(at, list, none, current, pick) {
  const p = openPop(at, 'rt-swatches', `<div class="rt-grid">${list.map(([v, l]) => `<button type="button" class="rt-sw${current(v) ? ' on' : ''}" style="--c:${v}" data-v="${v}" title="${l}" aria-label="${l}"></button>`).join('')}</div>${none ? `<button type="button" class="rt-none" data-v="">${none}</button>` : ''}`);
  if (!p) return;
  p.el.onmousedown = (e) => e.preventDefault();
  p.el.onclick = (e) => { const b = e.target.closest('[data-v]'); if (!b) return; closePop(); pick(b.dataset.v); };
}
function fontPanel(at, current, pick) {
  const p = openPop(at, 'rt-fonts', `<input type="search" class="rt-find" placeholder="Search fonts" aria-label="Search fonts" autocomplete="off" spellcheck="false"><div class="rt-list" role="listbox" aria-label="Fonts"></div>`);
  if (!p) return;
  const find = p.el.querySelector('.rt-find'), list = p.el.querySelector('.rt-list');
  let shown = 60, state = fontList ? {} : { busy: true };
  const row = (name, value, label) => `<button type="button" role="option" class="rt-f${firstFamily(value).toLowerCase() === current ? ' on' : ''}" aria-selected="${firstFamily(value).toLowerCase() === current}" data-v="${esc(value)}" data-face="${esc(name)}" style="font-family:${esc(value)}">${esc(label)}</button>`;
  const see = new IntersectionObserver((es) => es.forEach((e) => { if (e.isIntersecting) { useFont(e.target.dataset.face); see.unobserve(e.target); } }), { root: list, rootMargin: '80px' });
  const paint = () => {
    const q = find.value.trim().toLowerCase();
    const std = FONTS.filter(([, l]) => !q || l.toLowerCase().includes(q));
    const hits = (fontList || []).filter((f) => !q || f[0].toLowerCase().includes(q));
    const note = state.busy ? '<div class="rt-note"><span class="spin sm"></span> Loading Google Fonts…</div>'
      : state.setup ? `<div class="rt-note"><b>Google Fonts isn’t set up yet</b>${state.refused ? 'Google refused the key. Check' : 'Add'} <code>${esc(state.missing)}</code> in Supabase under Edge Functions, Secrets. The three fonts above work as usual.</div>`
      : state.err ? `<div class="rt-note">${esc(state.err)} <button type="button" class="link" data-retry>Try again</button></div>` : '';
    list.innerHTML = (std.length ? '<div class="rt-h">Works everywhere</div>' + std.map(([v, l]) => row(firstFamily(v), v, l)).join('') : '')
      + (hits.length ? '<div class="rt-h">Google Fonts</div>' + hits.slice(0, shown).map((f) => row(f[0], `'${f[0]}', ${CAT[f[1]]}`, f[0])).join('') : '') + note
      + (!std.length && !hits.length && !note ? '<div class="rt-note">No fonts match.</div>' : '')
      + (hits.length ? '<div class="rt-note rt-fine">Mail apps without web fonts show a similar standard font.</div>' : '');
    see.disconnect(); list.querySelectorAll('.rt-f').forEach((b) => see.observe(b));
    p.place();
  };
  const fetchList = () => { state = { busy: true }; paint(); loadList().then((r) => { state = r.setup ? r : {}; }, (e) => { state = { err: e.message || 'Couldn’t load the font list.' }; }).then(() => { if (pop && pop.el === p.el) paint(); }); };
  if (fontList) paint(); else fetchList();
  find.oninput = () => { shown = 60; list.scrollTop = 0; paint(); };
  find.onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); const f = list.querySelector('.rt-f'); if (f) f.click(); } if (e.key === 'ArrowDown') { e.preventDefault(); const f = list.querySelector('.rt-f'); if (f) f.focus(); } };
  list.addEventListener('scroll', () => { if (list.scrollTop + list.clientHeight > list.scrollHeight - 160 && fontList && shown < fontList.length) { const at2 = list.scrollTop; shown += 60; paint(); list.scrollTop = at2; } }, { passive: true });
  list.onkeydown = (e) => { if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return; e.preventDefault(); const all = [...list.querySelectorAll('.rt-f')], i = all.indexOf(document.activeElement) + (e.key === 'ArrowDown' ? 1 : -1); (all[i] || find).focus(); };
  p.el.addEventListener('keydown', (e) => e.stopPropagation());
  list.onclick = (e) => { if (e.target.closest('[data-retry]')) return fetchList(); const b = e.target.closest('.rt-f'); if (!b) return; useFont(b.dataset.face); closePop(); pick(b.dataset.v); };
  find.focus({ preventScroll: true });
}

// Keeps the selection while a menu or a dialog takes the focus, then applies the command to it.
function holder(editor) {
  const sel = getSelection();
  let range = sel.rangeCount && editor.contains(sel.anchorNode) ? sel.getRangeAt(0).cloneRange() : null;
  return () => {
    editor.focus();
    if (!range) { range = document.createRange(); range.selectNodeContents(editor); range.collapse(false); }
    sel.removeAllRanges(); sel.addRange(range);
    return range;
  };
}
const address = (u) => { u = String(u || '').trim(); if (!u) return ''; if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(u)) return 'mailto:' + u; return /^(https?:|mailto:|tel:)/i.test(u) ? u : 'https://' + u; };
function ask(title, label, placeholder, ok, done) {
  openDialog({ title, body: `<div class="field"><label for="rt-u">${label}</label><input class="inp" id="rt-u" placeholder="${placeholder}" autocomplete="off"></div>`, foot: `<button class="btn ghost" data-cancel>Cancel</button><button class="btn primary" data-ok>${ok}</button>`,
    onMount: (dl, close) => { const inp = dl.querySelector('#rt-u'); const go = () => { const u = inp.value.trim(); if (!u) return; close(); done(u); }; dl.querySelector('[data-ok]').onclick = go; inp.onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); go(); } }; } });
}
function link(editor, changed) {
  const back = holder(editor);
  ask('Add a link', 'Web or email address', 'https://', 'Add link', (v) => {
    const u = address(v), range = back();
    if (!range.collapsed) document.execCommand('createLink', false, u); else document.execCommand('insertHTML', false, `<a href="${esc(u)}">${esc(v)}</a>&nbsp;`);
    changed();
  });
}
// A picture from this device (sent inside the message, shrunk to a sensible size) or from a web address.
const shrink = (file) => new Promise((done, no) => {
  const img = new Image(), url = URL.createObjectURL(file);
  img.onload = () => {
    URL.revokeObjectURL(url);
    const k = Math.min(1, 1000 / Math.max(img.width, img.height)), c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(img.width * k)); c.height = Math.max(1, Math.round(img.height * k));
    c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
    done({ src: c.toDataURL(file.type === 'image/jpeg' ? 'image/jpeg' : 'image/png', 0.86), width: Math.min(c.width, 320) });
  };
  img.onerror = () => { URL.revokeObjectURL(url); no(new Error('That file isn’t a picture Letter can read.')); };
  img.src = url;
});
function picture(editor, changed) {
  const back = holder(editor);
  const put = (src, width) => { back(); document.execCommand('insertHTML', false, `<img src="${esc(src)}" alt="" width="${width}" style="max-width:100%">`); changed(); };
  openDialog({ title: 'Add a picture',
    body: '<div class="field"><label for="rt-f">From this device</label><input class="inp" id="rt-f" type="file" accept="image/png,image/jpeg,image/gif,image/webp"></div><div class="field"><label for="rt-u">Or a web address</label><input class="inp" id="rt-u" placeholder="https://" autocomplete="off"></div>',
    foot: '<button class="btn ghost" data-cancel>Cancel</button><button class="btn primary" data-ok disabled>Add picture</button>',
    onMount: (dl, close) => {
      const f = dl.querySelector('#rt-f'), u = dl.querySelector('#rt-u'), ok = dl.querySelector('[data-ok]');
      const check = () => { ok.disabled = !(f.files[0] || u.value.trim()); }; f.onchange = check; u.oninput = check;
      ok.onclick = async () => {
        try {
          if (f.files[0]) { const p = await shrink(f.files[0]); close(); put(p.src, p.width); }
          else { close(); put(address(u.value).replace(/^http:/i, 'https:'), 240); }
        } catch (e) { R.toast(e.message, { err: true }); }
      };
    } });
}
function run(k, at, editor, changed) {
  const back = holder(editor);
  const exec = (cmd, value) => { back(); document.execCommand(cmd, false, value); if (cmd === 'foreColor' || cmd === 'hiliteColor') plain(editor); changed(); };
  // The menus never take the focus, so what you selected stays selected and highlighted while you choose.
  const now = (cmd) => { back(); return String(document.queryCommandValue(cmd) || ''); };
  if (k === 'font') { const cur = firstFamily(now('fontName')).toLowerCase() || 'arial'; return fontPanel(at, cur, (v) => { exec('fontName', v); label(at.closest('.rt-bar'), editor); }); }
  if (k === 'size') { back(); const cur = sizeAt(editor); return openMenu(at, SIZES.map(([v, l]) => ({ label: l, check: cur === v, run: () => { exec('fontSize', v); label(at.closest('.rt-bar'), editor); } })), { keepFocus: true, up: !!at.closest('.one') }); }
  if (k === 'color') { const c = rgb(now('foreColor')) || [0, 0, 0]; const is = (v) => (v === '#222222' ? neutral(`rgb(${c.slice(0, 3).join(',')})`) : String(rgb(v)) === String(c.slice(0, 3))); return swatches(at, INKS, '', is, (v) => exec('foreColor', v || '#222222')); }
  if (k === 'highlight') { const c = rgb(now('backColor')); const is = (v) => !!c && String(rgb(v)) === String(c.slice(0, 3)); return swatches(at, HIGHLIGHTS, 'No highlight', is, (v) => exec('hiliteColor', v || 'transparent')); }
  if (k === 'align') { back(); return openMenu(at, ALIGN.map(([cmd, l, icon]) => ({ label: l, icon, check: document.queryCommandState(cmd), run: () => { exec(cmd); label(at.closest('.rt-bar'), editor); } })), { keepFocus: true, up: !!at.closest('.one') }); }
  if (k === 'link') return link(editor, changed);
  if (k === 'image') return picture(editor, changed);
  if (k === 'clear') {
    exec('removeFormat'); exec('unlink'); exec('justifyLeft');
    for (let i = 0; i < 5 && blockAt(editor); i++) exec('outdent');
    return refresh(at.closest('.rt-bar'), editor);
  }
  if (k === 'quote') {
    back(); const q = blockAt(editor);
    if (q && !isIndent(q)) exec('outdent');
    else { exec('formatBlock', 'blockquote'); const n = blockAt(editor); if (n) { n.setAttribute('style', QUOTE_CSS); changed(); } }
    return refresh(at.closest('.rt-bar'), editor);
  }
  if (k === 'more') {
    const bar = at.closest('.rt-bar'); back();
    const hidden = MORE.filter(([id]) => { const b = bar.querySelector(`[data-rt="${id}"]`); return b && b.hidden; });
    const go = (id) => () => run(id, at, editor, changed);
    return openMenu(at, hidden.map(([id, l, icon]) => ({ label: l, icon: icon || undefined, check: id === 'strikeThrough' && document.queryCommandState(id), run: () => setTimeout(go(id), 0) })), { keepFocus: true, up: true });
  }
  exec(k); refresh(at.closest('.rt-bar'), editor);
}
// The size actually chosen at the cursor. Text with no size of its own is Normal, whatever the box's type size is.
function sizeAt(editor) {
  const sel = getSelection();
  let n = sel.rangeCount ? sel.anchorNode : null;
  if (n && n.nodeType === 1 && n.childNodes[sel.anchorOffset]) n = n.childNodes[sel.anchorOffset];
  while (n && n.nodeType === 3 && !n.parentElement) n = null;
  for (let el = n && (n.nodeType === 1 ? n : n.parentElement); el && el !== editor && editor.contains(el); el = el.parentElement) {
    if (el.getAttribute('size')) return el.getAttribute('size');
    if (el.style.fontSize) return String(document.queryCommandValue('fontSize') || '3');
  }
  return '3';
}
// The font, size and alignment buttons say what the text under the cursor uses.
function label(box, editor) {
  const sel = getSelection();
  if (!box || !sel.anchorNode || !editor.contains(sel.anchorNode)) return;
  const face = firstFamily(document.queryCommandValue('fontName')), std = FONTS.find(([v]) => firstFamily(v).toLowerCase() === face.toLowerCase());
  const known = !face || /^(inter|system-ui|-apple-system)$/i.test(face) ? 'Sans serif' : std ? std[1] : face;
  const set = (k, v) => { const el = box.querySelector(`[data-rtv="${k}"]`); if (el) el.textContent = v; };
  set('font', known);
  set('size', (SIZES.find(([v]) => v === sizeAt(editor)) || [0, 'Normal'])[1]);
  const al = ALIGN.find(([cmd]) => cmd !== 'justifyLeft' && document.queryCommandState(cmd)) || ALIGN[0];
  const b = box.querySelector('[data-rt="align"]'); if (b && b.dataset.al !== al[2]) { b.dataset.al = al[2]; b.innerHTML = ic(al[2], 'sm'); }
}
// Ordinary black or white text is not a color choice: it is taken out, so writing and signatures follow the theme on screen
// and arrive as normal black text. Colors you picked (blue, red…) stay.
const rgb = (v) => { const d = document.createElement('i'); d.style.color = v; const m = d.style.color.match(/\d+(\.\d+)?/g); if (m) return m.map(Number); const h = /^#?([0-9a-f]{6})$/i.exec(String(v).trim()); return h ? [0, 2, 4].map((i) => parseInt(h[1].slice(i, i + 2), 16)) : /^black$/i.test(v) ? [0, 0, 0] : /^white$/i.test(v) ? [255, 255, 255] : null; };
const neutral = (v) => { const c = v && rgb(v); if (!c || Math.max(...c.slice(0, 3)) - Math.min(...c.slice(0, 3)) > 24) return false; const l = (c[0] + c[1] + c[2]) / 3; return l < 60 || l > 195; };
function plain(root) {
  root.querySelectorAll('[style], font[color]').forEach((el) => {
    if (el.closest('blockquote[type], .gmail_quote')) return;
    // Light text on a colored button or banner is a design, not a theme color.
    for (let p = el; p && p !== root; p = p.parentElement) if (p.style.backgroundColor && !neutral(p.style.backgroundColor) && p.style.backgroundColor !== 'transparent') return;
    if (neutral(el.getAttribute('color'))) el.removeAttribute('color');
    if (neutral(el.style.color) || el.style.color === 'inherit') el.style.removeProperty('color');
    if (neutral(el.style.backgroundColor) || el.style.backgroundColor === 'transparent') el.style.removeProperty('background-color');
    if (el.getAttribute('style') === '') el.removeAttribute('style');
  });
  return root;
}
const plainHtml = (html) => { const doc = new DOMParser().parseFromString(`<body>${html || ''}</body>`, 'text/html'); return plain(doc.body).innerHTML; };
// Bold, italic and the rest show as pressed when the text under the cursor has them.
const wired = new Set(), STATES = ['bold', 'italic', 'underline', 'strikeThrough', 'insertUnorderedList', 'insertOrderedList'];
function refresh(box, editor) {
  const at = getSelection().anchorNode;
  if (!box || !at || !editor.contains(at)) return;
  STATES.forEach((c) => { const b = box.querySelector(`[data-rt="${c}"]`); if (b) b.setAttribute('aria-pressed', document.queryCommandState(c)); });
  const q = blockAt(editor), qb = box.querySelector('[data-rt="quote"]'); if (qb) qb.setAttribute('aria-pressed', !!q && !isIndent(q));
  const ink = box.querySelector('.rt-color'); if (ink) { const v = String(document.queryCommandValue('foreColor') || ''); ink.style.borderBottomColor = !v || neutral(v) ? 'var(--ink)' : v; }
  const hb = box.querySelector('[data-rt="highlight"]');
  if (hb) {
    const v = String(document.queryCommandValue('backColor') || ''), c = rgb(v), lit = !!c && c[3] !== 0 && HIGHLIGHTS.some(([h]) => String(rgb(h)) === String(c.slice(0, 3)));
    hb.setAttribute('aria-pressed', lit); hb.querySelector('.rt-mark').style.borderBottomColor = lit ? v : '';
  }
  label(box, editor);
}
document.addEventListener('selectionchange', () => {
  const at = getSelection().anchorNode;
  for (const w of wired) {
    if (!w.editor.isConnected) { wired.delete(w); continue; }
    if (at && w.editor.contains(at)) refresh(w.box, w.editor);
  }
});
// `box` holds the toolbar; `editor` is the editable area it formats.
function wire(box, editor, changed) {
  // Pasted text brings the colors of wherever it came from.
  editor.addEventListener('paste', () => setTimeout(() => { plain(editor); changed(); }, 0));
  wired.add({ box, editor });
  editor.addEventListener('input', () => refresh(box, editor));
  const bar = box.querySelector('.rt-bar.one');
  if (bar) new ResizeObserver(() => fit(bar)).observe(bar);
  loadFaces(editor);
  box.querySelectorAll('[data-rt]').forEach((b) => {
    b.onmousedown = (e) => e.preventDefault();
    b.onclick = (e) => { e.preventDefault(); e.stopPropagation(); run(b.dataset.rt, b, editor, changed); };
  });
}

// Only ordinary formatting survives: no scripts, forms or styles that could do more than change how text looks.
const TAGS = /^(a|b|strong|i|em|u|s|strike|br|div|p|span|font|ul|ol|li|img|blockquote|h1|h2|h3|table|tbody|tr|td|hr|sub|sup)$/;
const DROP = /^(script|style|iframe|object|embed|form|input|button|textarea|select|svg|math|link|meta|base|template|title|head)$/;
const STYLE = /^(color|background-color|font-size|font-family|font-weight|font-style|text-decoration|text-decoration-line|text-align|max-width|width|height)$/;
const ATTR = { a: ['href'], img: ['src', 'alt', 'width', 'height'], font: ['size', 'color', 'face'], td: ['colspan', 'rowspan'] };
function clean(html) {
  const doc = new DOMParser().parseFromString(`<body>${html || ''}</body>`, 'text/html');
  const walk = (node) => {
    for (const el of [...node.children]) {
      const tag = el.tagName.toLowerCase();
      if (DROP.test(tag)) { el.remove(); continue; }
      walk(el);
      if (!TAGS.test(tag)) { el.replaceWith(...el.childNodes); continue; }
      const style = [...el.style].filter((p) => (STYLE.test(p) || (tag === 'blockquote' && /^(margin|padding|border)/.test(p))) && !/url\(|expression/i.test(el.style.getPropertyValue(p))).map((p) => `${p}: ${el.style.getPropertyValue(p)}`).join('; ');
      for (const a of [...el.attributes]) if (!(ATTR[tag] || []).includes(a.name)) el.removeAttribute(a.name);
      if (tag === 'a' && !/^(https?:|mailto:|tel:)/i.test(el.getAttribute('href') || '')) el.removeAttribute('href');
      if (tag === 'img' && !/^(https:\/\/|data:image\/(png|jpeg|gif|webp);base64,)/i.test(el.getAttribute('src') || '')) { el.remove(); continue; }
      if (style) el.setAttribute('style', style);
    }
  };
  walk(doc.body);
  plain(doc.body);
  const out = doc.body.innerHTML.trim();
  return doc.body.textContent.trim() || doc.body.querySelector('img, hr') ? out : '';
}
// A keyboard shortcut does what its button does.
function press(box, editor, k, changed) { const b = box.querySelector(`[data-rt="${k}"]`); if (b) run(k, b, editor, changed); }
R.rich = { toolbar, composeBar, press, emoji, picture, MOD, wire, link, clean, plain, plainHtml, loadFaces, closePop };
})();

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
const btn = (k, label, inner) => `<button type="button" class="rt-b" data-rt="${k}" data-tip="${label}" aria-label="${label}">${inner}</button>`;
const toolbar = () => `<div class="rt-bar" role="toolbar" aria-label="Formatting">
  ${btn('font', 'Font', '<span class="rt-t">Font</span>')}${btn('size', 'Text size', '<span class="rt-t"><small>A</small>A</span>')}<i class="rt-sep"></i>
  ${btn('bold', 'Bold', ic('bold', 'sm'))}${btn('italic', 'Italic', ic('italic', 'sm'))}${btn('underline', 'Underline', '<span class="rt-t" style="text-decoration:underline">U</span>')}${btn('strikeThrough', 'Strikethrough', '<span class="rt-t" style="text-decoration:line-through">S</span>')}${btn('color', 'Text color', '<span class="rt-t rt-color">A</span>')}<i class="rt-sep"></i>
  ${btn('insertUnorderedList', 'Bulleted list', ic('ulist', 'sm'))}${btn('insertOrderedList', 'Numbered list', ic('olist', 'sm'))}${btn('align', 'Alignment', '<span class="rt-t">≡</span>')}<i class="rt-sep"></i>
  ${btn('link', 'Link', ic('link', 'sm'))}${btn('image', 'Picture from a web address', ic('image', 'sm'))}${btn('clear', 'Clear formatting', '<span class="rt-t">T<small>×</small></span>')}
</div>`;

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
  const exec = (cmd, value) => { back(); document.execCommand(cmd, false, value); if (cmd === 'foreColor') plain(editor); changed(); };
  // The menus never take the focus, so what you selected stays selected and highlighted while you choose.
  const now = (cmd) => { back(); return String(document.queryCommandValue(cmd) || '').replace(/["']/g, '').toLowerCase(); };
  const on = (cmd, value) => (cmd === 'fontName' ? (now(cmd) || 'arial').startsWith(value.split(',')[0].toLowerCase()) : cmd === 'fontSize' ? (now(cmd) || '3') === value : document.queryCommandState(cmd));
  const menu = (items) => openMenu(at, items.map(([label, cmd, value]) => ({ label, check: on(cmd, value), run: () => exec(cmd, value) })), { keepFocus: true });
  if (k === 'font') return menu(FONTS.map(([v, l]) => [l, 'fontName', v]));
  if (k === 'size') return menu(SIZES.map(([v, l]) => [l, 'fontSize', v]));
  if (k === 'color') { back(); const c = rgb(document.queryCommandValue('foreColor')) || [0, 0, 0]; const is = (v) => (v === '#222222' ? neutral(`rgb(${c.slice(0, 3).join(',')})`) : String(rgb(v)) === String(c.slice(0, 3))); return openMenu(at, COLORS.map(([v, l]) => ({ label: l, dot: v, check: is(v), run: () => exec('foreColor', v) })), { keepFocus: true }); }
  if (k === 'align') return menu([['Left', 'justifyLeft'], ['Center', 'justifyCenter'], ['Right', 'justifyRight']]);
  if (k === 'link') return link(editor, changed);
  if (k === 'image') return picture(editor, changed);
  if (k === 'clear') { exec('removeFormat'); return exec('unlink'); }
  exec(k);
}
// Ordinary black or white text is not a color choice: it is taken out, so writing and signatures follow the theme on screen
// and arrive as normal black text. Colors you picked (blue, red…) stay.
const rgb = (v) => { const d = document.createElement('i'); d.style.color = v; const m = d.style.color.match(/\d+(\.\d+)?/g); if (m) return m.map(Number); const h = /^#?([0-9a-f]{6})$/i.exec(String(v).trim()); return h ? [0, 2, 4].map((i) => parseInt(h[1].slice(i, i + 2), 16)) : /^black$/i.test(v) ? [0, 0, 0] : /^white$/i.test(v) ? [255, 255, 255] : null; };
const neutral = (v) => { const c = v && rgb(v); if (!c || Math.max(...c.slice(0, 3)) - Math.min(...c.slice(0, 3)) > 24) return false; const l = (c[0] + c[1] + c[2]) / 3; return l < 60 || l > 195; };
function plain(root) {
  root.querySelectorAll('[style], font[color]').forEach((el) => {
    if (el.closest('blockquote, .gmail_quote')) return;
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
document.addEventListener('selectionchange', () => {
  const at = getSelection().anchorNode;
  for (const w of wired) {
    if (!w.editor.isConnected) { wired.delete(w); continue; }
    if (!at || !w.editor.contains(at)) continue;
    STATES.forEach((c) => { const b = w.box.querySelector(`[data-rt="${c}"]`); if (b) b.setAttribute('aria-pressed', document.queryCommandState(c)); });
  }
});
// `box` holds the toolbar; `editor` is the editable area it formats.
function wire(box, editor, changed) {
  // Pasted text brings the colors of wherever it came from.
  editor.addEventListener('paste', () => setTimeout(() => { plain(editor); changed(); }, 0));
  wired.add({ box, editor }); 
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
      const style = [...el.style].filter((p) => STYLE.test(p) && !/url\(|expression/i.test(el.style.getPropertyValue(p))).map((p) => `${p}: ${el.style.getPropertyValue(p)}`).join('; ');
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
R.rich = { toolbar, wire, link, clean, plain, plainHtml };
})();

/* Company logos arrive as whatever the company publishes: a tiny favicon, a wide wordmark, a square tile with its own
   margin, a white mark on nothing. Each one is redrawn once to fill the round picture properly. Loaded before mail.js. */
(() => {
'use strict';
const R = (window.R = window.R || {});
// Drawn close to the size it is shown at (the largest circle is 56px), so the browser never has to shrink it much.
const S = Math.min(224, Math.round(56 * Math.max(1, window.devicePixelRatio || 1))), done = new Map();   // original data: URL -> fitted PNG

// Pure: pixels in, pixels drawn out. Returns a data: URL, or null when there is nothing to draw.
function fit(img, bimi) {
  const nw = img.naturalWidth || S, nh = img.naturalHeight || S, k = 256 / Math.max(nw, nh);
  const w = Math.max(1, Math.round(nw * k)), h = Math.max(1, Math.round(nh * k));
  const src = document.createElement('canvas'); src.width = w; src.height = h;
  const g = src.getContext('2d', { willReadFrequently: true }); g.imageSmoothingQuality = 'high'; g.drawImage(img, 0, 0, w, h);
  const d = g.getImageData(0, 0, w, h).data;
  const px = (x, y) => { const i = (y * w + x) * 4; return [d[i], d[i + 1], d[i + 2], d[i + 3]]; };
  // Puts part of the picture on a filled square. A vector logo stays a vector, so it is sharp on any screen.
  const vector = /^data:image\/svg\+xml/.test(img.src);
  const place = (fill, sx, sy, sw, sh, dx, dy, dw, dh) => {
    if (vector) {
      const zx = dw / sw, zy = dh / sh;
      return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="${S}" height="${S}" viewBox="0 0 ${S} ${S}">`
        + (fill ? `<rect width="${S}" height="${S}" fill="${fill}"/>` : '')
        + `<svg x="${dx}" y="${dy}" width="${dw}" height="${dh}" viewBox="0 0 ${dw} ${dh}" overflow="hidden">`
        + `<image x="${-sx * zx}" y="${-sy * zy}" width="${w * zx}" height="${h * zy}" preserveAspectRatio="none" href="${img.src}"/></svg></svg>`);
    }
    const c = document.createElement('canvas'); c.width = c.height = S;
    const o = c.getContext('2d'); o.imageSmoothingQuality = 'high';
    if (fill) { o.fillStyle = fill; o.fillRect(0, 0, S, S); }
    o.drawImage(src, sx, sy, sw, sh, dx, dy, dw, dh);
    return c.toDataURL();
  };
  // A coloured badge sitting on white would leave a white ring inside the circle: the badge fills the circle instead.
  const badge = (x, y, bw, bh, back) => {
    if (Math.min(bw, bh) / Math.max(bw, bh) < 0.97 || (back && (back[0] < 240 || back[1] < 240 || back[2] < 240))) return null;
    const mx = x + bw / 2, my = y + bh / 2, r = (Math.max(bw, bh) / 2) * 0.95;
    const rim = Array.from({ length: 24 }, (_, i) => px(Math.round(mx + Math.cos(i * Math.PI / 12) * r), Math.round(my + Math.sin(i * Math.PI / 12) * r)));
    const c = rim[0];
    if (!rim.every((p) => p[3] > 250 && !near(p, back || [255, 255, 255]) && Math.abs(p[0] - c[0]) + Math.abs(p[1] - c[1]) + Math.abs(p[2] - c[2]) < 110)) return null;
    // On a clear background the badge must be solid: see-through cut-outs would be painted over.
    if (!back) for (let j = -0.7; j <= 0.7; j += 0.1) for (let i = -0.7; i <= 0.7; i += 0.1) if (px(Math.round(mx + i * r), Math.round(my + j * r))[3] < 250) return null;
    const z = (S * 1.04) / Math.max(bw, bh);
    return place(`rgb(${c[0]},${c[1]},${c[2]})`, x, y, bw, bh, S / 2 - (bw * z) / 2, S / 2 - (bh * z) / 2, bw * z, bh * z);
  };
  const near = (a, b) => Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1]) + Math.abs(a[2] - b[2]) < 36;
  // An official BIMI logo that is square with its own background is made for a circle: shown as published.
  if (bimi && Math.abs(nw / nh - 1) < 0.02 && [px(1, 1), px(w - 2, 1), px(1, h - 2), px(w - 2, h - 2)].every((c) => c[3] > 250)) {
    const published = () => (vector ? img.src : place('', 0, 0, w, h, 0, 0, S, S));
    const c0 = px(1, 1);
    // Artwork that runs into the corners in several colours has no background to work with.
    if (![px(w - 2, 1), px(1, h - 2), px(w - 2, h - 2)].every((c) => near(c, c0))) {
      // Still a background if both top corners have it and it covers most of the picture (art standing on the rim).
      let flat = 0; for (let y = 0; y < h; y += 4) for (let x = 0; x < w; x += 4) if (near(px(x, y), c0)) flat++;
      if (!near(px(w - 2, 1), c0) || flat < 0.55 * Math.ceil(w / 4) * Math.ceil(h / 4)) return published();
    }
    // A barely different shade (an off-white box behind a wordmark) is background, not artwork.
    const art = (x, y) => { const c = px(x, y); return Math.abs(c[0] - c0[0]) + Math.abs(c[1] - c0[1]) + Math.abs(c[2] - c0[2]) > 60; };
    let a0 = w, b0 = h, a1 = -1, b1 = -1;
    // The outermost pixels are skipped: some files carry a hairline frame there, which is not the mark.
    for (let y = 2; y < h - 2; y++) for (let x = 2; x < w - 2; x++) if (art(x, y)) { if (x < a0) a0 = x; if (x > a1) a1 = x; if (y < b0) b0 = y; if (y > b1) b1 = y; }
    if (a1 < 0) return published();
    const mw = a1 - a0 + 1, mh = b1 - b0 + 1, mx = a0 + mw / 2, my = b0 + mh / 2;
    let far = 1;
    for (let y = b0; y <= b1; y++) for (let x = a0; x <= a1; x++) if (art(x, y)) far = Math.max(far, Math.hypot(x + 0.5 - mx, y + 0.5 - my));
    const round = badge(a0, b0, mw, mh, c0);
    if (round) return round;
    // Shown exactly as published unless the circle would cut into the mark.
    // A mark that runs off one side on purpose (Facebook's f) is part of the design, not a crop.
    if ([a0 <= 2, b0 <= 2, a1 >= w - 3, b1 >= h - 3].filter(Boolean).length === 1) return published();
    if (Math.hypot(mx - w / 2, my - h / 2) + far <= w * 0.52) return published();
    const z = Math.min((S * 0.7) / Math.max(mw, mh), (S * 0.47) / far);
    return place(`rgb(${c0[0]},${c0[1]},${c0[2]})`, a0, b0, mw, mh, S / 2 - (mw * z) / 2, S / 2 - (mh * z) / 2, mw * z, mh * z);
  }
  // A background is four solid corners of one colour.
  const corners = [px(1, 1), px(w - 2, 1), px(1, h - 2), px(w - 2, h - 2)];
  const bg = corners.every((c) => c[3] > 250 && near(c, corners[0])) ? corners[0] : null;
  const ink = (x, y) => { const p = px(x, y); return p[3] > 40 && !(bg && near(p, bg)); };
  let x0 = w, y0 = h, x1 = -1, y1 = -1, n = 0, white = 0;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (ink(x, y)) {
    if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
    const p = px(x, y); n++; if (p[0] > 225 && p[1] > 225 && p[2] > 225) white++;
  }
  const rgb = (c) => `rgb(${c[0]},${c[1]},${c[2]})`;
  if (!n) return bg ? place(rgb(bg), 0, 0, w, h, 0, 0, S, S) : null;
  const bw = x1 - x0 + 1, bh = y1 - y0 + 1, cx = x0 + bw / 2, cy = y0 + bh / 2;
  // A tile's colour fills the circle. Its artwork is drawn as large as it can be without the rim cutting into it.
  function drawTile(x, y, tw, th, c) {
    const mx = x + tw / 2, my = y + th / 2;
    let far = 1;
    for (let j = Math.ceil(y + 2); j < y + th - 2; j++) for (let i = Math.ceil(x + 2); i < x + tw - 2; i++) { const p = px(i, j); if (p[3] > 250 && !near(p, c)) far = Math.max(far, Math.hypot(i - mx, j - my)); }
    // Shrinking is only invisible on a flat tile: with shading or a picture on it, the tile's own edge would show.
    const q = Math.max(2, Math.round(tw * 0.03));
    const rim = [0.2, 0.35, 0.5, 0.65, 0.8].flatMap((t) => [px(Math.round(x + tw * t), y + q), px(Math.round(x + tw * t), y + th - q), px(x + q, Math.round(y + th * t)), px(x + tw - q, Math.round(y + th * t))]);
    const flat = rim.filter((p) => Math.abs(p[0] - c[0]) + Math.abs(p[1] - c[1]) + Math.abs(p[2] - c[2]) < 9).length >= 14;
    const fill = S / Math.min(tw, th), z = flat ? Math.min(fill, (S * 0.4) / far) : fill;
    return place(rgb(c), x, y, tw, th, S / 2 - (tw * z) / 2, S / 2 - (th * z) / 2, tw * z, th * z);
  }
  function tileOf() {
    const seen = new Map();
    for (let y = y0; y <= y1; y += 2) for (let x = x0; x <= x1; x += 2) if (ink(x, y)) { const p = px(x, y), key = (p[0] >> 4) + ',' + (p[1] >> 4) + ',' + (p[2] >> 4); const e = seen.get(key) || { n: 0, c: p }; e.n++; seen.set(key, e); }
    const top = [...seen.values()].sort((a, b) => b.n - a.n)[0];
    if (!top) return null;
    let a0 = w, b0 = h, a1 = -1, b1 = -1;
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) if (ink(x, y) && near(px(x, y), top.c)) { if (x < a0) a0 = x; if (x > a1) a1 = x; if (y < b0) b0 = y; if (y > b1) b1 = y; }
    const tw = a1 - a0 + 1, th = b1 - b0 + 1, pad = Math.max(2, Math.round(tw * 0.04));
    if (Math.min(tw, th) / Math.max(tw, th) < 0.95 || tw < w * 0.6 || (tw >= bw && th >= bh)) return null;
    const rim = [0.25, 0.75].flatMap((t) => [px(Math.round(a0 + tw * t), b0 + pad), px(Math.round(a0 + tw * t), b1 - pad), px(a0 + pad, Math.round(b0 + th * t)), px(a1 - pad, Math.round(b0 + th * t))]);
    return rim.filter((c) => c[3] > 250 && near(c, top.c)).length >= 7 ? { x: a0, y: b0, w: tw, h: th, c: top.c, in: pad } : null;
  }
  // A solid square (an app-icon style tile, with or without rounded corners or margin) fills the whole circle.
  // (One colour round its edge: four coloured squares, like Microsoft's, are a mark and must not be cut off.)
  const square = Math.min(bw, bh) / Math.max(bw, bh) > 0.9, inset = Math.max(2, Math.round(bw * 0.04));
  const edge = [0.25, 0.75].flatMap((t) => [px(Math.round(x0 + bw * t), y0 + inset), px(Math.round(x0 + bw * t), y1 - inset), px(x0 + inset, Math.round(y0 + bh * t)), px(x1 - inset, Math.round(y0 + bh * t))]);
  const tone = edge.find((c) => edge.filter((e) => near(e, c)).length >= 6);
  if (square && tone && n / (bw * bh) > 0.9) {
    // A wordmark printed on its own tile is just as unreadable.
    let a0 = w, b0 = h, a1 = -1, b1 = -1;
    for (let y = y0 + inset * 2; y <= y1 - inset * 2; y++) for (let x = x0 + inset * 2; x <= x1 - inset * 2; x++) if (!near(px(x, y), tone)) { if (x < a0) a0 = x; if (x > a1) a1 = x; if (y < b0) b0 = y; if (y > b1) b1 = y; }
    if (!bimi && a1 - a0 > bw * 0.55 && (a1 - a0) / Math.max(1, b1 - b0) > 2.4) return '';
    return drawTile(x0 + inset, y0 + inset, bw - 2 * inset, bh - 2 * inset, tone);
  }
  // A coloured tile with a little something beside it (a ™): the tile alone fills the circle.
  const tile = tileOf();
  if (tile) return drawTile(tile.x + tile.in, tile.y + tile.in, tile.w - 2 * tile.in, tile.h - 2 * tile.in, tile.c);
  const round = badge(x0, y0, bw, bh, bg);
  if (round && !(white / n > 0.93)) return round;
  // A BIMI mark on a clear background: the company drew it for a circle, so keep its own size and placement.
  if (bimi) {
    const mid = Math.max(bw, bh) / 2;
    const round = Math.min(bw, bh) / Math.max(bw, bh) > 0.97 && Array.from({ length: 16 }, (_, i) => i * Math.PI / 8)
      .every((t) => px(Math.round(cx + Math.cos(t) * mid * 0.95), Math.round(cy + Math.sin(t) * mid * 0.95))[3] > 250);
    let reach = 0, far = 1;
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) if (ink(x, y)) {
      reach = Math.max(reach, Math.hypot(x + 0.5 - w / 2, y + 0.5 - h / 2));
      far = Math.max(far, Math.hypot(x + 0.5 - cx, y + 0.5 - cy));
    }
    const under = bg ? rgb(bg) : white / n > 0.93 ? '#161616' : '#ffffff';
    // A round badge fills the circle. A square file that already fits is drawn as published.
    if (!round && w === h && reach <= w * 0.5) return place(under, 0, 0, w, h, 0, 0, S, S);
    const z = round ? (S * 1.04) / (2 * mid) : Math.min((S * 0.8) / (2 * mid), (S * 0.47) / far);
    return place(under, x0, y0, bw, bh, S / 2 - (bw * z) / 2, S / 2 - (bh * z) / 2, bw * z, bh * z);
  }
  // A long wordmark cannot be read in a circle: the initial is clearer.
  if (bw / bh > 2.4) return '';
  // Anything else is a mark: centred, and sized by its area so round, square and narrow marks look alike.
  let far = 1;
  for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) if (ink(x, y)) far = Math.max(far, Math.hypot(x + 0.5 - cx, y + 0.5 - cy));
  // A round badge fills the circle too; other marks stop short of the rim.
  const disc = square && (!bg || (bg[0] > 240 && bg[1] > 240 && bg[2] > 240)) && far <= (Math.max(bw, bh) / 2) * 1.04 && n / (bw * bh) > 0.7;
  const z = disc ? (S * 1.04) / Math.max(bw, bh) : Math.min((S * 0.62) / Math.sqrt(bw * bh), (S * 0.7) / Math.max(bw, bh), (S * 0.46) / far);
  return place(bg ? rgb(bg) : white / n > 0.93 ? '#161616' : '#ffffff', x0, y0, bw, bh, S / 2 - (bw * z) / 2, S / 2 - (bh * z) / 2, bw * z, bh * z);
}

// The picture for a logo: the fitted one once it has been made, else the original (hidden until it is fitted).
R.logoImg = (url) => !done.has(url) ? { src: url, ready: false } : done.get(url) ? { src: done.get(url), ready: true } : { none: true };
document.addEventListener('load', (e) => {
  const img = e.target;
  if (!img || img.tagName !== 'IMG') return;
  const box = img.parentElement;
  if (!box || !box.classList.contains('logo') || box.classList.contains('full') || box.classList.contains('raw')) return;
  const url = img.getAttribute('src');
  let out = null;
  try { out = fit(img, !!box.dataset.bimi); } catch (er) {}
  if (out === '') { done.set(url, ''); keepFit(url); box.classList.remove('logo'); box.textContent = box.dataset.l || ''; return; }
  if (!out) return box.classList.add('raw');
  done.set(url, out); keepFit(url); box.classList.add('full'); img.src = out;
}, true);
document.addEventListener('error', (e) => { const box = e.target && e.target.parentElement; if (e.target.tagName === 'IMG' && box && (box.classList.contains('logo') || box.classList.contains('pic'))) { done.set(e.target.getAttribute('src'), ''); box.classList.remove('logo', 'pic'); box.textContent = box.dataset.l || R.initials(R.S.me.name || R.S.me.email); } }, true);   // a picture that won't load gives way to initials, here and in every later row
R.fitLogo = fit;

// ---------- Logos kept in this browser ----------
// Each sender's logo is read from Supabase once, then kept here together with its fitted picture, so every later visit
// draws it straight away. For the signed-in account only, cleared on sign out. mail.js decides when to ask for more.
let store = null;
const db = () => store || (store = new Promise((ok, no) => {
  const rq = indexedDB.open('letter-logos', 1);
  rq.onupgradeneeded = () => { rq.result.createObjectStore('domains', { keyPath: ['uid', 'domain'] }); rq.result.createObjectStore('marks', { keyPath: 'path' }); rq.result.createObjectStore('checked', { keyPath: 'uid' }); };
  rq.onsuccess = () => ok(rq.result); rq.onerror = () => no(rq.error);
}));
const read = (name) => db().then((d) => new Promise((ok, no) => { const rq = d.transaction(name, 'readonly').objectStore(name).getAll(); rq.onsuccess = () => ok(rq.result); rq.onerror = () => no(rq.error); }));
const write = (name, fn) => { if (!R.demo) db().then((d) => fn(d.transaction(name, 'readwrite').objectStore(name))).catch(() => {}); };
// A fitted picture is good for one screen density and one version of the fitting code; anything else is fitted again.
let made = 0; for (const ch of fit.toString()) made = (made * 31 + ch.charCodeAt(0)) >>> 0;
const FIT = S + '.' + made;
const held = new Map();   // domain -> the row kept for it
let owner = null;
function keepFit(url) { for (const r of held.values()) if (r.logo === url && (r.fitKey !== FIT || r.fit !== done.get(url))) { r.fit = done.get(url); r.fitKey = FIT; write('domains', (s) => s.put(r)); } }

// Muse, Claude and PlayStation wear pictures that ship with Letter: kept too, and refreshed after each release.
const MARKS = ['assets/muse-circle.png', 'assets/claude-avatar.svg', 'assets/playstation.png'], marks = new Map();
const RELEASE = (document.currentScript && (document.currentScript.src.match(/[?&]v=(\w+)/) || [])[1]) || '';
R.markSrc = (path) => marks.get(path) || path;
async function warmMarks() {
  const have = new Map((await read('marks')).map((m) => [m.path, m]));
  for (const m of have.values()) if (MARKS.includes(m.path)) marks.set(m.path, URL.createObjectURL(m.blob));
  for (const path of MARKS) if (!have.has(path) || have.get(path).v !== RELEASE) {
    fetch(path + '?v=' + RELEASE).then((r) => (r.ok ? r.blob() : null)).then((blob) => { if (blob && /^image\//.test(blob.type)) write('marks', (s) => s.put({ path, v: RELEASE, blob })); }).catch(() => {});
  }
}
// Reading starts with the page, before the sign-in is known, so the first list is drawn with its logos in place.
const started = 'indexedDB' in window ? Promise.all([read('domains').catch(() => []), read('checked').catch(() => []), warmMarks().catch(() => {})]) : Promise.resolve([[], []]);
started.catch(() => {});
let first = true;
R.warmLogos = async (uid) => {
  owner = uid; held.clear();
  const none = { domains: {}, at: 0 };
  if (R.demo) return none;
  // A slow or blocked store never holds the inbox back: the logos are then read as if for the first time.
  const [rows, checked] = first ? await Promise.race([started, new Promise((ok) => setTimeout(ok, 1000, [[], []]))]) : await Promise.all([read('domains'), read('checked')]).catch(() => [[], []]);
  first = false;
  if (owner !== uid) return none;
  for (const r of rows) if (r.uid === uid) { held.set(r.domain, r); if (r.logo && r.fitKey === FIT) done.set(r.logo, r.fit); }
  return { domains: Object.fromEntries(held), at: (checked.find((c) => c.uid === uid) || {}).at || 0 };
};
// Rows just read from Supabase. A logo already fitted keeps its fitted picture.
R.keepLogos = (rows) => {
  if (!owner) return;
  const put = rows.map((d) => { const r = { ...d, uid: owner }; if (d.logo && done.has(d.logo)) { r.fit = done.get(d.logo); r.fitKey = FIT; } held.set(d.domain, r); return r; });
  write('domains', (s) => put.forEach((r) => s.put(r)));
};
R.forgetLogos = (domains) => { const uid = owner; domains.forEach((d) => held.delete(d)); write('domains', (s) => domains.forEach((d) => s.delete([uid, d]))); };
R.logosChecked = (at) => { const uid = owner; if (uid) write('checked', (s) => s.put({ uid, at })); };
R.dropLogos = () => { owner = null; held.clear(); done.clear(); write('domains', (s) => s.clear()); write('checked', (s) => s.clear()); };
})();

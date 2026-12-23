/* Company logos arrive as whatever the company publishes: a tiny favicon, a wide wordmark, a square tile with its own
   margin, a white mark on nothing. Each one is redrawn once to fill the round picture properly. Loaded before mail.js. */
(() => {
'use strict';
const R = (window.R = window.R || {});
const S = 128, done = new Map();   // original data: URL -> fitted PNG

// Pure: pixels in, pixels drawn out. Returns a data: URL, or null when there is nothing to draw.
function fit(img) {
  const nw = img.naturalWidth || S, nh = img.naturalHeight || S, k = 256 / Math.max(nw, nh);
  const w = Math.max(1, Math.round(nw * k)), h = Math.max(1, Math.round(nh * k));
  const src = document.createElement('canvas'); src.width = w; src.height = h;
  const g = src.getContext('2d', { willReadFrequently: true }); g.drawImage(img, 0, 0, w, h);
  const d = g.getImageData(0, 0, w, h).data;
  const px = (x, y) => { const i = (y * w + x) * 4; return [d[i], d[i + 1], d[i + 2], d[i + 3]]; };
  const near = (a, b) => Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1]) + Math.abs(a[2] - b[2]) < 36;
  // A background is four solid corners of one colour.
  const corners = [px(1, 1), px(w - 2, 1), px(1, h - 2), px(w - 2, h - 2)];
  const bg = corners.every((c) => c[3] > 250 && near(c, corners[0])) ? corners[0] : null;
  const ink = (x, y) => { const p = px(x, y); return p[3] > 40 && !(bg && near(p, bg)); };
  let x0 = w, y0 = h, x1 = -1, y1 = -1, n = 0, white = 0;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (ink(x, y)) {
    if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
    const p = px(x, y); n++; if (p[0] > 225 && p[1] > 225 && p[2] > 225) white++;
  }
  const out = document.createElement('canvas'); out.width = out.height = S;
  const o = out.getContext('2d'); o.imageSmoothingQuality = 'high';
  const rgb = (c) => `rgb(${c[0]},${c[1]},${c[2]})`;
  if (!n) { if (!bg) return null; o.fillStyle = rgb(bg); o.fillRect(0, 0, S, S); return out.toDataURL(); }
  const bw = x1 - x0 + 1, bh = y1 - y0 + 1, cx = x0 + bw / 2, cy = y0 + bh / 2;
  // A solid square (an app-icon style tile, with or without rounded corners or margin) fills the whole circle.
  // (One colour round its edge: four coloured squares, like Microsoft's, are a mark and must not be cut off.)
  const square = Math.min(bw, bh) / Math.max(bw, bh) > 0.9, inset = Math.max(2, Math.round(bw * 0.04));
  const edge = [0.25, 0.75].flatMap((t) => [px(Math.round(x0 + bw * t), y0 + inset), px(Math.round(x0 + bw * t), y1 - inset), px(x0 + inset, Math.round(y0 + bh * t)), px(x1 - inset, Math.round(y0 + bh * t))]);
  const tone = edge.find((c) => edge.filter((e) => near(e, c)).length >= 6);
  if (square && tone && n / (bw * bh) > 0.9) {
    // A wordmark printed on its own tile is just as unreadable.
    let a0 = w, b0 = h, a1 = -1, b1 = -1;
    for (let y = y0 + inset * 2; y <= y1 - inset * 2; y++) for (let x = x0 + inset * 2; x <= x1 - inset * 2; x++) if (!near(px(x, y), tone)) { if (x < a0) a0 = x; if (x > a1) a1 = x; if (y < b0) b0 = y; if (y > b1) b1 = y; }
    if (a1 - a0 > bw * 0.55 && (a1 - a0) / Math.max(1, b1 - b0) > 2.4) return '';
    o.fillStyle = rgb(tone); o.fillRect(0, 0, S, S);
    o.drawImage(src, x0 + inset, y0 + inset, bw - 2 * inset, bh - 2 * inset, 0, 0, S, S);
    return out.toDataURL();
  }
  // A long wordmark cannot be read in a circle: the initial is clearer.
  if (bw / bh > 2.4) return '';
  // Anything else is a mark: centred, and sized by its area so round, square and narrow marks look alike.
  let far = 1;
  for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) if (ink(x, y)) far = Math.max(far, Math.hypot(x + 0.5 - cx, y + 0.5 - cy));
  // A round badge fills the circle too; other marks stop short of the rim.
  const disc = square && far <= (Math.max(bw, bh) / 2) * 1.04 && n / (bw * bh) > 0.7;
  const z = disc ? S / Math.max(bw, bh) : Math.min((S * 0.56) / Math.sqrt(bw * bh), (S * 0.68) / Math.max(bw, bh), (S * 0.43) / far);
  o.fillStyle = bg ? rgb(bg) : white / n > 0.93 ? '#161616' : '#ffffff'; o.fillRect(0, 0, S, S);
  o.drawImage(src, x0, y0, bw, bh, S / 2 - (bw * z) / 2, S / 2 - (bh * z) / 2, bw * z, bh * z);
  return out.toDataURL();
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
  try { out = fit(img); } catch (er) {}
  if (out === '') { done.set(url, ''); box.classList.remove('logo'); box.textContent = box.dataset.l || ''; return; }
  if (!out) return box.classList.add('raw');
  done.set(url, out); box.classList.add('full'); img.src = out;
}, true);
document.addEventListener('error', (e) => { const box = e.target && e.target.parentElement; if (e.target.tagName === 'IMG' && box && box.classList.contains('logo')) box.classList.add('raw'); }, true);
R.fitLogo = fit;
})();

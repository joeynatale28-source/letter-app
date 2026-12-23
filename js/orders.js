/* Letter — the order card. The sync reads order mail once and keeps a row per order (mail_orders); this only draws it. */
(() => {
'use strict';
const R = window.R;
const { esc, ic, S, toast } = R;
const CARRIER = { fedex: 'FedEx', ups: 'UPS', usps: 'USPS', dhl: 'DHL', amazon: 'Amazon' };
let loading = null;
R.loadOrders = () => loading || (loading = R.D.orders().then((rows) => {
  const was = JSON.stringify(S.orders || []); S.orders = rows || []; loading = null;
  if (JSON.stringify(S.orders) !== was && R.paintBanners) R.paintBanners();
}).catch(() => { loading = null; }));

const domain = (e) => String(e || '').toLowerCase().split('@')[1] || '';
const muteKey = (o) => String(o.merchant_email || o.carrier || '').toLowerCase();
const stored = (k) => { try { return JSON.parse(localStorage.getItem(k) || '[]'); } catch (e) { return []; } };
const keep = (k, v) => { try { localStorage.setItem(k, JSON.stringify([...new Set([...stored(k), v])].slice(-300))); } catch (e) {} };
const muted = (o) => (S.cfg.orderMute || []).includes(muteKey(o));

// Calendar days, compared as the reader's own dates.
const dayOf = (iso) => { const [y, m, d] = iso.split('-').map(Number); return new Date(y, m - 1, d); };
const daysAway = (iso) => { const n = new Date(); return Math.round((dayOf(iso) - new Date(n.getFullYear(), n.getMonth(), n.getDate())) / 864e5); };
const dateText = (iso) => dayOf(iso).toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' });
// Only what the mail said. A date that has passed with no delivery notice is reported as expected, not as arrived.
function words(o) {
  const note = o.eta_note ? ' ' + o.eta_note : '';
  if (o.status === 'delivered') return ['Delivered', o.last_at ? `Delivered ${new Date(o.last_at).toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' })}` : 'Delivered'];
  const n = o.eta ? daysAway(o.eta) : null;
  const head = o.delayed ? 'Delayed' : n === 0 ? 'Arriving today' : n === 1 ? 'Arriving tomorrow' : o.status === 'out' ? 'Out for delivery' : o.status === 'shipped' ? 'On the way' : 'Order placed';
  const big = n == null ? (o.status === 'out' ? 'Out for delivery' : o.status === 'shipped' ? 'On the way' : 'Getting your order ready')
    : n < 0 ? `Was expected ${dateText(o.eta)}` : n === 0 ? `Arriving today${note}` : `Arriving ${n === 1 ? 'tomorrow, ' : ''}${dateText(o.eta)}${note}`;
  return [head, big];
}
const kindIcon = (name) => /hoodie|shirt|jacket|sweat|pant|sock|hat\b|cap\b|suit|apparel/i.test(name) ? 'shirt' : /monitor|display|tv\b|screen|laptop|computer/i.test(name) ? 'monitor' : /poster|print|map|art\b/i.test(name) ? 'image' : 'package';
const field = (label, value) => value ? `<button type="button" class="oc-f" data-oc="copy" data-v="${esc(value)}" data-l="${esc(label)}" aria-label="Copy ${esc(label.toLowerCase())} ${esc(value)}"><span>${label}</span><b>${esc(value)}</b>${ic('copy', 'xs')}</button>` : '';
const drawn = new Set(), OPEN = new Set();
function card(o, msgs) {
  const [head, big] = words(o);
  const fill = { delivered: 3, out: 2, shipped: 2 }[o.status] || 1;
  const step = o.status === 'delivered' ? 'Delivered' : o.status === 'out' ? 'Shipped · Out for delivery' : o.status === 'shipped' ? 'Shipped' : 'Ordered';
  const carrier = CARRIER[o.carrier];
  const src = msgs.find((m) => m.id === o.source_id) || msgs.filter((m) => (o.message_ids || []).includes(m.id)).pop();
  const hideImg = !o.image_url || (src && R.blockImages(src));
  const name = o.product || (o.merchant ? `Order from ${o.merchant}` : 'Your package');
  const line = [o.items > 0 ? `${o.items} item${o.items === 1 ? '' : 's'}` : '', o.platform ? `from ${o.platform}` : ''].filter(Boolean).join(' ');
  const merchant = o.merchant && o.merchant === o.merchant.toUpperCase() && /\s/.test(o.merchant) ? o.merchant.toLowerCase().replace(/\b\p{L}/gu, (c) => c.toUpperCase()) : o.merchant;
  const shop = [merchant, line].filter(Boolean).join(' · ');
  const emails = msgs.filter((m) => (o.message_ids || []).includes(m.id));
  const key = o.id + ':' + o.status; const go = drawn.has(key) ? '' : ' go'; drawn.add(key);
  const answered = stored('letter.orderOk').includes(o.id);
  const more = OPEN.has(o.id);
  const under = [step, merchant].filter(Boolean).join(' · ');
  return `<section class="oc${o.delayed ? ' late' : ''}${more ? ' open' : ''}" data-bn="order" data-oid="${esc(o.id)}" aria-label="Order status: ${esc(head)}">
    <div class="oc-row">
      <span class="oc-pic">${hideImg ? ic(kindIcon(name), 'lg') : `<img src="${esc(o.image_url)}" alt="" referrerpolicy="no-referrer" data-fall="${kindIcon(name)}">`}</span>
      <div class="oc-mid">
        <b class="oc-big">${esc(big)}</b>
        <div class="oc-bar${go}" role="img" aria-label="${esc(step)}">${[0, 1, 2].map((i) => `<i class="${i < fill ? 'on' : ''}" style="--i:${i}"></i>`).join('')}</div>
        <span class="oc-step">${esc(under)}</span>
      </div>
      ${o.track_url && /^https:\/\//.test(o.track_url) ? `<a class="btn sm primary oc-track" href="${esc(o.track_url)}" target="_blank" rel="noopener noreferrer">Track</a>` : ''}
      <button type="button" class="icon-btn oc-x" data-oc="more" aria-expanded="${more}" aria-label="Order details" data-tip="Details">${ic('chevD', 'sm')}</button>
    </div>
    <div class="oc-more">
      <div class="oc-item"><span class="oc-name"><b>${esc(name)}</b>${shop ? `<span>${esc(shop)}</span>` : ''}</span>${carrier ? `<span class="oc-car">From ${esc(carrier)}<img src="assets/carriers/${o.carrier}.svg" alt=""></span>` : ''}</div>
      <div class="oc-side">${field('Order number', o.order_no)}${field('Tracking number', o.tracking)}</div>
      <footer class="oc-foot">
        ${emails.length ? `<span class="oc-src">Based on ${emails.map((m) => `<button type="button" class="link" data-oc="show" data-id="${esc(m.id)}">${esc(emails.length === 1 ? 'this email' : R.fullWhen(m.received_at))}</button>`).join(', ')}</span>` : '<span></span>'}
        ${answered ? '' : `<span class="oc-fb">Correct?<button type="button" class="icon-btn" data-oc="yes" aria-label="Yes, this is right" data-tip="Yes">${ic('thumbUp', 'sm')}</button><button type="button" class="icon-btn" data-oc="no" aria-label="No, hide cards from this sender" data-tip="No">${ic('thumbDown', 'sm')}</button></span>`}
        <button type="button" class="link" data-oc="close">Dismiss card</button>
      </footer>
    </div>
  </section>`;
}
// The orders this conversation is about.
R.ordersFor = (msgs) => {
  const ids = new Set(msgs.map((m) => m.id));
  return (S.orders || []).filter((o) => (o.message_ids || []).some((id) => ids.has(id)));
};
R.orderCards = (msgs) => R.ordersFor(msgs).filter((o) => !muted(o) && !stored('letter.orderClosed').includes(o.id + ':' + o.status)).slice(0, 3).map((o) => card(o, msgs));
async function copy(v, label) {
  try { await navigator.clipboard.writeText(v); toast(`${label} copied`, { icon: 'check' }); }
  catch (e) { toast('Couldn’t copy. Select it instead.', { err: true }); }
}
function onClick(e) {
  const b = e.target.closest('[data-oc]'); if (!b) return;
  e.stopPropagation();
  const id = b.closest('[data-oid]').dataset.oid, o = (S.orders || []).find((x) => x.id === id); if (!o) return;
  const k = b.dataset.oc;
  if (k === 'more') { const s = b.closest('.oc'), on = s.classList.toggle('open'); on ? OPEN.add(id) : OPEN.delete(id); return b.setAttribute('aria-expanded', on); }
  if (k === 'copy') return copy(b.dataset.v, b.dataset.l);
  if (k === 'close') { keep('letter.orderClosed', o.id + ':' + o.status); return R.paintBanners(); }
  if (k === 'yes') { keep('letter.orderOk', o.id); b.parentElement.remove(); return toast('Thanks', { icon: 'check' }); }
  if (k === 'no') {
    const was = S.cfg.orderMute || [], key = muteKey(o);
    R.setPref('orderMute', [...was, key]).catch(() => {}); R.paintBanners();
    return toast('Card hidden for this sender', () => { R.setPref('orderMute', was).catch(() => {}); R.paintBanners(); });
  }
  if (k === 'show') {
    const open = R.MAIL.open; if (!open) return;
    open.expanded.add(b.dataset.id); R.paintReader();
    const el = document.getElementById('b-' + b.dataset.id); if (el) el.closest('.msg').scrollIntoView({ block: 'start', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
  }
}
// A picture that doesn't load becomes the category icon, never a broken-image mark.
R.wireOrders = (box) => {
  box.querySelectorAll('.oc').forEach((c) => { c.onclick = onClick; });
  box.querySelectorAll('img[data-fall]').forEach((i) => { const fall = () => { if (i.parentNode) i.parentNode.innerHTML = ic(i.dataset.fall, 'lg'); }; i.onerror = fall; if (i.complete && !i.naturalWidth) fall(); });
};
})();

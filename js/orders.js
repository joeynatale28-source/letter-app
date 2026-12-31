/* Letter — the order card. The sync reads order mail once and keeps a row per order (mail_orders); this only draws it. */
(() => {
'use strict';
const R = window.R;
const { esc, ic, S, toast } = R;
const CARRIER = { fedex: 'FedEx', ups: 'UPS', usps: 'USPS', dhl: 'DHL', amazon: 'Amazon' };
R.setOrders = (rows) => {
  const was = JSON.stringify(S.orders || []); S.orders = rows || [];
  if (JSON.stringify(S.orders) !== was && R.paintBanners) R.paintBanners();
};

const domain = (e) => String(e || '').toLowerCase().split('@')[1] || '';
const muteKey = (o) => String(o.merchant_email || o.carrier || '').toLowerCase();
const stored = (k) => { try { return JSON.parse(localStorage.getItem(k) || '[]'); } catch (e) { return []; } };
const keep = (k, v) => { try { localStorage.setItem(k, JSON.stringify([...new Set([...stored(k), v])].slice(-300))); } catch (e) {} };
const muted = (o) => (S.cfg.orderMute || []).includes(muteKey(o));

// Calendar days, compared as the reader's own dates.
const dayOf = (iso) => { const [y, m, d] = iso.split('-').map(Number); return new Date(y, m - 1, d); };
const daysAway = (iso) => { const n = new Date(); return Math.round((dayOf(iso) - new Date(n.getFullYear(), n.getMonth(), n.getDate())) / 864e5); };
const dateText = (iso) => dayOf(iso).toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' });
const whenText = (iso) => `${shortDay(iso)} at ${new Date(iso).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`;
// Only what the mail said, with real dates (never "tomorrow", which goes stale and can argue with the stage).
const STAGES = [['ordered', 'Ordered', 'receipt'], ['shipped', 'Shipped', 'package'], ['out', 'Out for delivery', 'truck'], ['delivered', 'Delivered', 'check']];
const shortDay = (iso) => new Date(iso).toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' });
// When each stage happened, as far as the mail about this order says. A stage nobody wrote about has no time.
const mailOf = (id, msgs) => msgs.find((m) => m.id === id) || R.store.rows.get(id);
function stageTimes(o, msgs) {
  const all = (o.message_ids || []).map((id) => mailOf(id, msgs)).filter(Boolean).sort((a, b) => (a.received_at < b.received_at ? -1 : 1));
  const saidOut = all.find((m) => /\bout for delivery\b/i.test(m.subject || '')), first = all[0];
  return { ordered: first && (!o.shipped_at || first.received_at < o.shipped_at) && (o.status === 'ordered' || /\b(?:order|receipt|purchase|thank)/i.test(first.subject || '')) && !/\b(?:shipped|on (?:its|the) way|out for delivery|delivered)\b/i.test(first.subject || '') ? first.received_at : '',
    shipped: o.shipped_at || (o.status === 'shipped' ? o.last_at : ''), out: saidOut ? saidOut.received_at : o.status === 'out' ? o.last_at : '', delivered: o.delivered_at || (o.status === 'delivered' ? o.last_at : '') };
}
const dayTime = (iso) => { const d = new Date(iso), t = d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }); return d.toDateString() === new Date().toDateString() ? `Today, ${t}` : d.toLocaleDateString([], { month: 'short', day: 'numeric' }); };
function words(o) {
  const note = o.eta_note ? ' ' + o.eta_note : '';
  const at = Math.max(0, STAGES.findIndex((s) => s[0] === o.status));
  const state = o.delayed ? 'Delayed' : ['Order placed', 'Shipped', 'Out for delivery', 'Delivered'][at];
  const n = o.eta ? daysAway(o.eta) : null;
  const big = o.status === 'delivered' ? 'Delivered'
    : n == null ? (o.status === 'out' ? 'Out for delivery' : o.status === 'shipped' ? 'On the way' : 'Getting your order ready')
      : n < 0 ? `Was expected ${dateText(o.eta)}` : `Arriving ${dateText(o.eta)}${note}`;
  const got = o.status === 'delivered' && (o.delivered_at || o.last_at);
  return { at, state, big, when: got ? whenText(got) : '' };
}
const field = (label, value, mono) => value ? `<button type="button" class="oc-f" data-oc="copy" data-v="${esc(value)}" aria-label="Copy ${esc(label.toLowerCase())} ${esc(value)}"><span>${label}</span><b${mono ? ' class="mono"' : ''}>${esc(value)}</b><i class="oc-cp">${ic('copy', 'xs')}</i><i class="oc-ok">${ic('check', 'xs')}Copied</i></button>` : '';
const fact = (label, value) => value ? `<div class="oc-v"><span>${label}</span><b>${esc(value)}</b></div>` : '';
const OPEN = new Set();
function card(o, msgs) {
  const { at, state, big, when } = words(o);
  const carrier = CARRIER[o.carrier];
  const src = msgs.find((m) => m.id === o.source_id) || msgs.filter((m) => (o.message_ids || []).includes(m.id)).pop();
  const hideImg = !o.image_url || (src && R.blockImages(src));
  const name = o.product || (o.merchant ? `Order from ${o.merchant}` : 'Your package');
  const merchant = o.merchant && o.merchant === o.merchant.toUpperCase() && /\s/.test(o.merchant) ? o.merchant.toLowerCase().replace(/\b\p{L}/gu, (c) => c.toUpperCase()) : o.merchant;
  const times = stageTimes(o, msgs), when_ = times[o.status] || o.last_at, last = msgs[msgs.length - 1];
  // Opened from an older email, the card says that what it shows is newer than what is written below it.
  const from = mailOf(o.source_id, msgs), newer = !!when_ && !!last && Date.parse(when_) - Date.parse(last.received_at) > 6e5;
  const teller = from ? from.from_name || from.from_email : CARRIER[o.carrier];
  const said = teller && when_ ? `${teller}, ${dayTime(when_).replace(/^Today, /, 'today at ')}` : 'Based on your email';
  const answered = stored('letter.orderOk').includes(o.id);
  const logo = carrier ? `<img src="assets/carriers/${o.carrier}.svg" alt="">` : '';
  return `<div class="oc-wrap" data-bn="order" data-oid="${esc(o.id)}"><section class="oc${o.delayed ? ' late' : ''}" aria-label="Order status: ${esc(state)}">
    <div class="oc-top" data-oc="more">
      <span class="oc-pic${hideImg ? '' : ' load'}">${ic('package', 'lg')}${hideImg ? '' : `<img src="${esc(o.image_url)}" alt="" referrerpolicy="no-referrer">`}</span>
      <div class="oc-mid">
        <b class="oc-big">${esc(big)}</b>
        <span class="oc-chip">${logo}${esc(when || state)}${carrier ? ` · ${esc(carrier)}` : ''}</span>
        <span class="oc-shop">${esc(merchant || name)}</span>
      </div>
      <div class="oc-acts">
        ${o.track_url && /^https:\/\//.test(o.track_url) ? `<a class="btn sm oc-track" href="${esc(o.track_url)}" target="_blank" rel="noopener noreferrer">Track${ic('ext', 'xs')}</a>` : ''}
        <button type="button" class="oc-x" data-oc="more" aria-expanded="false">Details${ic('chevD', 'xs')}</button>
      </div>
    </div>
    <ol class="oc-steps" style="--at:${at}" aria-label="${esc(state)}">${STAGES.map((s, i) => `<li class="${i < at || o.status === 'delivered' ? 'done' : i === at ? 'now' : ''}"><i>${ic(i < at || o.status === 'delivered' ? 'check' : s[2], 'xs')}</i><span>${s[1]}</span><em>${i <= at && times[s[0]] ? esc(dayTime(times[s[0]])) : ''}</em></li>`).join('')}</ol>
    <div class="oc-more"><div class="oc-inner">
      <div class="oc-grid">
        ${field('Order number', o.order_no)}${field('Tracking number', o.tracking, true)}
        ${fact('Carrier', carrier)}${fact('Shipped', o.shipped_at && shortDay(o.shipped_at))}${fact('Deliver to', o.ship_to)}
        <div class="oc-v oc-item"><span>Item${o.items > 1 ? 's' : ''}</span><b>${esc(name)}${o.items > 0 ? ` <em>Qty ${o.items}</em>` : ''}</b></div>
      </div>
      ${src ? `<button type="button" class="link oc-view" data-oc="show" data-id="${esc(src.id)}">View order email</button>` : ''}
    </div></div>
  </section>
  <div class="oc-meta">${answered ? (newer ? `<span>Newer than this email: ${esc(said)}</span>` : '') : `<span>${newer ? 'Newer than this email: ' : ''}${esc(said)} · Correct?</span><button type="button" class="icon-btn" data-oc="yes" aria-label="Yes, this is right">${ic('thumbUp', 'xs')}</button><button type="button" class="icon-btn" data-oc="no" aria-label="No, hide cards from this sender">${ic('thumbDown', 'xs')}</button>`}<button type="button" class="icon-btn" data-oc="close" aria-label="Dismiss card">${ic('x', 'xs')}</button></div></div>`;
}
// The orders this conversation is about.
R.ordersFor = (msgs) => {
  const ids = new Set(msgs.map((m) => m.id));
  return (S.orders || []).filter((o) => (o.message_ids || []).some((id) => ids.has(id)));
};
// A delivery notice shows at once on this card, even before the server has read it into the order.
const SEEN = new Map();   // what is on screen, for the buttons
const dom = (e) => domain(e).split('.').slice(-2).join('.');
function delivered(msgs, d) {
  const head = msgs[msgs.length - 1], subject = String(head.subject || '');
  const says = (d && d.status === 'Delivered') || /\b(was|has been|is|item|package) delivered\b|^delivered\b/i.test(subject);
  if (!says) return null;
  const no = (/\border\s*(?:number|no\.?)?\s*#\s*([A-Z]{0,4}-?\d[\dA-Z-]{2,24})/i.exec(subject) || [])[1] || '';
  const known = R.ordersFor(msgs)[0] || (S.orders || []).find((o) => (d && d.number && o.tracking === d.number) || (no && o.order_no === no && dom(o.merchant_email) === dom(head.from_email)));
  const at = head.received_at;
  if (known) return known.status === 'delivered' ? known : { ...known, status: 'delivered', delayed: false, delivered_at: at, source_id: head.id, message_ids: [...(known.message_ids || []), head.id] };
  if (!d) return null;
  const shop = !/(^|\.)(ups|usps|fedex|dhl)\.(com|gov|de)$/.test(domain(head.from_email));
  return { id: 'mail:' + head.id, status: 'delivered', delayed: false, carrier: d.key, tracking: d.number || '', track_url: d.url, order_no: no, merchant: shop ? head.from_name || '' : '', merchant_email: shop ? head.from_email || '' : '',
    product: '', items: 0, image_url: '', ship_to: '', message_ids: [head.id], source_id: head.id, delivered_at: at, last_at: at };
}
R.orderCards = (msgs, d) => {
  // The newest carrier email open here can be ahead of what the server has read into the order.
  const head = msgs[msgs.length - 1], ahead = (o) => (head && d && d.status === 'Out for delivery' && ['ordered', 'shipped'].includes(o.status) && head.received_at >= (o.last_at || '') ? { ...o, status: 'out', last_at: head.received_at, source_id: head.id } : o);
  const got = delivered(msgs, d), list = R.ordersFor(msgs).map((o) => (got && got.id === o.id ? got : ahead(o)));
  if (got && !list.includes(got)) list.unshift(got);
  return list.filter((o) => !muted(o) && !stored('letter.orderClosed').includes(o.id + ':' + o.status)).slice(0, 3).map((o) => { SEEN.set(o.id, o); return card(o, msgs); });
};
R.hasDelivery = (msgs, d) => !!delivered(msgs, d);
async function copy(b) {
  try { await navigator.clipboard.writeText(b.dataset.v); b.classList.add('copied'); setTimeout(() => b.classList.remove('copied'), 1400); }
  catch (e) { toast('Couldn’t copy. Select it instead.', { err: true }); }
}
function onClick(e) {
  if (e.target.closest('a')) return e.stopPropagation();
  const b = e.target.closest('[data-oc]'); if (!b) return;
  e.stopPropagation();
  const wrap = e.currentTarget, id = wrap.dataset.oid, o = SEEN.get(id); if (!o) return;
  const k = b.dataset.oc;
  if (k === 'more') { const on = !OPEN.has(id); on ? OPEN.add(id) : OPEN.delete(id); return setOpen(wrap, on); }
  if (k === 'copy') return copy(b);
  if (k === 'close') { keep('letter.orderClosed', o.id + ':' + o.status); return R.paintBanners(); }
  if (k === 'yes') { keep('letter.orderOk', o.id); wrap.querySelectorAll('.oc-meta > :not([data-oc="close"])').forEach((x) => x.remove()); return toast('Thanks', { icon: 'check' }); }
  if (k === 'no') {
    const was = S.cfg.orderMute || [], key = muteKey(o);
    R.setPref('orderMute', [...was, key]).catch(() => {}); R.paintBanners();
    return toast('Card hidden for this sender', () => { R.setPref('orderMute', was).catch(() => {}); R.paintBanners(); });
  }
  if (k === 'show') {
    const open = R.MAIL.open; if (!open) return;
    open.expanded.add(b.dataset.id); R.paintReader();
    const el = document.getElementById('b-' + b.dataset.id); if (el) el.scrollIntoView({ block: 'start', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
  }
}
function setOpen(wrap, on) {
  wrap.querySelector('.oc').classList.toggle('open', on);
  wrap.querySelector('.oc-x').setAttribute('aria-expanded', on);
  wrap.querySelector('.oc-more').inert = !on;
}
// Open state, the one-time fill and picture loading are applied here, so the card's markup never changes on repaint.
R.wireOrders = (box) => {
  box.querySelectorAll('.oc-wrap').forEach((w) => {
    w.onclick = onClick;
    setOpen(w, OPEN.has(w.dataset.oid));
  });
  box.querySelectorAll('.oc-pic img').forEach((i) => {
    const ok = () => i.parentNode && i.parentNode.classList.remove('load'), bad = () => { ok(); i.remove(); };
    i.onload = ok; i.onerror = bad; if (i.complete) i.naturalWidth ? ok() : bad();
  });
};
})();

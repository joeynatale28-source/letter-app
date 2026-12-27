/* Letter — the cards in an open message: verification code and the notices.
   Same frame as the order card (js/orders.js). These only draw; js/extras.js decides what shows and does the work. */
(() => {
'use strict';
const R = window.R;
const { esc, ic } = R;
const btn = (act, label, extra = '') => `<button type="button" class="mc-pill" data-bact="${act}"${extra}>${label}</button>`;
const quiet = (act, label, extra = '') => `<button type="button" class="mc-quiet" data-bact="${act}"${extra}>${label}</button>`;
const time = (d) => d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
const shield = (bad) => `<svg class="svg mc-shield" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3.2 5 5.8v5.6c0 4.4 3 7.8 7 9.4 4-1.6 7-5 7-9.4V5.8z"/><path d="${bad ? 'm9.4 9.4 5.2 5.2m0-5.2-5.2 5.2' : 'm8.6 12 2.4 2.4 4.6-4.8'}"/></svg>`;
const frame = (kind, art, head, mid, side, below = '', cls = '') => `<div class="mc-wrap" data-bn="${kind}" data-kind="${kind}"><section class="mc ${cls}"><div class="mc-top">${art}<div class="mc-mid"><b class="mc-big">${head}</b>${mid}</div><div class="mc-acts">${side}</div></div>${below}</section></div>`;
/* The code card is the order card's markup and styles: picture, big line, pill, small line, buttons. */
function code(c) {
  const shown = /^\d{6}$/.test(c.code) ? `${c.code.slice(0, 3)} ${c.code.slice(3)}` : c.code;
  const mins = Math.max(0, Math.floor((Date.now() - c.sent) / 60000));
  const when = c.expired ? `Expired at ${time(new Date(c.until))}` : c.until ? `Expires at ${time(new Date(c.until))}`
    : mins < 1 ? 'Sent just now' : mins < 60 ? `Sent ${mins} min ago` : `Sent ${Math.floor(mins / 60)} hr ago`;
  const copy = c.expired ? '' : c.copied ? `<button type="button" class="btn sm oc-track oc-done">Copied${ic('check', 'xs')}</button>`
    : `<button type="button" class="btn sm oc-track" data-bact="copy" data-v="${esc(c.code)}">Copy code${ic('copy', 'xs')}</button>`;
  return `<div class="mc-wrap" data-bn="code"><section class="oc oc-code${c.expired ? ' spent' : ''}" aria-label="${esc(c.purpose)}">
    <div class="oc-top">
      <span class="oc-pic oc-auth ${c.expired ? 'bad' : 'ok'}" role="img" aria-label="${c.expired ? 'Expired' : 'Ready to use'}">${shield(c.expired)}</span>
      <div class="oc-mid">
        <b class="oc-big oc-num">${esc(shown)}</b>
        <span class="oc-chip${c.expired ? ' bad' : ''}">${ic('clock', 'xs')}${when}</span>
        <span class="oc-shop">${esc(c.purpose)} · ${esc(c.who)}</span>
      </div>
      <div class="oc-acts">${copy}<button type="button" class="oc-x" data-bx="code">Hide</button></div>
    </div>
  </section></div>`;
}

const notice = (kind, icon, title, sub, acts) => `<div class="mc-wrap" data-bn="${kind}"><section class="mc mc-note"><span class="mc-ic">${ic(icon, 'sm')}</span><span class="mc-t"><b>${title}</b><span>${sub}</span></span><span class="mc-row">${acts}</span></section></div>`;
function risk(r) {
  return frame('risk', `<span class="mc-auth bad">${shield(true)}</span>`, 'This looks suspicious', `<span class="mc-sub">Don’t open its links or reply</span>`, '',
    `<ul class="mc-why">${(r.why || []).slice(0, 3).map((w) => `<li>${esc(w)}</li>`).join('')}</ul><div class="mc-foot"><button type="button" class="mc-pill bad" data-bact="report">Report spam</button>${btn('block', 'Block sender')}<span></span>${quiet('safe', 'It’s safe')}</div>`, 'mc-risk');
}
R.cards = { code, notice, risk, btn, quiet };
})();

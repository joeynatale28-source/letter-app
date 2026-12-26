/* Letter — the cards in an open message: verification code, Add to Daylight (events, trips, payments), and the notices.
   Same frame as the order card (js/orders.js). These only draw; js/extras.js decides what shows and does the work. */
(() => {
'use strict';
const R = window.R;
const { esc, ic } = R;
const btn = (act, label, extra = '') => `<button type="button" class="mc-pill" data-bact="${act}"${extra}>${label}</button>`;
const quiet = (act, label, extra = '') => `<button type="button" class="mc-quiet" data-bact="${act}"${extra}>${label}</button>`;
const hide = (kind, label = 'Hide') => `<button type="button" class="mc-quiet" data-bx="${kind}">${label}</button>`;
const chip = (text, tone, icon) => `<span class="mc-chip ${tone || ''}">${icon ? ic(icon, 'xs') : ''}${text}</span>`;
const time = (d) => d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
const span = (s, e) => e && e - s < 864e5 ? `${time(s)} – ${time(e)}` : time(s);
const short = (d) => d.toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' });
const shield = (bad) => `<svg class="svg mc-shield" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3.2 5 5.8v5.6c0 4.4 3 7.8 7 9.4 4-1.6 7-5 7-9.4V5.8z"/><path d="${bad ? 'm9.4 9.4 5.2 5.2m0-5.2-5.2 5.2' : 'm8.6 12 2.4 2.4 4.6-4.8'}"/></svg>`;
const frame = (kind, art, head, mid, side, below = '', cls = '') => `<div class="mc-wrap" data-bn="${kind}" data-kind="${kind}"><section class="mc ${cls}"><div class="mc-top">${art}<div class="mc-mid"><b class="mc-big">${head}</b>${mid}</div><div class="mc-acts">${side}</div></div>${below}</section></div>`;
const calTile = (d) => `<span class="mc-cal" aria-hidden="true"><i>${d.toLocaleDateString([], { weekday: 'short' })}</i><b>${d.getDate()}</b><em>${d.toLocaleDateString([], { month: 'short' })}</em></span>`;

function code(c) {
  const shown = /^\d{6}$/.test(c.code) ? `${c.code.slice(0, 3)} ${c.code.slice(3)}` : c.code;
  const mins = Math.max(0, Math.floor((Date.now() - c.sent) / 60000));
  const state = c.expired ? chip(`Expired at ${time(new Date(c.until))}`, 'bad', 'clock')
    : c.until ? chip(`Works until ${time(new Date(c.until))}`, 'ok', 'clock')
      : chip(mins < 1 ? 'Sent just now' : mins < 60 ? `Sent ${mins} min ago` : `Sent ${Math.floor(mins / 60)} hr ago`, 'ok', 'clock');
  return frame('code', `<span class="mc-auth ${c.expired ? 'bad' : 'ok'}" role="img" aria-label="${c.expired ? 'Expired' : 'Ready to use'}">${shield(c.expired)}</span>`,
    esc(shown), `${state}<span class="mc-sub">${c.expired ? `Ask ${esc(c.who)} for a new one` : esc(c.who)}</span>`,
    c.expired ? hide('code') : `${c.copied ? `<button type="button" class="mc-pill done">Copied${ic('check', 'xs')}</button>` : btn('copy', `Copy code${ic('copy', 'xs')}`, ` data-v="${esc(c.code)}"`)}${hide('code')}`,
    '', `mc-code${c.expired ? ' spent' : ''}`);
}

/* The other things on that day, in order, with the new one among them. */
function occurs(ev, from, to) {
  if (ev.allDay) { const day = (s) => { const [y, m, d] = String(s).slice(0, 10).split('-').map(Number); return new Date(y, m - 1, d); }; ev = { ...ev, s: day(ev.start), e: day(ev.end) }; } else ev = { ...ev, s: new Date(ev.start), e: new Date(ev.end) };
  const rule = /(?:^|;)FREQ=(DAILY|WEEKLY|MONTHLY|YEARLY)/i.exec(ev.rrule || '');
  const freq = ev.recurrenceId ? null : ev.repeat || (rule && rule[1].toLowerCase());
  const dur = ev.e - ev.s; let cur = new Date(ev.s);
  const skip = new Set((Array.isArray(ev.exdates) ? ev.exdates : []).map((x) => +new Date(x)));
  const step = (d, n) => new Date(d.getFullYear() + (freq === 'yearly' ? n : 0), d.getMonth() + (freq === 'monthly' ? n : 0), d.getDate() + (freq === 'daily' ? n : freq === 'weekly' ? 7 * n : 0), d.getHours(), d.getMinutes());
  if (freq === 'daily' || freq === 'weekly') { const n = Math.floor((from - dur - cur) / (864e5 * (freq === 'daily' ? 1 : 7))) - 1; if (n > 0) cur = step(cur, n); }
  for (let i = 0; i < 2000 && cur < to; i++) {
    if (ev.repeatEnd && cur > new Date(new Date(ev.repeatEnd).setHours(23, 59, 59))) break;
    if (+cur + dur > +from && !skip.has(+cur)) return { title: ev.title, start: cur, end: new Date(+cur + dur), allDay: !!ev.allDay, color: ev.color };
    if (!freq) break;
    cur = step(cur, 1);
  }
  return null;
}
function dayRows(list, e, from, to, isAdded) {
  const end = e.end || new Date(+e.start + 3600e3);
  // A moved date of a series replaces the one it came from.
  const moved = new Set(list.filter((x) => x.recurrenceId).map((x) => x.uid + '|' + +new Date(x.recurrenceId)));
  const others = list.map((x) => occurs(x, from, to)).filter((x) => x && !moved.has((list.find((y) => y.title === x.title) || {}).uid + '|' + +x.start))
    .filter((x) => !(isAdded && x.title === e.title && +x.start === +e.start)).sort((a, b) => a.start - b.start);
  const timed = others.filter((x) => !x.allDay);
  const clash = timed.filter((x) => x.start < end && x.end > e.start);
  const before = timed.filter((x) => x.end <= e.start).sort((a, b) => b.end - a.end)[0];
  const after = timed.filter((x) => x.start >= end)[0];
  const gap = before && Math.round((e.start - before.end) / 60000);
  const free = isAdded ? '' : clash.length ? `Overlaps ${clash[0].title}` : before && gap < 180 ? `Free then, ${gap < 60 ? gap + ' min' : Math.round(gap / 6) / 10 + ' hr'} after ${before.title}` : 'Free then';
  const rows = [before, ...clash.slice(0, 2), after].filter(Boolean).map((x) => ({ ...x }));
  rows.push({ title: e.title, start: e.start, end, mine: true });
  rows.sort((a, b) => a.start - b.start);
  const html = rows.map((x) => `<li class="${x.mine ? 'mine' + (isAdded ? ' in' : '') : ''}"><time>${time(x.start)}</time><i style="${x.mine ? '' : `background:${/^#[0-9a-f]{6}$/i.test(x.color || '') ? x.color : 'var(--ink4)'}`}"></i><span><b>${esc(x.title)}</b><small>${span(x.start, x.end)}</small></span>${x.mine ? `<u>${isAdded ? 'Added' : 'New'}</u>` : ''}</li>`).join('');
  return { free, clash: !!clash.length, html: `<ol class="mc-day" aria-label="Your day in Daylight">${html}</ol>` };
}

function daylight(o) {
  const { d, e, added, open } = o, kind = d.kind, k = ` data-k="${kind}"`;
  const trip = kind === 'trip', pay = kind === 'pay';
  const art = trip || !e ? `<span class="mc-tile">${ic(trip ? 'plane' : 'calPlus', 'lg')}</span>` : calTile(e.start);
  const head = pay ? `${esc(d.amount)} due ${short(d.when.start).replace(/^\w+, /, '')}` : trip ? (d.from ? `${esc(d.from)} to ${esc(d.to)}` : esc(d.title)) : esc(d.title);
  let when = '';
  if (added) when = chip('In Daylight', 'ok', 'check');
  else if (pay) { const n = Math.round((new Date(e.start).setHours(0, 0, 0, 0) - new Date().setHours(0, 0, 0, 0)) / 864e5); when = chip(n < 0 ? 'Past due' : n === 0 ? 'Due today' : `In ${n} day${n === 1 ? '' : 's'}`, n < 0 ? 'bad' : n < 4 ? 'warn' : 'ok', 'clock'); }
  else if (e) when = chip(trip ? `${short(e.start)}${e.allDay ? '' : ' at ' + time(e.start)}` : e.allDay ? 'All day' : span(e.start, e.end), 'ok', 'clock');
  const sub = trip || pay ? o.who : o.day && o.day.free ? o.day.free : e ? short(e.start) : '';
  const side = added ? `${btn('open', `Open${ic('ext', 'xs')}`)}${hide(kind + '.done')}`
    : `${btn('add', `${pay ? 'Remind me' : 'Add to Daylight'}`, k)}${e ? quiet('details', `Details${ic('chevD', 'xs')}`, `${k} aria-expanded="${open}"`) : hide(kind)}`;
  const route = trip && d.from ? `<div class="mc-route"><b>${esc(d.from)}</b><span></span>${ic('plane', 'sm')}<span></span><b>${esc(d.to)}</b></div>` : '';
  const conf = trip && d.conf && open ? `<button type="button" class="mc-conf" data-bact="copy" data-v="${esc(d.conf)}"><span>Confirmation</span><b>${esc(d.conf)}</b>${ic('copy', 'xs')}</button>` : '';
  const rsvp = kind === 'event' && d.invite && !added ? `<div class="mc-rsvp">${[['Accept', 'Accepted'], ['Maybe', 'Tentative'], ['Decline', 'Declined']].map(([l, v]) => btn('rsvp', l, ` data-v="${v}"`)).join('')}</div>` : '';
  const meta = !added && kind === 'event' ? `<div class="mc-meta"><span>Based on your email · Correct?</span><button type="button" class="icon-btn" data-bact="thanks" aria-label="Yes">${ic('check', 'xs')}</button><button type="button" class="icon-btn" data-bx="${kind}" aria-label="No, hide this">${ic('x', 'xs')}</button></div>` : '';
  return frame(kind, art, head, `${when}<span class="mc-sub${o.day && o.day.clash ? ' warn' : ''}">${esc(sub)}</span>`, side,
    `${route}${o.day ? o.day.html : ''}${rsvp}${open ? conf + o.form : ''}`, 'mc-daylight') .replace(/<\/section><\/div>$/, `</section>${meta}</div>`);
}

const notice = (kind, icon, title, sub, acts) => `<div class="mc-wrap" data-bn="${kind}"><section class="mc mc-note"><span class="mc-ic">${ic(icon, 'sm')}</span><span class="mc-t"><b>${title}</b><span>${sub}</span></span><span class="mc-row">${acts}</span></section></div>`;
function risk(r) {
  return frame('risk', `<span class="mc-auth bad">${shield(true)}</span>`, 'This looks suspicious', `<span class="mc-sub">Don’t open its links or reply</span>`, '',
    `<ul class="mc-why">${(r.why || []).slice(0, 3).map((w) => `<li>${esc(w)}</li>`).join('')}</ul><div class="mc-foot"><button type="button" class="mc-pill bad" data-bact="report">Report spam</button>${btn('block', 'Block sender')}<span></span>${quiet('safe', 'It’s safe')}</div>`, 'mc-risk');
}
R.cards = { code, daylight, dayRows, notice, risk, btn, quiet };
})();

/* One look for Letter, Daylight and Shelf. This file is the same in all three repos; change it in all three.
   (letter-app js/look.js, daylight dashboard/look.js, shelf look.js)

   The theme (System, Light or Dark) and the accent color belong to the account, not to one app. They live in two places:
     1. the shared profile: the signed-in account's metadata, key "ui_look". It reaches every device.
        ("ui_theme" is written next to it for tabs still running an older Daylight.)
     2. a cookie on joeynatale.com, "jn-look", which every app reads before it paints, so switching apps never flashes.
   Both hold the same text: "<system|light|dark>|<#RRGGBB, or empty for the default blue>|<ms it was picked>"; the cookie
   adds "|<account id>", so one account's look never reaches another account on the same browser.
   The most recent pick wins everywhere. */
(function () {
  'use strict';
  var NAME = 'jn-look', BLUE = '#4C8DFF', MODES = ['system', 'light', 'dark'];
  var cur = null, uid = '', hooks = null, saving = false, painted = '';

  function hex(v) { v = String(v || '').toUpperCase(); return /^#[0-9A-F]{6}$/.test(v) && v !== BLUE ? v : ''; }
  function look(mode, accent, at, who) { return MODES.indexOf(mode) < 0 ? null : { mode: mode, accent: hex(accent), at: Number(at) || 0, uid: who || '' }; }
  function parse(s) { var p = String(s || '').split('|'); return look(p[0], p[1], p[2], p[3]); }
  function text(l) { return [l.mode, l.accent, l.at].join('|'); }
  function same(a, b) { return !!a && !!b && a.mode === b.mode && a.accent === b.accent; }

  function readCookie() {
    try { var m = document.cookie.match(/(?:^|;\s*)jn-look=([^;]*)/); return m ? parse(decodeURIComponent(m[1])) : null; } catch (e) { return null; }
  }
  function writeCookie(l) {
    try {
      var c = readCookie(); if (c && same(c, l) && c.at === l.at && c.uid === l.uid) return;
      document.cookie = NAME + '=' + encodeURIComponent(text(l) + '|' + l.uid) + '; path=/; max-age=31536000; samesite=lax' +
        (/(^|\.)joeynatale\.com$/.test(location.hostname) ? '; domain=joeynatale.com' : '') + (location.protocol === 'https:' ? '; secure' : '');
    } catch (e) {}
  }
  function usable(l) { return !!l && (!uid || !l.uid || l.uid === uid); }

  /* ---- The accent. The default blue is each app's own (lighter on Dark). A color too close to the background (white on
     Light, near-black on Dark) is drawn in the text color, so switches and selections never disappear. ---- */
  function lum(h) {
    var f = function (i) { var v = parseInt(h.substr(i, 2), 16) / 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
    return 0.2126 * f(1) + 0.7152 * f(3) + 0.0722 * f(5);
  }
  function contrast(a, b) { var x = lum(a), y = lum(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); }
  function onAccent(h) { return 1.05 / (lum(h) + 0.05) >= 3 ? '#FFFFFF' : '#141414'; }
  function paint(accent) {
    if (window.JN_LOOK_OWN_ACCENT) return; // Shelf draws its accent itself (applyAccent in app.js)
    var root = document.documentElement, light = root.getAttribute('data-theme') === 'light', css = '', low = false;
    accent = hex(accent);
    if (accent) {
      low = Math.min(contrast(accent, light ? '#F6F5F1' : '#121212'), contrast(accent, light ? '#FFFEFA' : '#1E1E1E')) < 1.6;
      var use = low ? (light ? '#191817' : '#EDEDED') : accent, on = onAccent(use), toward = light ? '#000' : '#fff';
      css = ':root,:root #sidebar{--accent:' + use + '!important;--on-accent:' + on + '!important;--jn-on-accent:' + on + ';--accent-hover:color-mix(in srgb,' + use + ' 85%,' + toward + ')!important;' +
        '--accent-ink:color-mix(in srgb,' + use + ' 80%,' + toward + ')!important;--accent-soft:color-mix(in srgb,' + use + ' 14%,transparent)!important;' +
        '--today-disc-bg:' + use + '!important;--today-disc-text:' + on + '!important}';
    }
    if (css === painted) return;
    var st = document.getElementById('jn-accent');
    if (!st) { st = document.createElement('style'); st.id = 'jn-accent'; document.head.appendChild(st); }
    st.textContent = painted = css;
    if (accent) root.setAttribute('data-accent', low ? 'low' : 'ok'); else root.removeAttribute('data-accent');
  }

  /* ---- Keeping the app, the cookie and the profile on the most recent pick ---- */
  function settle(first) {
    var c = readCookie(), before = cur, own = hooks && hooks.own ? hooks.own() : null;
    if (hooks && hooks.busy && hooks.busy()) return; // never under an unsaved edit in Settings
    if (usable(c) && (!cur || c.at >= cur.at)) cur = c;
    if (uid && own) { own = look(own.mode, own.accent, own.at); if (own && (!cur || own.at > cur.at)) cur = own; }
    if (!cur) return;
    // Signed out, the sun/moon button on the sign-in screen is only for that screen: follow the cookie only when it changes
    if (!uid && first !== true && before && before.at === cur.at && same(before, cur)) return;
    if (uid) { cur = look(cur.mode, cur.accent, cur.at, uid); writeCookie(cur); }
    if (hooks && !same(cur, own && look(own.mode, own.accent))) hooks.apply({ mode: cur.mode, accent: cur.accent, at: cur.at });
    paint(cur.accent);
  }
  var pushT = null;
  function push() { clearTimeout(pushT); pushT = setTimeout(send, 300); } // dragging through custom colors saves once
  function send() {
    if (!uid || !cur || !hooks || !hooks.save || saving) return;
    var sent = text(cur), who = uid;
    saving = true;
    Promise.resolve().then(function () { return hooks.save({ ui_look: sent, ui_theme: cur.mode }); }).then(function () { return true; }, function () { return false; }).then(function (ok) {
      saving = false;
      if (ok && uid === who && cur && text(cur) !== sent) push(); // picked again meanwhile; a failed save is retried on the next account()
    });
  }

  window.JNLook = {
    /* The look to paint before anything else has loaded, or null. */
    boot: function () { return readCookie(); },
    /* h.own()  -> what the app shows now, { mode, accent, at? }
       h.apply(l)  shows another look; h.save(data) -> Promise, writes account metadata; h.busy() -> Settings has unsaved edits */
    connect: function (h) { hooks = h; settle(true); },
    /* The signed-in account and its metadata. fresh: just read from the server, so an older copy there may be replaced. */
    account: function (id, meta, fresh) {
      if (!id) return;
      if (uid !== id) { uid = id; if (cur && cur.uid && cur.uid !== id) cur = null; }
      var saved = meta && meta.ui_look ? parse(meta.ui_look) : null, old = saved ? null : look(meta && meta.ui_theme, '', 0), c = readCookie();
      if (!usable(cur)) cur = null;
      if (usable(c) && (!cur || c.at >= cur.at)) cur = c;
      if (saved && (!cur || saved.at >= cur.at)) { cur = look(saved.mode, saved.accent, saved.at, id); if (!(hooks && hooks.busy && hooks.busy())) writeCookie(cur); }
      if (old && !cur) cur = old;
      settle();
      if (fresh && cur && !(hooks && hooks.busy && hooks.busy()) && (!saved || saved.at < cur.at)) { if (!cur.at) { cur.at = 1; writeCookie(cur); } push(); }
    },
    signedOut: function () { uid = ''; settle(true); },
    /* The person picked a look in this app. */
    pick: function (mode, accent) {
      var l = look(mode, accent, Math.max(Date.now(), cur ? cur.at + 1 : 0), uid); if (!l) return;
      cur = l; writeCookie(l); paint(l.accent); push();
      return l.at;
    },
    settle: function () { settle(); }, paint: paint, onAccent: onAccent, current: function () { return cur; },
    ACCENTS: [['', 'Blue', BLUE], ['#2BB3A3', 'Teal'], ['#4FAE5B', 'Green'], ['#E0A23A', 'Amber'], ['#E5534B', 'Red'], ['#E5679C', 'Pink'], ['#9B7BEF', 'Purple']]
  };

  window.addEventListener('focus', function () { settle(); });
  document.addEventListener('visibilitychange', function () { if (!document.hidden) settle(); });
  // Two apps open side by side: the other one follows at once
  try { if (window.cookieStore && cookieStore.addEventListener) cookieStore.addEventListener('change', function (e) { if ((e.changed || []).some(function (c) { return c.name === NAME; })) settle(); }); } catch (e) {}
  // Light and Dark need different shades of the same accent
  new MutationObserver(function () { var o = hooks && hooks.own && hooks.own(); paint(o ? o.accent : (cur || readCookie() || {}).accent); }).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
})();
